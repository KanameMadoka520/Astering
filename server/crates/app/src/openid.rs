//! OpenID host integration. Configuration must opt in; there are no built-in
//! providers. Only use the pre-validated, pinned transport for a single URL.
use crate::config::setting;
use astering_agent_runtime::{checked_get, checked_post};
use astering_identity::{
    AuthError, IdentityConfig,
    openid::{Host, Request, UNAVAILABLE},
};
use sqlx::PgConnection;
use std::{future::Future, pin::Pin, sync::Arc};
use url::Url;
use zeroize::Zeroizing;

mod images;
mod private;
pub(crate) use images::Pending;

pub(crate) fn configure(auth: &mut IdentityConfig) -> Result<Option<Pending>, &'static str> {
    if !setting("AUTH_OPENID_ENABLED", "false")
        .parse::<bool>()
        .map_err(|_| "Invalid auth.openid.enabled")?
    {
        return Ok(None);
    }
    let raw = Zeroizing::new(setting("AUTH_OPENID_PROVIDERS", ""));
    let pin = private::Pin::load(&raw)?.map(Arc::new);
    let (photos, pending) = match setting("AUTH_OPENID_SYNC_AVATAR", "false").as_str() {
        "0" | "false" => (None, None),
        "1" | "true" => {
            let (sender, queue) = images::channel(pin.clone());
            (Some(sender), Some(queue))
        }
        _ => return Err("Expected ASTERING_AUTH_OPENID_SYNC_AVATAR=true or false"),
    };
    auth.set_openid(&raw, Arc::new(Network { pin, photos }))
        .map_err(|_| "Invalid auth.openid.providers")?;
    Ok(pending)
}

struct Network {
    pin: Option<Arc<private::Pin>>,
    photos: Option<images::Sender>,
}

type Task<'a, T> = Pin<Box<dyn Future<Output = Result<T, AuthError>> + Send + 'a>>;
impl Host for Network {
    fn endpoints(
        &self,
        provider: &str,
        token: &Url,
        jwks: &Url,
        userinfo: Option<&Url>,
    ) -> Result<(), AuthError> {
        if let Some(pin) = self.pin.as_ref() {
            pin.validate(provider, token, jwks, userinfo)?;
        }
        Ok(())
    }

    fn picture(&self, picture: astering_identity::openid::Picture) {
        if let Some(sender) = &self.photos
            && sender.try_send(picture).is_err()
        {
            tracing::warn!("OpenID profile image queue busy");
        }
    }

    fn fetch<'a>(
        &'a self,
        provider: &'a str,
        url: &'a Url,
        request: Request<'a>,
    ) -> Task<'a, Zeroizing<Vec<u8>>> {
        Box::pin(async move {
            let builder = if let Some(pin) = self.pin.as_ref()
                && pin.owns(provider, url)?
            {
                pin.request(url, &request)?
            } else if matches!(&request, Request::Exchange { .. }) {
                checked_post(url.clone()).await.map_err(|_| UNAVAILABLE)?
            } else {
                checked_get(url.clone()).await.map_err(|_| UNAVAILABLE)?
            };
            let builder = match request {
                Request::Metadata => builder,
                Request::UserInfo(token) => builder.bearer_auth(token),
                Request::Exchange {
                    client,
                    secret,
                    code,
                    redirect,
                    post,
                } => {
                    let body = {
                        let mut form = url::form_urlencoded::Serializer::new(String::new());
                        form.append_pair("grant_type", "authorization_code")
                            .append_pair("code", code)
                            .append_pair("redirect_uri", redirect);
                        if post {
                            form.append_pair("client_id", client)
                                .append_pair("client_secret", secret);
                        }
                        form.finish()
                    };
                    let mut request = builder;
                    if !post {
                        // RFC 6749 §2.3.1 applies form encoding to both halves
                        // before constructing the HTTP Basic credentials.
                        let encode = |s: &str| {
                            url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>()
                        };
                        request = request.basic_auth(encode(client), Some(encode(secret)));
                    }
                    request
                        .header("Content-Type", "application/x-www-form-urlencoded")
                        .body(body)
                }
            };
            let mut response = builder
                .timeout(crate::config::outgoing(12))
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|_| UNAVAILABLE)?;
            let mut data = Zeroizing::new(Vec::new());
            if !response.status().is_success() {
                if response.status().is_client_error() {
                    return Ok(data);
                }
                return Err(UNAVAILABLE);
            }
            while let Some(bytes) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
                if bytes.len() + data.len() > 1024 * 1024 {
                    return Err(UNAVAILABLE);
                }
                data.extend_from_slice(&bytes)
            }
            Ok(data)
        })
    }

    fn cleanup<'a>(
        &'a self,
        db: &'a mut PgConnection,
        user: i64,
        teams: &'a [i64],
    ) -> Task<'a, ()> {
        cleanup(db, user, teams)
    }
}
pub(super) fn cleanup<'a>(db: &'a mut PgConnection, user: i64, teams: &'a [i64]) -> Task<'a, ()> {
    Box::pin(async move {
        let roots: Vec<i64> = sqlx::query_scalar(
            "SELECT DISTINCT project_id FROM team_projects WHERE team_id=ANY($1)",
        )
        .bind(teams)
        .fetch_all(&mut *db)
        .await?;
        crate::collaboration::lock_scope(db, &roots)
            .await
            .map_err(|_| AuthError::INTERNAL)?;
        crate::collaboration::cleanup(db, &[user], &roots)
            .await
            .map_err(|_| AuthError::INTERNAL)
    })
}
