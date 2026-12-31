#![forbid(unsafe_code)]
mod access;
mod admin;
mod archive;
mod assistant;
mod bark;
mod board;
mod cli;
mod client_notifications;
mod collaboration;
mod compass;
mod config;
mod connectors;
pub use connectors::ProviderConnector;
use connectors::Providers;
mod creation;
mod cross_origin;
mod dav;
mod drive;
mod error;
mod features;
mod filters;
mod health;
mod imports;
mod inbound;
mod ldap;
mod legacy;
mod listener;
mod live;
mod markup;
pub use listener::Listener;
mod mutations;
mod notes;
mod notifications;
use astering_partial::object;
mod openid;
mod operators;
mod partial;
mod profile_updates;
mod projects;
mod query;
mod realtime;
mod repair;
mod resources;
mod retirement;
mod schema;
mod shares;
mod showcase;
mod specification;
mod system;
mod tasks;
mod telemetry;
#[cfg(test)]
mod test_http;
pub use telemetry::Logs;
mod time_entries;
mod tokens;
mod traffic;
mod versions;
mod webhooks;
mod wellness;
pub use config::Config;

use crate::error::{Problem, Result};
use astering_conversations::Directory;
use astering_identity::{Identity, Principal};
use axum::{
    Json, Router,
    extract::{FromRequestParts, State},
    http::{HeaderValue, header, request::Parts},
    routing::get,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{sync::Arc, time::Duration};
use tower_http::{compression::CompressionLayer, set_header::SetResponseHeaderLayer};

#[derive(Clone)]
pub struct Application(Arc<Shared>);

struct Shared {
    stopping: tokio_util::sync::CancellationToken,
    // Login handlers may still enqueue an image while HTTP is draining.
    finish_profiles: tokio_util::sync::CancellationToken,
    // Work which outlives the originating HTTP response, including upgrades.
    // Axum's graceful shutdown alone cannot wait for an upgraded socket.
    in_flight: tokio_util::task::TaskTracker,
    readiness: health::Probe,
    features: &'static features::Features,
    capture_hooks: bool,
    migrations: imports::Registry,
    private_planka: Option<astering_agent_runtime::trusted_planka::Site>,
    realtime: realtime::Hub,
    note_rooms: notes::collab::Rooms,
    meal_runs: wellness::Runs,
    pool: PgPool,
    auth: Identity,
    traffic: traffic::Policy,
    metrics: Option<telemetry::Metrics>,
    reports: telemetry::reports::Reports,
    origins: cross_origin::Origins,
    conversations: Directory,
    usage: collaboration::Usage,
    showcase: showcase::Store,
    system: system::System,
    drive: drive::Store,
    page_max: u32,
    public_url: String,
    timezone: String,
    local_enabled: bool,
    registration_enabled: bool,
    totp_enabled: bool,
    web_root: Option<std::path::PathBuf>,
    brand: Option<resources::branding::Page>,
}

struct Actor(Principal);
impl FromRequestParts<Application> for Actor {
    type Rejection = Problem;
    async fn from_request_parts(parts: &mut Parts, app: &Application) -> Result<Self> {
        let actor = Self(app.0.auth.authenticate(&parts.headers).await?);
        markup::human(parts, actor.id());
        Ok(actor)
    }
}
impl Actor {
    fn id(&self) -> i64 {
        self.0.user_id.get()
    }
}

impl Application {
    // HTTP and operator commands share transactional policy, not lifecycle.
    async fn prepare(
        mut cfg: Config,
    ) -> std::result::Result<(Config, PgPool, Option<config::database::Returns>), &'static str>
    {
        let capture_hooks = webhooks::capture()?;
        let mail = notifications::mail::Options::load()?;
        let (options, returns) = config::database::Limits::load()?.options(cfg.connections);
        let explicit_namespace = config::database::explicit_namespace(&cfg.database);
        let pool=options
            .acquire_timeout(Duration::from_secs(5))
            .after_connect(move |db,_|Box::pin(async move {
                // An explicit startup namespace selects an existing data set.
                // Otherwise ignore role defaults and use the installed schema.
                sqlx::query("SELECT pg_catalog.set_config('search_path',CASE WHEN $4::boolean
                         THEN pg_catalog.current_setting('search_path') ELSE 'public,pg_temp' END,false),
                    pg_catalog.set_config('TimeZone','UTC',false),
                    pg_catalog.set_config('statement_timeout','15s',false),
                    pg_catalog.set_config('lock_timeout','4s',false),
                    pg_catalog.set_config('astering.capture_hooks',$1,false),
                    pg_catalog.set_config('astering.capture_mail',$2,false),
                    pg_catalog.set_config('astering.mail_reminders',$3,false)")
                    .bind(if capture_hooks{"on"}else{"off"})
                    .bind(if mail.capture{"on"}else{"off"})
                    .bind(if mail.reminders{"on"}else{"off"})
                    .bind(explicit_namespace).execute(db).await?;
                Ok(())
            })).connect_with(cfg.database.clone()).await.map_err(|_|"Cannot connect to PostgreSQL")?;
        Self::configure_factors(&mut cfg, &pool).await?;
        config::journal(&mut cfg.auth)?;
        Ok((cfg, pool, returns))
    }
    async fn configure_factors(
        cfg: &mut Config,
        pool: &PgPool,
    ) -> std::result::Result<bool, &'static str> {
        let require_shared = match config::setting("AUTH_TOTP_REQUIRE_SHARED", "false").as_str() {
            "true" | "1" => true,
            "false" | "0" => false,
            _ => return Err("Expected ASTERING_AUTH_TOTP_REQUIRE_SHARED=true or false"),
        };
        let shared = cfg
            .auth
            .prepare_totp_replay(pool, require_shared)
            .await
            .map_err(
                |_| "Shared TOTP guard unavailable. Check migration 0007 and database permissions",
            )?;
        if !shared {
            tracing::event!(name:"TOTP replay checks are limited to this process. Apply migration 0007 before using multiple processes and set ASTERING_AUTH_TOTP_REQUIRE_SHARED=true",tracing::Level::WARN,{});
        }
        Ok(shared)
    }
    pub async fn connect(cfg: Config) -> std::result::Result<Self, &'static str> {
        Self::connect_inner(cfg, Providers::default()).await
    }

    /// The caller is trusted with the application's secrets. The connector
    /// applies solely to Unsplash and the three built-in cloud importers.
    /// The Astering CLI always calls `connect` with its standard HTTPS policy.
    pub async fn connect_with_providers(
        cfg: Config,
        connector: Arc<dyn ProviderConnector>,
    ) -> std::result::Result<Self, &'static str> {
        Self::connect_inner(cfg, Providers(Some(connector))).await
    }

    async fn connect_inner(
        cfg: Config,
        providers: Providers,
    ) -> std::result::Result<Self, &'static str> {
        let (cfg, pool, returns) = Self::prepare(cfg).await?;
        let app = Self::components(cfg, pool, true, providers)?;
        if let Some(returns) = returns {
            returns.start(&app);
        }
        app.0
            .auth
            .probe_limits()
            .await
            .map_err(|_| "Redis rate-limit store unavailable")?;
        app.0
            .auth
            .prepare_openid()
            .await
            .map_err(|_| "Required OpenID provider unavailable")?;
        app.0
            .auth
            .prepare_ldap()
            .await
            .map_err(|_| "Configured LDAP directory unavailable")?;
        app.0.realtime.start(&app.0.pool).await?;
        match config::setting("JOBS_AUTH_MAINTENANCE", "hourly").as_str() {
            "hourly" => app.0.auth.start_maintenance(false),
            "1" | "true" => app.0.auth.start_maintenance(true),
            "0" | "false" => {}
            _ => return Err("Expected ASTERING_JOBS_AUTH_MAINTENANCE=0, 1 or hourly"),
        }
        Ok(app)
    }
    #[cfg(test)]
    fn assemble(cfg: Config, pool: PgPool) -> std::result::Result<Self, &'static str> {
        Self::components(cfg, pool, true, Providers::default())
    }
    fn components(
        mut cfg: Config,
        pool: PgPool,
        serve: bool,
        providers: Providers,
    ) -> std::result::Result<Self, &'static str> {
        let system = system::System::new(&mut cfg)?;
        let drive = drive::Store::new(
            cfg.files.clone(),
            &cfg.public_url,
            &cfg.secret,
            providers.clone(),
        )?;
        let usage = collaboration::Usage::new(cfg.files.clone());
        let showcase = showcase::Store::new(cfg.files.clone());
        let mut conversations = Directory::new(cfg.files, &cfg.secret, cfg.page_max as usize)
            .map_err(|_| "Cannot initialize conversation directory")?;
        drive.bind_conversations(&mut conversations)?;
        conversations.private_models(config::private_models()?)?;
        if let Some(route) = config::private_mcp()? {
            conversations.private_endpoint(route)?;
        }
        let local_enabled = cfg.auth.local_enabled;
        let registration_enabled = cfg.auth.registration_enabled;
        let totp_enabled = cfg.auth.totp_enabled;
        let timezone = cfg.auth.timezone.clone();
        let directory = ldap::configure(&mut cfg.auth)?;
        let settings = traffic::Settings::load(&mut cfg.auth)?;
        let auth = settings.apply(Identity::new(pool.clone(), cfg.auth), &cfg.secret);
        let app = Self(Arc::new(Shared {
            stopping: Default::default(),
            finish_profiles: Default::default(),
            in_flight: Default::default(),
            meal_runs: Default::default(),
            readiness: health::Probe::default(),
            features: features::load()?,
            pool,
            auth,
            traffic: settings.policy,
            metrics: telemetry::Metrics::load(&cfg.secret)?,
            reports: telemetry::reports::Reports::load(serve)?,
            origins: cross_origin::Origins::load(&cfg.public_url)?,
            conversations,
            usage,
            showcase,
            system,
            drive,
            capture_hooks: webhooks::capture()?,
            page_max: cfg.page_max,
            migrations: imports::Registry::load(&cfg.public_url, providers)?,
            private_planka: config::private_planka()?,
            realtime: realtime::Hub::default(),
            note_rooms: notes::collab::Rooms::default(),
            public_url: cfg.public_url,
            timezone,
            local_enabled,
            registration_enabled,
            totp_enabled,
            brand: if serve {
                resources::branding::Page::load(cfg.web_root.as_deref())?
            } else {
                None
            },
            web_root: cfg.web_root,
        }));
        if serve && let Some(pending) = cfg.openid_images {
            app.0.in_flight.spawn(pending.listen(app.profile_updates()));
        }
        if serve && let Some(pending) = directory {
            app.0.in_flight.spawn(pending.listen(app.profile_updates()));
        }
        Ok(app)
    }
    pub fn routes(&self) -> Router {
        self.routes_with_assistant(
            self.0
                .conversations
                .router_with_tools(self.0.auth.clone(), Arc::new(self.clone())),
        )
    }

    fn routes_with_assistant(&self, assistant: Router) -> Router {
        let v2 = Router::new()
            .route("/health", get(health::check))
            .route("/info", get(info))
            .merge(telemetry::reports::routes(self))
            .merge(admin::routes())
            .merge(imports::routes(
                self.0.drive.upload_bytes(),
                &self.0.migrations,
            ))
            .merge(projects::routes())
            .merge(filters::routes())
            .merge(versions::routes())
            .merge(collaboration::routes())
            .merge(system::routes())
            .merge(shares::routes(&self.0.auth))
            .merge(client_notifications::routes())
            .merge(tokens::routes())
            .merge(time_entries::routes())
            .merge(showcase::routes())
            .merge(compass::routes())
            .merge(self.0.drive.routes())
            .merge(notes::routes())
            .merge(wellness::routes())
            .merge(notifications::routes())
            .merge(bark::routes())
            .merge(webhooks::routes())
            .merge(live::routes())
            .merge(realtime::routes())
            .merge(board::routes())
            .merge(tasks::routes())
            .with_state(self.clone())
            .merge(self.0.auth.router())
            .merge(assistant);
        #[cfg(test)]
        let v2 = test_http::observe(v2);
        let compatibility = legacy::routes(v2.clone(), self.0.page_max);
        let v2 = v2.route_layer(axum::middleware::from_fn(markup::wire));
        let password_url = format!("{}user/settings/password-update", self.0.public_url);
        let api = Router::new()
            .merge(specification::routes(self))
            .route("/health", get(health::check).with_state(self.clone()))
            .route("/ready", get(health::ready).with_state(self.clone()))
            .route(
                "/feeds/notifications.atom",
                get(notifications::feed).with_state(self.clone()),
            )
            .route(
                "/.well-known/change-password",
                get(move || async move {
                    (
                        axum::http::StatusCode::FOUND,
                        [(header::LOCATION, password_url)],
                    )
                }),
            )
            .nest("/api/v2", v2)
            .nest(
                "/api/v1",
                self.0.auth.v1_router().merge(compatibility).merge(
                    Router::new()
                        .route("/info", get(legacy_info))
                        .merge(realtime::routes())
                        .merge(telemetry::routes(self))
                        .with_state(self.clone()),
                ),
            )
            .layer(SetResponseHeaderLayer::if_not_present(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            ));
        // Mount absolute API paths once. HTML fallback is confined to the separate UI router.
        let mut root = api.clone().merge(inbound::routes(self.clone(), api));
        if self.0.auth.calendar_enabled() {
            root = root.merge(dav::routes().with_state(self.clone()));
        }
        if let Some(dir) = self.0.web_root.as_ref() {
            root = resources::attach(root, dir, self.0.brand.clone());
        }
        root.layer(axum::middleware::from_fn_with_state(
            self.clone(),
            traffic::handle,
        ))
        .layer(axum::middleware::from_fn_with_state(
            self.clone(),
            cross_origin::handle,
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(CompressionLayer::new())
        .layer(axum::middleware::from_fn_with_state(
            self.clone(),
            telemetry::handle,
        ))
    }
    pub async fn start_automation_jobs(
        &self,
    ) -> std::result::Result<Option<tokio::task::JoinHandle<()>>, &'static str> {
        match std::env::var("ASTERING_JOBS_AUTOMATIONS") {
            Err(std::env::VarError::NotPresent) => Ok(None),
            Ok(v) if v == "0" || v.eq_ignore_ascii_case("false") => Ok(None),
            Ok(v) if v == "1" || v.eq_ignore_ascii_case("true") => self
                .0
                .conversations
                .start_automations(
                    self.0.auth.clone(),
                    Arc::new(self.clone()),
                    self.0.stopping.clone(),
                )
                .await
                .map(Some),
            _ => Err("Expected ASTERING_JOBS_AUTOMATIONS=0 or 1"),
        }
    }
    /// Ask pollers to stop claiming new work, without cancelling a delivery
    /// or closing its database connection before it records the outcome.
    pub fn begin_shutdown(&self) {
        self.0.stopping.cancel();
    }

    pub async fn close(&self) {
        self.begin_shutdown();
        self.0.finish_profiles.cancel();
        self.0.in_flight.close();
        tokio::join!(self.0.in_flight.wait(), self.0.conversations.drain());
        self.0.system.delivery.drain().await;
        self.0.pool.close().await;
        self.0.auth.drain_audit().await;
        self.0.reports.drain().await;
    }
    fn envelope(&self, name: &str, mut data: Value) -> Json<Value> {
        data["$schema"] = self.0.auth.schema(name).into();
        Json(data)
    }
}
async fn legacy_info(state: State<Application>) -> Json<Value> {
    let Json(mut body) = info(state).await;
    if let Some(record) = body.as_object_mut() {
        record.remove("$schema");
    }
    Json(body)
}
async fn info(State(app): State<Application>) -> Json<Value> {
    let features = app.0.features;
    app.envelope("VikunjaInfos",json!({
        "email_reminders_enabled":features.reminders,
        "demo_mode_enabled":features.demo,
        "task_comments_enabled":features.comments,
        "allow_icon_changes":features.icons,
        "legal":{"imprint_url":features.imprint,"privacy_policy_url":features.privacy},
        "version":env!("CARGO_PKG_VERSION"),"frontend_url":app.0.public_url,"max_items_per_page":app.0.page_max,
        "totp_enabled":app.0.totp_enabled,
        "caldav_enabled":app.0.auth.calendar_enabled(),
        "user_deletion_enabled":app.0.auth.deletion_enabled(),
        "link_sharing_enabled":app.0.auth.links_enabled(),
        "public_teams_enabled":collaboration::public_teams(),
        "webhooks_enabled":webhooks::enabled(),
        "max_file_size":app.0.drive.max_file_size(),
        "task_attachments_enabled":app.0.drive.attachments,
        "enabled_background_providers":app.0.drive.background_providers(),
        "auth":{"ldap":{"enabled":app.0.auth.ldap_enabled()},"openid_connect":app.0.auth.openid_info(),"local":{"enabled":app.0.local_enabled,"registration_enabled":app.0.local_enabled && app.0.registration_enabled}},
        "concurrent_writes":true,"routine_check_in_guards":true,"routine_progress_guards":true,
        "task_creation_receipts":true,"automation_creation_receipts":true,
        "creation_receipt_paths":true,
        "conversation_history_window":true,
        "available_migrators":app.0.migrations.available(),"enabled_pro_features":[],"astering_modules":app.0.auth.modules(),"motd":features.motd
    }))
}

#[cfg(test)]
mod boot;
