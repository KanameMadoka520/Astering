use super::*;
use axum::extract::rejection::JsonRejection;
use email_address::EmailAddress;
use serde::{Deserialize, Serialize};
use std::{env, net::IpAddr};
use zeroize::Zeroize;

fn allowed(uid: i64) -> bool {
    let ids = env::var_os("ASTERING_SETTINGS_ADMIN_IDS")
        .or_else(|| env::var_os("TCYMC_SETTINGS_ADMIN_IDS"));
    uid > 0
        && ids.is_some_and(|s| {
            s.to_string_lossy()
                .split(',')
                .any(|v| v.trim().parse::<i64>() == Ok(uid))
        })
}
pub(super) async fn access(State(app): State<Application>, actor: Actor) -> Json<Value> {
    app.envelope(
        "SettingsAccessBodyBody",
        json!({"can_manage_mail":allowed(actor.id())}),
    )
}

#[derive(Clone, Copy)]
pub(super) enum Message {
    Forbidden,
    Conflict,
    Unavailable,
    Host,
    Address,
    Key,
    Credentials,
    Required,
}
impl Message {
    fn error(self, headers: &HeaderMap) -> Problem {
        let zh = headers
            .get("accept-language")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| {
                s.trim()
                    .get(..2)
                    .is_some_and(|v| v.eq_ignore_ascii_case("zh"))
            });
        let (code, en, cn) = match self {
            Self::Required => (
                400,
                "Provide the port, authentication type and TLS mode.",
                "请填写端口，并选择认证方式和 TLS 模式。",
            ),
            Self::Forbidden => (
                403,
                "Only site-settings administrators can manage SMTP.",
                "只有站点配置管理员可以管理发信配置。",
            ),
            Self::Conflict => (
                409,
                "Settings changed in another session. Reload before saving again.",
                "配置已在其他页面更改，请刷新后重新修改再保存。",
            ),
            Self::Unavailable => (
                500,
                "Could not verify the saved mail settings. Reload before retrying.",
                "无法确认邮件设置的保存状态，请刷新后再试。",
            ),
            Self::Host => (
                400,
                "Enter a hostname or IP address, without a URL scheme, port or path.",
                "请填写域名或 IP 地址，不要包含 https://、端口或路径。",
            ),
            Self::Address => (
                400,
                "Enter a valid sender email and username without line breaks.",
                "请填写有效的发信邮箱，邮箱和用户名不能包含换行。",
            ),
            Self::Key => (
                400,
                "Enter the SMTP password again when changing the host or username.",
                "更换 SMTP 地址或用户名时，请重新填写密码。",
            ),
            Self::Credentials => (
                400,
                "SMTP authentication requires a username and password.",
                "启用 SMTP 认证需要填写用户名和密码。",
            ),
        };
        Problem::Request(
            StatusCode::from_u16(code).expect("constant status"),
            0,
            if zh { cn } else { en },
        )
    }
}

// Go's encrypted record uses exported field names. Never expose this type as
// an HTTP response or derive Debug. Public output has an explicit allowlist.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct Runtime {
    pub enabled: bool,
    host: String,
    port: u16,
    username: String,
    password: String,
    from_email: String,
    auth_type: String,
    #[serde(rename = "TLSMode")]
    tls_mode: String,
    #[serde(rename = "SkipTLSVerify")]
    skip_tls_verify: bool,
    pub revision: i64,
}
impl Drop for Runtime {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}
impl Runtime {
    pub fn environment() -> std::result::Result<Self, &'static str> {
        use crate::config::setting;
        delivery::validate()?;
        let flag = |name| {
            setting(name, "false")
                .parse::<bool>()
                .map_err(|_| "Invalid mailer flag")
        };
        let auth_type = setting("MAILER_AUTHTYPE", "plain");
        Ok(Self {
            enabled: flag("MAILER_ENABLED")?,
            host: setting("MAILER_HOST", ""),
            port: setting("MAILER_PORT", "587")
                .parse()
                .map_err(|_| "Invalid mail port")?,
            username: setting("MAILER_USERNAME", ""),
            password: setting("MAILER_PASSWORD", ""),
            from_email: setting("MAILER_FROMEMAIL", "mail@astering"),
            auth_type: if auth_type.is_empty() {
                "none".into()
            } else {
                auth_type
            },
            tls_mode: if flag("MAILER_FORCESSL")? {
                "tls"
            } else {
                "auto"
            }
            .into(),
            skip_tls_verify: flag("MAILER_SKIPTLSVERIFY")?,
            revision: 0,
        })
    }
    fn public(&self) -> Value {
        json!({"enabled":self.enabled,"host":self.host,"port":self.port,"username":self.username,
            "from_email":self.from_email,"auth_type":self.auth_type,"tls_mode":self.tls_mode,
            "skip_tls_verify":self.skip_tls_verify,"revision":self.revision,
            "has_password":!self.password.is_empty(),"source":if self.revision>0{"saved"}else{"environment"},
            "clear_password":false})
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Update {
    #[serde(default, deserialize_with = "crate::object::empty_if_null")]
    enabled: bool,
    #[serde(default, deserialize_with = "crate::object::empty_if_null")]
    host: String,
    port: Option<u16>,
    #[serde(default, deserialize_with = "crate::object::empty_if_null")]
    username: String,
    #[serde(default, deserialize_with = "crate::object::empty_if_null")]
    password: String,
    #[serde(default, deserialize_with = "crate::object::empty_if_null")]
    clear_password: bool,
    #[serde(default, deserialize_with = "crate::object::empty_if_null")]
    from_email: String,
    auth_type: Option<String>,
    tls_mode: Option<String>,
    #[serde(default, deserialize_with = "crate::object::empty_if_null")]
    skip_tls_verify: bool,
    #[serde(default, deserialize_with = "crate::object::empty_if_null")]
    revision: i64,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    source: Option<String>,
    #[serde(rename = "has_password")]
    _has_password: Option<bool>,
}
impl Drop for Update {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}
impl Update {
    fn valid(&self) -> bool {
        self.port != Some(0)
            && self.host.chars().count() <= 253
            && self.username.chars().count() <= 320
            && self.from_email.chars().count() <= 320
            && self.password.chars().count() <= 4096
            && matches!(
                self.auth_type.as_deref(),
                None | Some("plain" | "login" | "cram-md5" | "none")
            )
            && matches!(
                self.tls_mode.as_deref(),
                None | Some("auto" | "starttls" | "tls")
            )
            && matches!(self.source.as_deref(), None | Some("environment" | "saved"))
    }
    pub(super) fn apply(mut self, mut old: Runtime) -> std::result::Result<Runtime, Message> {
        if self.revision != old.revision {
            return Err(Message::Conflict);
        }
        // A missing protocol field is a domain error after checking the
        // revision. Invalid values already failed schema validation above.
        let (Some(port), Some(auth_type), Some(tls_mode)) =
            (self.port, self.auth_type.take(), self.tls_mode.take())
        else {
            return Err(Message::Required);
        };
        let host = self.host.trim();
        let username = self.username.trim();
        let sender = self.from_email.trim();
        if self.enabled && host.is_empty()
            || host.contains(['/', '@', '?', '#', '\\'])
            || host.chars().any(|c| c.is_control() || c.is_whitespace())
            || host.contains(':') && host.parse::<IpAddr>().is_err()
        {
            return Err(Message::Host);
        }
        if username.contains(['\n', '\r', '\0'])
            || sender.contains(['\n', '\r', '\0'])
            || if sender.is_empty() {
                self.enabled
            } else {
                !EmailAddress::is_valid(sender)
            }
        {
            return Err(Message::Address);
        }
        let password = if self.clear_password {
            String::new()
        } else if !self.password.is_empty() {
            std::mem::take(&mut self.password)
        } else {
            if !old.password.is_empty()
                && (!old.host.eq_ignore_ascii_case(host) || old.username != username)
            {
                return Err(Message::Key);
            }
            std::mem::take(&mut old.password)
        };
        let next = Runtime {
            enabled: self.enabled,
            host: host.to_owned(),
            port,
            username: username.to_owned(),
            password,
            from_email: sender.to_owned(),
            auth_type,
            tls_mode,
            skip_tls_verify: self.skip_tls_verify,
            revision: old.revision.checked_add(1).ok_or(Message::Unavailable)?,
        };
        if next.enabled
            && next.auth_type != "none"
            && (next.username.is_empty() || next.password.is_empty())
        {
            return Err(Message::Credentials);
        }
        Ok(next)
    }
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    public(app, actor, headers, None).await
}
pub(super) async fn update(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
    input: std::result::Result<crate::object::NamedJson<Update>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>)> {
    if !allowed(actor.id()) {
        return Err(Message::Forbidden.error(&headers));
    }
    let request = input.map_err(|_| Problem::invalid())?.0;
    if !request.valid() {
        return Err(Problem::invalid());
    }
    Ok((
        StatusCode::CREATED,
        public(app, actor, headers, Some(request)).await?,
    ))
}
async fn public(
    app: Application,
    actor: Actor,
    headers: HeaderMap,
    request: Option<Update>,
) -> Result<Json<Value>> {
    if !allowed(actor.id()) {
        return Err(Message::Forbidden.error(&headers));
    }
    // Keep the SID and account locked until the atomic rename has completed.
    // The blocking task owns the transaction even if the caller disconnects.
    let tx = app.0.auth.begin_authorized(&actor.0).await?;
    let store = app.0.system.mail.clone();
    let (tx, output) = tokio::task::spawn_blocking(move || {
        let result = match request {
            Some(u) => store.save(u),
            None => store.read(),
        }
        .map(|s| s.public());
        (tx, result)
    })
    .await
    .map_err(|_| Message::Unavailable.error(&headers))?;
    let output = output.map_err(|m| m.error(&headers))?;
    tx.commit().await?;
    Ok(app.envelope("MailSettings", output))
}

pub(super) mod delivery;

/// Check effective settings without logging the relay, credentials or sender.
/// The optional .81-compatible TCP test never issues SMTP commands.
pub(super) async fn diagnose(
    runtime: &Runtime,
    connect: bool,
) -> std::result::Result<&'static str, &'static str> {
    if !runtime.enabled {
        return Ok("disabled");
    }
    if runtime.port == 0
        || runtime.host.is_empty()
        || runtime
            .host
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
        || runtime.host.contains(['/', '@', '?', '#', '\\'])
        || runtime.host.contains(':') && runtime.host.parse::<IpAddr>().is_err()
        || !EmailAddress::is_valid(&runtime.from_email)
        || !matches!(
            runtime.auth_type.as_str(),
            "plain" | "login" | "cram-md5" | "none"
        )
        || runtime.auth_type != "none"
            && (runtime.username.is_empty() || runtime.password.is_empty())
        || !matches!(runtime.tls_mode.as_str(), "auto" | "tls" | "starttls")
    {
        return Err("Check the SMTP host, port, sender and authentication settings");
    }
    if runtime.skip_tls_verify {
        return Err("SMTP certificate verification is disabled");
    }
    if connect {
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            tokio::net::TcpStream::connect((runtime.host.as_str(), runtime.port)),
        )
        .await
        .map_err(|_| "SMTP probe timed out")?
        .map_err(|_| "SMTP TCP probe failed")?;
        Ok("TCP connection accepted, no message sent")
    } else {
        Ok("configured, network not probed")
    }
}
