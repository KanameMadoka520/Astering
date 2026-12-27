//! Only signature keys from the configured issuer's discovered key set may
//! vouch for claims. Never accept token-supplied URLs or symmetric JWTs.
use super::*;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use jsonwebtoken::{
    Algorithm, DecodingKey, Validation, decode, decode_header,
    jwk::{KeyOperations, PublicKeyUse},
};
use sha2::{Digest, Sha256, Sha384, Sha512};

#[derive(Deserialize)]
struct Tokens {
    id_token: String,
    access_token: Option<String>,
}
#[derive(Deserialize)]
struct Signed {
    iat: i64,
    azp: Option<String>,
    aud: Value,
    nonce: Option<String>,
    at_hash: Option<String>,
    #[serde(flatten)]
    person: Person,
}
#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct Person {
    pub sub: String,
    pub email: String,
    pub email_verified: Value,
    pub name: String,
    pub preferred_username: String,
    pub nickname: String,
    pub picture: Option<String>,
    pub vikunja_groups: Vec<Group>,
    pub extra_settings_links: BTreeMap<String, Value>,
}
#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct Group {
    pub name: String,
    pub description: String,
    #[serde(rename = "oidcID")]
    pub id: Value,
}
pub(super) struct Verified {
    pub person: Person,
    pub hint: Zeroizing<String>,
}

fn access_hash(alg: Algorithm, raw: &str) -> Outcome<String> {
    let bytes = match alg {
        Algorithm::RS256 | Algorithm::PS256 | Algorithm::ES256 => {
            Sha256::digest(raw.as_bytes()).to_vec()
        }
        Algorithm::RS384 | Algorithm::PS384 | Algorithm::ES384 => {
            Sha384::digest(raw.as_bytes()).to_vec()
        }
        Algorithm::RS512 | Algorithm::PS512 | Algorithm::EdDSA => {
            Sha512::digest(raw.as_bytes()).to_vec()
        }
        _ => return Err(REJECTED),
    };
    Ok(URL_SAFE_NO_PAD.encode(&bytes[..bytes.len() / 2]))
}
fn verify(
    meta: &Metadata,
    client: &str,
    issuer: &str,
    raw: &str,
    nonce: Option<&str>,
    access: Option<&str>,
) -> Outcome<Person> {
    let h = decode_header(raw).map_err(|_| REJECTED)?;
    if !meta.algorithms.contains(&h.alg) || h.crit.as_ref().is_some_and(|v| !v.is_empty()) {
        return Err(REJECTED);
    }
    let mut validation = Validation::new(h.alg);
    validation.set_issuer(&[issuer]);
    validation.set_audience(&[client]);
    validation.set_required_spec_claims(&["sub", "iss", "aud", "exp"]);
    validation.validate_nbf = true;
    validation.leeway = 0;
    let tokens = meta
        .keys
        .iter()
        .filter(|jwk| {
            let p = &jwk.common;
            h.kid.as_ref().is_none_or(|k| Some(k) == p.key_id.as_ref())
                && p.public_key_use
                    .as_ref()
                    .is_none_or(|v| *v == PublicKeyUse::Signature)
                && p.key_operations
                    .as_ref()
                    .is_none_or(|ops| ops.contains(&KeyOperations::Verify))
                && p.key_algorithm
                    .as_ref()
                    .is_none_or(|alg| alg.to_string() == format!("{:?}", h.alg))
        })
        .take(8);
    let signed = tokens
        .filter_map(|jwk| DecodingKey::from_jwk(jwk).ok())
        .find_map(|key| decode::<Signed>(raw, &key, &validation).ok())
        .ok_or(REJECTED)?
        .claims;
    if signed.iat > Utc::now().timestamp() + 60
        || !short(&signed.person.sub, 250)
        || signed.azp.as_deref().is_some_and(|s| s != client)
        || (signed.aud.as_array().is_some_and(|a| a.len() > 1) && signed.azp.is_none())
        || signed.nonce.as_deref() != nonce
    {
        return Err(REJECTED);
    }
    if let Some(expected) = signed.at_hash
        && access_hash(h.alg, access.ok_or(REJECTED)?)? != expected
    {
        return Err(REJECTED);
    }
    Ok(signed.person)
}
impl Person {
    pub(super) fn verified_email(&self) -> bool {
        self.email_verified.as_bool() == Some(true)
            || matches!(self.email_verified.as_str(), Some("true" | "1"))
    }
    fn merge(&mut self, other: Self, force: bool) -> Outcome<()> {
        if other.sub != self.sub {
            return Err(REJECTED);
        }
        if self.email.is_empty() || force && !other.email.is_empty() {
            self.email = other.email;
            self.email_verified = other.email_verified;
        }
        if self.name.is_empty() || force && !other.name.is_empty() {
            self.name = other.name;
        }
        if self.preferred_username.is_empty() || force && !other.preferred_username.is_empty() {
            self.preferred_username = other.preferred_username;
        }
        if self.preferred_username.is_empty() {
            self.preferred_username = other.nickname;
        }
        if self.picture.as_deref().is_none_or(str::is_empty)
            || force && other.picture.as_deref().is_some_and(|url| !url.is_empty())
        {
            self.picture = other.picture;
        }
        if self.vikunja_groups.is_empty() || force && !other.vikunja_groups.is_empty() {
            self.vikunja_groups = other.vikunja_groups;
        }
        if self.extra_settings_links.is_empty() || force && !other.extra_settings_links.is_empty() {
            self.extra_settings_links = other.extra_settings_links;
        }
        Ok(())
    }
}
impl Provider {
    pub(super) async fn exchange(&self, all: &Providers, body: &Callback) -> Outcome<Verified> {
        let mut meta = self.refresh(all, false).await?;
        let response: Tokens = all
            .ask(
                &self.key,
                &meta.token,
                Request::Exchange {
                    client: &self.client,
                    secret: &self.secret,
                    code: &body.code,
                    redirect: &body.redirect_url,
                    post: meta.post,
                },
            )
            .await?;
        let hint = Zeroizing::new(response.id_token);
        if !short(&hint, 65536) {
            return Err(REJECTED);
        }
        let access = response.access_token.map(Zeroizing::new);
        let token = access.as_ref().map(|s| s.as_str());
        let header = decode_header(&hint).map_err(|_| REJECTED)?;
        if let Some(kid) = header.kid
            && !meta
                .keys
                .iter()
                .any(|k| k.common.key_id.as_ref() == Some(&kid))
        {
            meta = self.refresh(all, true).await?;
        }
        let mut person = verify(
            &meta,
            &self.client,
            &self.settings.authurl,
            &hint,
            body.nonce.as_deref(),
            token,
        )?;
        let force = self.settings.forceuserinfo;
        if force
            || person.email.is_empty()
            || person.name.is_empty()
            || person.preferred_username.is_empty()
            // .81 also loads userinfo for a missing profile photo. An
            // otherwise complete token may omit the user's team grants.
            || person.picture.as_deref().is_none_or(str::is_empty)
        {
            if let Some(url) = meta.userinfo.as_ref() {
                let info: Person = all
                    .ask(&self.key, url, Request::UserInfo(token.ok_or(REJECTED)?))
                    .await?;
                person.merge(info, force)?
            } else if force {
                return Err(REJECTED);
            }
        }
        if person.email.is_empty() {
            return Err(AuthError::new(
                StatusCode::PRECONDITION_FAILED,
                1019,
                "No email provided.",
            ));
        }
        crate::recovery::validate_email(&person.email)?;
        if person.name.chars().count() > 250
            || person.name.contains(char::is_control)
            || person.vikunja_groups.len() > 256
        {
            return Err(REJECTED);
        }
        person.extra_settings_links.retain(|name, v| {
            short(name, 200)
                && v.as_str()
                    .is_some_and(|url| url.len() <= 2048 && valid_url(url).is_ok())
        });
        Ok(Verified { person, hint })
    }
}
