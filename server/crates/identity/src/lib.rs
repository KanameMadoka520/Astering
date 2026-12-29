//! Browser identity and session lifecycle, compatible with the .81 PostgreSQL layout.
//!
//! Only verified human SIDs and non-exportable scheduled jobs can produce a
//! Principal. Link shares and API keys use separate capability checks.
#![forbid(unsafe_code)]

mod accounts;
mod activity;
pub use activity::observe as observe_request;
pub mod admin;
mod api_keys;
mod automation;
pub use api_keys::{ApiKey, Permissions};
mod caldav;
pub use caldav::CalendarUser;
mod cleanup;
pub use cleanup::Expired;
mod creation;
pub use creation::{InvalidCreationKey, confirmed_post, creation_key};
mod defaults;
pub use defaults::Defaults;
mod credentials;
mod deletion;
pub use deletion::check_account_removal;
mod invites;
mod modules;
pub use modules::Modules;
mod audit;
pub use audit::{Activity, AuditActor, AuditOptions, TaskEvent};
mod recovery;
mod registration;
mod replay;
pub use recovery::{AccountMail, Notice};
mod error;
mod external;
mod handshake;
pub mod ldap;
mod link;
mod local;
pub use link::Link;
mod mfa;
mod oauth;
pub mod openid;
mod operator;
pub use operator::AccountCommand;
mod profile;
use profile::preferences;
mod sessions;
pub mod throttle;
mod token;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::DefaultBodyLimit,
    http::{HeaderMap, HeaderValue, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use chrono::Utc;
use jsonwebtoken::{DecodingKey, EncodingKey};
use serde::Serialize;
use sqlx::{PgConnection, PgPool};
use tokio::sync::Semaphore;
use url::Url;

pub use error::AuthError;
pub use throttle::RateLimits;
use throttle::Throttle;

pub struct IdentityConfig {
    defaults: Defaults,
    modules: Modules,
    journal: Option<Arc<audit::Writer>>,
    calendar: caldav::Cache,
    openid: Option<Arc<openid::Providers>>,
    ldap: Option<Arc<ldap::Directory>>,
    pub caldav_enabled: bool,
    signing: EncodingKey,
    verification: DecodingKey,
    public_url: Url,
    pub timezone: String,
    pub local_enabled: bool,
    pub link_sharing_enabled: bool,
    pub registration_enabled: bool,
    pub deletion_enabled: bool,
    pub mailer_enabled: bool,
    mailer_policy: Option<Arc<dyn Fn() -> Option<bool> + Send + Sync>>,
    pub totp_enabled: bool,
    shared_totp: bool,
    mail_queue: Option<tokio::sync::mpsc::Sender<AccountMail>>,
    pub max_items_per_page: u32,
    pub limits: RateLimits,
    access_ttl: u32,
    session_ttl: u32,
    long_ttl: u32,
    bcrypt_cost: u32,
}

impl IdentityConfig {
    pub fn new(service_secret: impl AsRef<[u8]>, public_url: &str) -> Result<Self, AuthError> {
        let public_url = Url::parse(public_url).map_err(|_| AuthError::CONFIG)?;
        if !matches!(public_url.scheme(), "http" | "https")
            || public_url.host().is_none()
            || !public_url.username().is_empty()
            || public_url.password().is_some()
            || public_url.query().is_some()
            || public_url.fragment().is_some()
            || public_url.path().contains(';')
        {
            return Err(AuthError::CONFIG);
        }
        let secret = service_secret.as_ref();
        Ok(Self {
            modules: Modules::default(),
            journal: None,
            calendar: caldav::Cache::new()?,
            openid: None,
            ldap: None,
            caldav_enabled: true,
            signing: EncodingKey::from_secret(secret).map_err(|_| AuthError::CONFIG)?,
            verification: DecodingKey::from_secret(secret).map_err(|_| AuthError::CONFIG)?,
            public_url,
            timezone: "GMT".into(),
            defaults: Defaults::default(),
            local_enabled: true,
            link_sharing_enabled: true,
            registration_enabled: false,
            deletion_enabled: true,
            mailer_enabled: false,
            mailer_policy: None,
            totp_enabled: true,
            shared_totp: false,
            mail_queue: None,
            max_items_per_page: 50,
            limits: RateLimits::default(),
            access_ttl: 600,
            session_ttl: 259_200,
            long_ttl: 2_592_000,
            bcrypt_cost: 11,
        })
    }

    /// The existing service.jwtttlshort, service.jwtttl and service.jwtttllong values in seconds.
    pub fn set_lifetimes(&mut self, access: u32, session: u32, long: u32) -> Result<(), AuthError> {
        if [access, session, long].contains(&0) {
            return Err(AuthError::CONFIG);
        }
        self.access_ttl = access;
        self.session_ttl = session;
        self.long_ttl = long;
        Ok(())
    }

    pub fn set_bcrypt_cost(&mut self, cost: u32) -> Result<(), AuthError> {
        if !(4..=31).contains(&cost) {
            return Err(AuthError::CONFIG);
        }
        self.bcrypt_cost = cost;
        Ok(())
    }

    fn ttl(&self, long: bool) -> u32 {
        if long {
            self.long_ttl
        } else {
            self.session_ttl
        }
    }
}

#[derive(Clone)]
pub struct Identity {
    zones: Arc<tokio::sync::OnceCell<Vec<String>>>,
    pool: PgPool,
    config: Arc<IdentityConfig>,
    bcrypt_slots: Arc<Semaphore>,
    qr_slots: Arc<Semaphore>,
    throttle: Arc<Throttle>,
    totp: Arc<local::TotpState>,
    cooldown: Arc<recovery::Cooldown>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Serialize)]
#[serde(transparent)]
pub struct AccountId(i64);

impl AccountId {
    pub fn get(self) -> i64 {
        self.0
    }
}

#[derive(Clone)]
pub struct Principal {
    automation: bool,
    pub user_id: AccountId,
    sid: String,
    expires_at: i64,
}

impl Principal {
    pub fn is_automation(&self) -> bool {
        self.automation
    }
    pub fn session_id(&self) -> &str {
        &self.sid
    }

    /// Signed access expiry in Unix seconds. Live clients may use this to
    /// plan renewal. It does not replace revalidation for revoked sessions.
    pub fn expires_at(&self) -> i64 {
        self.expires_at
    }

    /// Within the caller's write transaction, before acquiring resource locks.
    /// Always take the user lock before any SID lock, as in revocation.
    pub async fn revalidate(&self, conn: &mut PgConnection) -> Result<(), AuthError> {
        let user = sqlx::query_scalar::<_, i64>(
            "SELECT id, set_config('astering.actor_id',id::text,true) FROM users
             WHERE id=$1 AND status=0 AND COALESCE(bot_owner_id,0)=0
               AND (NOT $2 OR NULLIF(deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL) FOR SHARE",
        )
        .bind(self.user_id.get())
        .bind(self.automation)
        .fetch_optional(&mut *conn)
        .await?;
        if user.is_none() {
            return Err(AuthError::TOKEN);
        }
        let session = sqlx::query_scalar::<_, i64>(
            "SELECT user_id FROM sessions WHERE id=$1 AND user_id=$2 FOR SHARE",
        )
        .bind(&self.sid)
        .bind(self.user_id.get())
        .fetch_optional(conn)
        .await?;
        if session.is_none() || self.expires_at <= Utc::now().timestamp() {
            return Err(AuthError::TOKEN);
        }
        if !self.automation {
            activity::verified(self.user_id.get());
        }
        Ok(())
    }
}

impl Identity {
    /// Server zone used when the account has no explicit timezone.
    pub fn default_timezone(&self) -> &str {
        &self.config.timezone
    }

    pub fn deletion_enabled(&self) -> bool {
        self.config.deletion_enabled
    }

    pub fn new(pool: PgPool, config: IdentityConfig) -> Self {
        Self {
            pool,
            zones: Arc::default(),
            totp: Arc::default(),
            cooldown: Arc::default(),
            throttle: Arc::new(Throttle::new(config.limits)),
            config: Arc::new(config),
            bcrypt_slots: Arc::new(Semaphore::new(2)),
            qr_slots: Arc::new(Semaphore::new(2)),
        }
    }

    /// Verifies the JWT and current account/session state. Does not trust role
    /// claims and does not cache positive results across requests.
    pub async fn authenticate(&self, headers: &HeaderMap) -> Result<Principal, AuthError> {
        let principal = self.config.parse_access(headers)?;
        let live: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id
             WHERE s.id=$1 AND s.user_id=$2 AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0)",
        )
        .bind(principal.session_id())
        .bind(principal.user_id.get())
        .fetch_one(&self.pool)
        .await?;
        if !live || principal.expires_at <= Utc::now().timestamp() {
            return Err(AuthError::TOKEN);
        }
        activity::verified(principal.user_id.get());
        Ok(principal)
    }

    /// Recheck a previously authenticated SID in a short write transaction.
    /// No external call or response streaming may run while this is held.
    pub async fn begin_authorized(
        &self,
        principal: &Principal,
    ) -> Result<sqlx::Transaction<'static, sqlx::Postgres>, AuthError> {
        let mut tx = self.pool.begin().await?;
        principal.revalidate(&mut tx).await?;
        Ok(tx)
    }

    pub fn schema(&self, name: &str) -> String {
        format!(
            "{}/api/v2/schemas/{name}.json",
            self.config.public_url.as_str().trim_end_matches('/')
        )
    }

    /// Mount with Router::nest("/api/v2", identity.router()).
    pub fn router(&self) -> Router {
        self.routes(false)
    }

    /// Mount separately under /api/v1 for legacy clients.
    pub fn v1_router(&self) -> Router {
        self.routes(true)
    }

    fn routes(&self, legacy: bool) -> Router {
        let state = Api {
            identity: self.clone(),
            legacy,
        };
        let mut public = Router::new();
        if self.config.openid.is_some() {
            public = public.route("/auth/openid/{provider}/callback", post(openid::callback));
        }
        if self.config.link_sharing_enabled {
            public = public.route("/shares/{share}/auth", post(link::exchange));
        }
        if self.config.local_enabled || self.ldap_enabled() {
            public = public.route("/login", post(local::login));
        }
        if self.config.local_enabled {
            public = public
                .route("/register", post(registration::register))
                .route("/user/confirm", post(recovery::confirm))
                .route("/user/password/token", post(recovery::request))
                .route("/user/password/reset", post(credentials::reset));
        }
        if !legacy && self.config.local_enabled {
            public = public.route("/invite-links/check", post(invites::check));
        }
        if !legacy {
            public = public
                .route("/user/account-sessions/remember", post(accounts::remember))
                .route("/user/account-sessions/switch", post(accounts::switch))
                .route("/user/account-sessions/forget", post(accounts::forget))
                .route("/user/account-sessions/clear", post(accounts::clear));
        }
        let mut router = Router::new()
            .route(
                "/user/settings/token/caldav",
                if legacy {
                    get(caldav::list).put(caldav::create)
                } else {
                    get(caldav::list).post(caldav::create)
                },
            )
            .route("/user/settings/token/caldav/{id}", delete(caldav::remove))
            .route("/user", get(profile::current))
            .route("/user/timezones", get(preferences::timezones))
            .route("/user/password", post(credentials::change))
            .route("/token/test", get(sessions::test).post(sessions::check))
            .route("/user/sessions", get(sessions::list))
            .route("/user/sessions/{id}", delete(sessions::revoke));

        if self.config.link_sharing_enabled {
            router = router.route("/user/token", post(link::renew));
        }
        if legacy {
            router = router
                .route("/user/logout", post(sessions::logout))
                .route("/user/settings/email", post(recovery::update))
                .route(
                    "/user/settings/avatar",
                    get(profile::avatar_provider).post(preferences::avatar),
                )
                .route(
                    "/user/settings/general",
                    post(preferences::settings).layer(DefaultBodyLimit::max(1024 * 1024)),
                );
        } else {
            router = router
                .route("/logout", post(sessions::logout))
                .route(
                    "/admin/invite-links",
                    get(invites::list).post(invites::create),
                )
                .route("/admin/invite-links/{id}", delete(invites::delete))
                .route("/admin/teams", get(invites::teams))
                .route(
                    "/user/settings/email",
                    delete(recovery::cancel).put(recovery::update),
                )
                .route("/user/settings/email/resend", post(recovery::resend))
                .route(
                    "/user/settings/general",
                    get(profile::general)
                        .put(preferences::settings)
                        .patch(preferences::settings)
                        .layer(DefaultBodyLimit::max(1024 * 1024)),
                )
                .route(
                    "/user/settings/avatar/provider",
                    get(profile::avatar_provider)
                        .put(preferences::avatar)
                        .patch(preferences::avatar),
                );
        }

        if self.config.deletion_enabled {
            router = router
                .route("/user/deletion/request", post(deletion::request))
                .route("/user/deletion/confirm", post(deletion::confirm));
        }
        // Keep v2 cancellation reachable even when new requests are disabled.
        if self.config.deletion_enabled || !legacy {
            router = router.route("/user/deletion/cancel", post(deletion::cancel));
        }
        if self.config.totp_enabled {
            router = router
                .route("/user/settings/totp", get(mfa::status))
                .route("/user/settings/totp/enroll", post(mfa::enroll))
                .route("/user/settings/totp/enable", post(mfa::enable))
                .route("/user/settings/totp/disable", post(mfa::disable))
                .route("/user/settings/totp/qrcode", get(mfa::qrcode));
        }

        let guard = |kind| middleware::from_fn_with_state((state.clone(), kind), throttle::guard);
        // A login screen reads the remembered accounts on every visit.
        // On devices behind the same NAT that must not consume password or
        // revocation slots. The directory has the same independent IP limit.
        if !legacy {
            router = router.route(
                "/user/account-sessions",
                get(accounts::list).layer(guard(throttle::Kind::AccountList)),
            );
        }
        let exchange = Router::new()
            .route("/oauth/token", post(oauth::exchange))
            .route_layer(guard(throttle::Kind::Refresh))
            .layer(DefaultBodyLimit::max(64 * 1024));
        let refresh = Router::new()
            .route("/user/token/refresh", post(sessions::refresh))
            .route_layer(guard(throttle::Kind::Refresh));
        if self.config.local_enabled
            || self.ldap_enabled()
            || self.config.link_sharing_enabled
            || self.config.openid.is_some()
            || !legacy
        {
            router = router.merge(public.route_layer(guard(throttle::Kind::Credentials)));
        }
        router
            .route(
                "/oauth/authorize",
                post(oauth::authorize).layer(guard(throttle::Kind::Refresh)),
            )
            .merge(refresh)
            .layer(DefaultBodyLimit::max(16 * 1024))
            .layer(middleware::from_fn(reject_forms))
            // OAuth token exchange alone accepts cross-client encoded forms.
            .merge(exchange)
            .layer(middleware::map_response_with_state(
                state.clone(),
                error::render,
            ))
            .with_state(state)
    }
}

#[derive(Clone)]
struct Api {
    identity: Identity,
    legacy: bool,
}

impl std::ops::Deref for Api {
    type Target = Identity;
    fn deref(&self) -> &Self::Target {
        &self.identity
    }
}

impl Api {
    fn response(&self, schema: &str, body: impl Serialize) -> Response {
        #[derive(Serialize)]
        struct Envelope<T> {
            #[serde(rename = "$schema")]
            schema: String,
            #[serde(flatten)]
            body: T,
        }
        if self.legacy {
            Json(body).into_response()
        } else {
            Json(Envelope {
                schema: self.schema(schema),
                body,
            })
            .into_response()
        }
    }
}

fn no_store(response: &mut Response) {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
}

async fn reject_forms(
    request: axum::extract::Request,
    next: middleware::Next,
) -> Result<Response, AuthError> {
    if request
        .headers()
        .get_all(header::CONTENT_TYPE)
        .iter()
        .any(|v| {
            v.to_str()
                .ok()
                .and_then(|h| h.split(';').next())
                .is_some_and(|media| {
                    media
                        .trim()
                        .eq_ignore_ascii_case("application/x-www-form-urlencoded")
                })
        })
    {
        return Err(AuthError::new(
            axum::http::StatusCode::UNSUPPORTED_MEDIA_TYPE,
            0,
            "application/x-www-form-urlencoded bodies are not accepted",
        ));
    }
    Ok(next.run(request).await)
}
