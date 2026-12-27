//! Applied exactly once while provisioning an account. No login, token renewal
//! or admin edit reapplies instance defaults to an existing profile.
use crate::{AuthError, Identity, IdentityConfig, preferences, registration};
use chrono::NaiveDateTime;
use sqlx::PgConnection;

pub struct Defaults {
    pub avatar_provider: String,
    pub avatar_file_id: i64,
    pub email_reminders_enabled: bool,
    pub discoverable_by_name: bool,
    pub discoverable_by_email: bool,
    pub overdue_tasks_reminders_enabled: bool,
    pub overdue_tasks_reminders_time: String,
    pub default_project_id: i64,
    pub week_start: i32,
    pub language: String,
    pub timezone: String,
}

impl Default for Defaults {
    fn default() -> Self {
        Self {
            avatar_provider: "initials".into(),
            avatar_file_id: 0,
            email_reminders_enabled: false,
            discoverable_by_name: false,
            discoverable_by_email: false,
            overdue_tasks_reminders_enabled: true,
            overdue_tasks_reminders_time: "9:00".into(),
            default_project_id: 0,
            week_start: 0,
            language: String::new(),
            timezone: String::new(),
        }
    }
}

impl IdentityConfig {
    pub fn set_defaults(&mut self, defaults: Defaults) -> Result<(), &'static str> {
        if !(0..=6).contains(&defaults.week_start) {
            return Err("defaultsettings.week_start must be 0 through 6");
        }
        if !registration::LANGUAGES.contains(&defaults.language.as_str()) {
            return Err("Invalid defaultsettings.language");
        }
        if !preferences::reminder(&defaults.overdue_tasks_reminders_time) {
            return Err("Invalid defaultsettings.overdue_tasks_reminders_time");
        }
        if !preferences::avatar_provider(&defaults.avatar_provider) {
            return Err("Invalid defaultsettings.avatar_provider");
        }
        if defaults.default_project_id < 0 || defaults.avatar_file_id < 0 {
            return Err("Use nonnegative default project and avatar IDs");
        }
        self.defaults = defaults;
        Ok(())
    }
}

impl Identity {
    pub fn defaults(&self) -> &Defaults {
        &self.config.defaults
    }

    pub fn enrollment_zone(&self) -> &str {
        let zone = self.config.defaults.timezone.as_str();
        if zone.is_empty() {
            &self.config.timezone
        } else {
            zone
        }
    }
}

pub(super) struct NewAccount<'a> {
    pub username: &'a str,
    pub email: &'a str,
    pub name: &'a str,
    pub password: &'a str,
    pub issuer: &'a str,
    pub subject: &'a str,
    pub pending: bool,
    pub language: &'a str,
    pub created: NaiveDateTime,
}

impl Defaults {
    /// An instance default is not permission to publish a private file.
    /// Only retain an image already available through the signed-in avatar
    /// endpoint, locking its file and Drive row against concurrent purge.
    pub async fn visible_avatar(&self, db: &mut PgConnection) -> Result<i64, AuthError> {
        let id = self.avatar_file_id;
        if id == 0 {
            return Ok(0);
        }
        let live: Option<bool> = sqlx::query_scalar(
            "SELECT NOT COALESCE(purging,false)
              AND NOT COALESCE(trashed_at>TIMESTAMP '1971-01-01',false)
              FROM drive_files WHERE file_id=$1 FOR SHARE",
        )
        .bind(id)
        .fetch_optional(&mut *db)
        .await?;
        if live == Some(false) {
            return Ok(0);
        }
        let file: Option<i64> = sqlx::query_scalar("SELECT id FROM files WHERE id=$1 FOR SHARE")
            .bind(id)
            .fetch_optional(&mut *db)
            .await?;
        if file.is_none() {
            return Ok(0);
        }
        let visible: bool = sqlx::query_scalar(
            "SELECT exists(SELECT FROM users WHERE
             status=0 AND COALESCE(bot_owner_id,0)=0 AND avatar_file_id=$1
             AND avatar_provider IN ('upload','ldap','openid'))",
        )
        .bind(id)
        .fetch_one(db)
        .await?;
        Ok(if visible { id } else { 0 })
    }

    /// The original provisioner creates a private Inbox for everyone. Only
    /// select another project after the first invite/IdP team sync has run,
    /// and never assign the account *to* a team just to select a default.
    pub(super) async fn after_grants(
        &self,
        db: &mut PgConnection,
        uid: i64,
    ) -> Result<(), AuthError> {
        if self.default_project_id > 0
            && preferences::writable(db, uid, self.default_project_id).await?
        {
            sqlx::query("UPDATE users SET default_project_id=$1 WHERE id=$2")
                .bind(self.default_project_id)
                .bind(uid)
                .execute(db)
                .await?;
        }
        Ok(())
    }
}

impl NewAccount<'_> {
    pub(super) async fn create(
        &self,
        api: &Identity,
        db: &mut PgConnection,
    ) -> Result<i64, AuthError> {
        let d = api.defaults();
        let avatar = d.visible_avatar(db).await?;
        let language = if self.language.is_empty() {
            &d.language
        } else {
            self.language
        };
        let id: i64=sqlx::query_scalar("INSERT INTO users (username,email,name,password,issuer,subject,status,is_admin,
            pending_email,avatar_provider,avatar_file_id,email_reminders_enabled,discoverable_by_name,
            discoverable_by_email,overdue_tasks_reminders_enabled,overdue_tasks_reminders_time,
            bot_owner_id,week_start,language,timezone,export_file_id,created,updated)
            VALUES ($1,$2,$3,$4,$5,$6,$7,false,'',$8,$9,$10,$11,$12,$13,$14,
                     0,$15,$16,$17,0,$18,$18) RETURNING id")
            .bind(self.username).bind(self.email).bind(self.name).bind(self.password)
            .bind(self.issuer).bind(self.subject).bind(i32::from(self.pending))
            .bind(&d.avatar_provider).bind(avatar).bind(d.email_reminders_enabled)
            .bind(d.discoverable_by_name).bind(d.discoverable_by_email)
            .bind(d.overdue_tasks_reminders_enabled).bind(&d.overdue_tasks_reminders_time)
            .bind(d.week_start).bind(language).bind(api.enrollment_zone()).bind(self.created)
            .fetch_one(db).await.map_err(|e| {
                if self.issuer=="local" && e.as_database_error().is_some_and(|e| e.is_unique_violation()){
                    registration::NAME_EXISTS
                } else {AuthError::INTERNAL}
            })?;
        Ok(id)
    }
}
