//! Two-factor setup shares the login verifier and its replay window. Once
//! activated neither the status response nor the QR route exposes the secret.
use astering_partial::object::NamedJson;
use axum::{
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use jpeg_encoder::{ColorType, Encoder};
use qrcodegen::{QrCode, QrCodeEcc};
use serde::Deserialize;
use serde_json::json;
use sqlx::{Postgres, Transaction};
use totp_rs::{Builder, Secret, Totp};
use zeroize::Zeroizing;

use crate::{
    Api, AuthError, credentials,
    recovery::{Kind, Notice},
};

const ABSENT: AuthError = AuthError::new(
    StatusCode::PRECONDITION_FAILED,
    1016,
    "Totp is not enabled for this user.",
);
const EXISTS: AuthError = AuthError::new(
    StatusCode::PRECONDITION_FAILED,
    1015,
    "Totp is already enabled for this user, but not activated.",
);
const PROTECTED: AuthError = AuthError::new(
    StatusCode::FORBIDDEN,
    1037,
    "The totp qrcode is not available because totp is already enabled for this user.",
);

#[derive(sqlx::FromRow)]
struct Setup {
    id: i64,
    enabled: bool,
    secret: String,
    url: String,
}

pub(super) enum Factor {
    Active(String),
    Draft(String),
}

/// At 300 px, a medium-correction QR through version 12 leaves at least
/// four pixels per module, including the quiet zone. A legal 250-character
/// username can exceed even the largest QR once UTF-8 is percent-encoded.
/// Shorten only the display label, never the key or provisioning parameters.
fn fit_label(uri: &mut String, uid: i64) {
    // At most 250 * 4 * 3 bytes for a legacy escaped name. Never expand
    // arbitrary archived text into a new authenticator on every status read.
    if !(225..=4096).contains(&uri.len()) || !uri.starts_with("otpauth://totp/") {
        return;
    }
    let Some(end) = uri.find('?') else { return };
    let Ok(factor) = Totp::from_url(uri.as_str()) else {
        return;
    };
    let name = factor.account_name();
    let prefix = &name[..name.floor_char_boundary(27)];
    if prefix.len() == name.len() {
        return;
    }
    let encode = |s: &str| {
        url::form_urlencoded::byte_serialize(s.as_bytes())
            .collect::<String>()
            .replace('+', "%20")
    };
    let mut label = String::from("otpauth://totp/");
    if let Some(issuer) = factor.issuer() {
        label.push_str(&encode(issuer));
        label.push(':');
    }
    label.push_str(&format!("{}-uid-{uid}", encode(prefix)));
    if label.len() < end {
        uri.replace_range(..end, &label);
    }
}

impl Api {
    async fn read_setup(&self, headers: &HeaderMap) -> Result<Setup, AuthError> {
        let actor = self.config.parse_access(headers)?;
        let mut tx = self.begin_authorized(&actor).await?;
        let uid = actor.user_id.get();
        let local: bool =
            sqlx::query_scalar("SELECT COALESCE(issuer='local',false) FROM users WHERE id=$1")
                .bind(uid)
                .fetch_one(&mut *tx)
                .await?;
        if !local {
            return Err(AuthError::EXTERNAL);
        }
        let mut result: Setup = sqlx::query_as(
            "SELECT id,COALESCE(enabled,false) AS enabled,
             CASE WHEN enabled THEN '' ELSE secret END AS secret,
             CASE WHEN enabled THEN '' ELSE COALESCE(url,'') END AS url
             FROM totp WHERE user_id=$1 ORDER BY enabled DESC NULLS LAST,id LIMIT 1",
        )
        .bind(uid)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ABSENT)?;
        tx.commit().await?;
        // Existing .81 drafts keep the original URI in PostgreSQL. Present
        // the same scan-friendly projection on both status and QR reads.
        fit_label(&mut result.url, uid);
        Ok(result)
    }

    fn setup_response(&self, enabled: bool, secret: &str, url: &str) -> Response {
        self.response("TOTP", json!({"enabled":enabled,"secret":secret,"url":url}))
    }

    // The caller already holds a row lock on the user. Commit a lockout even
    // when the login itself fails. Missing second factors only challenge.
    pub(super) async fn verify_factor(
        &self,
        mut tx: Transaction<'static, Postgres>,
        uid: i64,
        factor: Factor,
        code: String,
    ) -> Result<Transaction<'static, Postgres>, AuthError> {
        let (secret, active) = match factor {
            Factor::Active(secret) => (secret, true),
            Factor::Draft(secret) => (secret, false),
        };
        let secret = Zeroizing::new(secret);
        let code = Zeroizing::new(code);
        if code.trim().is_empty() {
            return Err(AuthError::TOTP);
        }
        let verifier = Builder::new()
            .with_secret(Secret::try_from_base32(secret.as_str()).map_err(|_| AuthError::INTERNAL)?)
            .build()
            .map_err(|_| AuthError::INTERNAL)?;
        let attempts = self
            .consume_factor(&mut tx, uid, &verifier, code.trim(), active)
            .await?;
        if attempts == 0 {
            return Ok(tx);
        }
        match attempts {
            3 => {
                let email: String = sqlx::query_scalar("SELECT email FROM users WHERE id=$1")
                    .bind(uid)
                    .fetch_one(&mut *tx)
                    .await?;
                let warning = self.notice(&email, Notice::InvalidTotp).await.ok();
                tx.commit().await?;
                if let Some(msg) = warning {
                    msg.send();
                }
            }
            10.. => {
                let email = sqlx::query_scalar::<_, Option<String>>(
                    "UPDATE users SET status=3,updated=$2 WHERE id=$1 AND status=0 RETURNING email",
                )
                .bind(uid)
                .bind(Utc::now().naive_utc())
                .fetch_one(&mut *tx)
                .await?
                .unwrap_or_default();
                credentials::revoke_logins(&mut tx, uid).await?;
                // Mail queue availability must never control whether the lock is applied.
                let reset = match self
                    .email_token(&mut tx, uid, &email, Kind::Reset, false)
                    .await
                {
                    Ok(mail) => Some(mail),
                    Err(err) if err.status == StatusCode::SERVICE_UNAVAILABLE => None,
                    Err(err) => return Err(err),
                };
                let warning = self.notice(&email, Notice::AccountLocked).await.ok();
                tx.commit().await?;
                if let Some(mail) = reset {
                    mail.send()
                }
                if let Some(mail) = warning {
                    mail.send()
                }
            }
            _ => tx.commit().await?,
        }
        Err(AuthError::TOTP)
    }
}

pub(super) async fn status(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    let state = api.read_setup(&headers).await?;
    Ok(api.setup_response(state.enabled, &state.secret, &state.url))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Enrollment {
    password: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

pub(super) async fn enroll(
    State(api): State<Api>,
    actor: crate::Principal,
    input: Result<NamedJson<Enrollment>, JsonRejection>,
) -> Result<Response, AuthError> {
    let proof = api.verify(actor, input?.0.password).await?;
    let uid = proof.actor.user_id.get();
    let mut tx = api.lock_proof(&proof).await?;
    let name: String = sqlx::query_scalar(
        "SELECT username FROM users WHERE id=$1 AND NOT EXISTS(SELECT FROM totp WHERE user_id=$1)",
    )
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(EXISTS)?;
    let mut data = Zeroizing::new([0u8; 20]);
    getrandom::fill(data.as_mut()).map_err(|_| AuthError::INTERNAL)?;
    let factor = Builder::new()
        .with_secret(Secret::new_stack(*data))
        .with_issuer(Some("Astering"))
        .with_account_name(name)
        .build()
        .map_err(|_| AuthError::VALIDATION)?;
    let mut url = Zeroizing::new(factor.to_url().map_err(|_| AuthError::VALIDATION)?);
    fit_label(&mut url, uid);
    let secret = Zeroizing::new(factor.secret().to_base32());
    sqlx::query("INSERT INTO totp(user_id,secret,url,enabled) VALUES($1,$2,$3,false)")
        .bind(uid)
        .bind(secret.as_str())
        .bind(url.as_str())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(api.setup_response(false, &secret, &url))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Enable {
    password: String,
    #[serde(default)]
    passcode: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Disable {
    password: String,
    #[serde(default)]
    totp_passcode: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

pub(super) async fn enable(
    State(api): State<Api>,
    actor: crate::Principal,
    input: Result<NamedJson<Enable>, JsonRejection>,
) -> Result<Response, AuthError> {
    let input = input?.0;
    toggle(&api, actor, input.password, input.passcode, true).await
}

pub(super) async fn disable(
    State(api): State<Api>,
    actor: crate::Principal,
    input: Result<NamedJson<Disable>, JsonRejection>,
) -> Result<Response, AuthError> {
    let input = input?.0;
    toggle(&api, actor, input.password, input.totp_passcode, false).await
}

async fn toggle(
    api: &Api,
    actor: crate::Principal,
    password: String,
    passcode: String,
    enable: bool,
) -> Result<Response, AuthError> {
    api.verify_then(actor, password, |proof| {
        apply_factor(api, proof, passcode, enable)
    })
    .await
}

async fn apply_factor(
    api: &Api,
    proof: credentials::Proof,
    passcode: String,
    enable: bool,
) -> Result<Response, AuthError> {
    let uid = proof.actor.user_id.get();
    let mut tx = api.lock_proof(&proof).await?;
    let (id, secret, active): (i64, String, bool) = sqlx::query_as(
        "SELECT id,secret,COALESCE(enabled,false) FROM totp WHERE user_id=$1
         ORDER BY enabled DESC NULLS LAST,id LIMIT 1 FOR UPDATE",
    )
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ABSENT)?;
    // Both endpoints can receive an already active factor. Only the locked
    // database row determines whether a failure counts towards account lockout.
    let factor = if active {
        Factor::Active(secret)
    } else {
        Factor::Draft(secret)
    };
    let mut tx = api.verify_factor(tx, uid, factor, passcode).await?;
    let message = if enable {
        sqlx::query("UPDATE totp SET enabled=true WHERE id=$1 AND user_id=$2")
            .bind(id)
            .bind(uid)
            .execute(&mut *tx)
            .await?;
        credentials::revoke_logins(&mut tx, uid).await?;
        "TOTP was enabled successfully."
    } else {
        sqlx::query("DELETE FROM totp WHERE user_id=$1")
            .bind(uid)
            .execute(&mut *tx)
            .await?;
        "TOTP was disabled successfully."
    };
    tx.commit().await?;
    Ok(api.response("Message", json!({"message":message})))
}

pub(super) async fn qrcode(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    let state = api.read_setup(&headers).await?;
    if state.enabled {
        return Err(PROTECTED);
    }
    let permit = api
        .qr_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| AuthError::RATE)?;
    let jpeg = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        render(&Zeroizing::new(state.url))
    })
    .await
    .map_err(|_| AuthError::INTERNAL)??;
    // Rendering ran outside the SQL transaction. Recheck before disclosure.
    let current = api.read_setup(&headers).await?;
    if current.enabled || current.id != state.id {
        return Err(PROTECTED);
    }
    Ok(([(header::CONTENT_TYPE, "image/jpeg")], jpeg).into_response())
}

fn render(url: &str) -> Result<Vec<u8>, AuthError> {
    const SIDE: usize = 300;
    if !url.starts_with("otpauth://totp/") || url.len() > 3000 {
        return Err(AuthError::VALIDATION);
    }
    let code = QrCode::encode_text(url, QrCodeEcc::Medium).map_err(|_| AuthError::VALIDATION)?;
    let width = code.size() as usize;
    let scale = SIDE / (width + 8);
    let start = (SIDE - width * scale) / 2;
    let mut pixels = Zeroizing::new(vec![255u8; SIDE * SIDE]);
    for y in 0..width {
        for x in 0..width {
            if code.get_module(x as i32, y as i32) {
                for row in 0..scale {
                    let left = (start + y * scale + row) * SIDE + start + x * scale;
                    pixels[left..left + scale].fill(0);
                }
            }
        }
    }
    let mut jpeg = Vec::new();
    Encoder::new(&mut jpeg, 94)
        .encode(&pixels, SIDE as u16, SIDE as u16, ColorType::Luma)
        .map_err(|_| AuthError::INTERNAL)?;
    Ok(jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scan(uri: &str) {
        let jpeg = render(uri).ok().unwrap();
        let pixels = jpeg_decoder::Decoder::new(jpeg.as_slice())
            .decode()
            .unwrap();
        let data = quircs::Quirc::default()
            .identify(300, 300, &pixels)
            .next()
            .unwrap()
            .unwrap()
            .decode()
            .unwrap();
        assert!(data.payload == uri.as_bytes());
    }

    #[test]
    fn otp_labels_fit_maximum_names_without_touching_provisioning() {
        for (name, shorten) in [
            ("星图助理+50%".to_string(), false),
            ("x".repeat(250), true),
            ("日".repeat(250), true),
            ("🌐".repeat(250), true),
            ("a%2B+汉🌟".repeat(35), true),
        ] {
            let factor = Builder::new()
                .with_secret(Secret::new_stack([23u8; 20]))
                .with_issuer(Some("Astering"))
                .with_account_name(name.as_str())
                .build()
                .unwrap();
            let value = factor.to_url().unwrap();
            let secret = factor.secret().to_base32();
            let old_label = value
                .split_once('?')
                .unwrap()
                .0
                .replace("Astering:", "Astering%3A");
            let old = format!(
                "{old_label}?algorithm=SHA1&digits=6&issuer=Astering&period=30&secret={secret}"
            );
            for mut uri in [value, old] {
                let original = uri.clone();
                fit_label(&mut uri, i64::MAX);
                assert!(uri.len() <= 224);
                assert!(uri.split_once('?').unwrap().1 == original.split_once('?').unwrap().1);
                let decoded = Totp::from_url(&uri).unwrap();
                assert!(decoded.secret().to_base32() == secret);
                assert_eq!(decoded.issuer(), Some("Astering"));
                if shorten {
                    let prefix = &name[..name.floor_char_boundary(27)];
                    assert_eq!(decoded.account_name(), format!("{prefix}-uid-{}", i64::MAX));
                } else {
                    assert!(uri == original);
                }
                scan(&uri);
            }
        }
    }
}
