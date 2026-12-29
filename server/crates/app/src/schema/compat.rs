//! Compile the six frozen .81 additions for the earlier PostgreSQL dialects.
//! Hash the actual deployed SQL in both directions. The original, modern
//! digests do not change, and a later pg_upgrade keeps the right rollback.
use super::{Change, Check, DRIFT, READ};
use sqlx::PgConnection;
use std::borrow::Cow;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Dialect {
    Standard,
    Pg11,
    Pg95,
}

impl Dialect {
    pub(super) async fn detect(db: &mut PgConnection) -> Check<Self> {
        let version: i32 =
            sqlx::query_scalar("SELECT current_setting('server_version_num')::integer")
                .fetch_one(db)
                .await
                .map_err(|_| READ)?;
        match version {
            ..=90499 => Err("PostgreSQL 9.5 or later is required"),
            90500..=109999 => Ok(Self::Pg95),
            110000..=119999 => Ok(Self::Pg11),
            _ => Ok(Self::Standard),
        }
    }

    pub(super) fn up(self, c: &Change) -> Cow<'_, str> {
        if self == Self::Standard {
            return Cow::Borrowed(c.up);
        }
        if c.key == "0001_reminders" {
            let mut up=c.up.replace("trigger_minute timestamp GENERATED ALWAYS AS (date_trunc('minute',trigger_at)) STORED","trigger_minute timestamp NOT NULL");
            up.push_str(MINUTE);
            return Cow::Owned(up);
        }
        if self == Self::Pg11
            || !matches!(
                c.key,
                "0003_webhooks"
                    | "0004_realtime"
                    | "0005_notification_mail"
                    | "0006_account_warnings"
                    | "0011_project_access"
            )
        {
            return Cow::Borrowed(c.up);
        }
        let mut sql =
            c.up.replace(
                "bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY",
                "bigserial PRIMARY KEY",
            )
            .replace("EXECUTE FUNCTION ", "EXECUTE PROCEDURE ")
            .replace(
                "current_setting('astering.",
                "public.astering_legacy_setting('astering.",
            );
        match c.key {
            "0003_webhooks" => sql.insert_str(0, OPTIONAL_SETTING),
            "0005_notification_mail" => sql.insert_str(0, MAIL_DIGEST),
            _ => {}
        }
        Cow::Owned(sql)
    }

    pub(super) fn down(self, c: &Change) -> Cow<'_, str> {
        let suffix = match (self, c.key) {
            (Self::Pg95 | Self::Pg11, "0001_reminders") => {
                "DROP FUNCTION public.astering_legacy_minute();"
            }
            (Self::Pg95, "0003_webhooks") => {
                "DROP FUNCTION public.astering_legacy_setting(text,boolean);"
            }
            (Self::Pg95, "0005_notification_mail") => "DROP FUNCTION public.sha256(bytea);",
            _ => return Cow::Borrowed(c.down),
        };
        Cow::Owned(format!("{}\n{suffix}\n", c.down))
    }

    pub(super) fn digest(self, c: &Change) -> String {
        super::hash(&self.up(c), &self.down(c))
    }

    pub(super) fn installed(c: &Change, hash: &str) -> Check<Self> {
        [Self::Standard, Self::Pg11, Self::Pg95]
            .into_iter()
            .find(|d| d.digest(c) == hash)
            .ok_or(DRIFT)
    }
}

// A plain insert from .81 never supplies a generated value. Updating either
// the source or a caller-supplied minute still derives it from trigger_at.
const MINUTE: &str = r#"
CREATE FUNCTION public.astering_legacy_minute() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    NEW.trigger_minute := date_trunc('minute',NEW.trigger_at);
    RETURN NEW;
END $$;
CREATE TRIGGER astering_minute BEFORE INSERT OR UPDATE ON public.astering_reminder_receipts
    FOR EACH ROW EXECUTE PROCEDURE public.astering_legacy_minute();
"#;

// On 9.5 a custom setting may not yet exist on a connection from an older
// process. In that case the opt-in outboxes must remain disabled.
const OPTIONAL_SETTING: &str = r#"
CREATE FUNCTION public.astering_legacy_setting(text,boolean) RETURNS text
LANGUAGE plpgsql STABLE STRICT SET search_path = pg_catalog AS $$
BEGIN
    RETURN current_setting($1);
EXCEPTION WHEN undefined_object THEN
    IF $2 THEN RETURN NULL; END IF;
    RAISE;
END $$;
"#;

// Do not install an extension with application privileges. The operator
// supplies the trusted pgcrypto schema before the first migration on <11.
// Never replace an unrelated function or remove the operator's extension.
const MAIL_DIGEST: &str = r#"
CREATE FUNCTION public.sha256(bytea) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
    SELECT astering_crypto.digest($1,'sha256')
$$;
"#;

#[cfg(test)]
mod tests {
    use super::super::CHANGES;
    use super::*;
    #[test]
    fn exact_sql_is_reversible_after_database_upgrade() {
        for dialect in [Dialect::Standard, Dialect::Pg11, Dialect::Pg95] {
            for c in CHANGES {
                let found = Dialect::installed(c, &dialect.digest(c)).unwrap();
                assert_eq!(found.up(c), dialect.up(c));
                assert_eq!(found.down(c), dialect.down(c));
                assert!(Dialect::installed(c, "altered").is_err());
                if dialect == Dialect::Pg95 {
                    let up = dialect.up(c);
                    for keyword in [
                        "GENERATED ALWAYS",
                        "EXECUTE FUNCTION ",
                        "current_setting('astering.",
                    ] {
                        assert!(!up.contains(keyword), "{} {keyword}", c.key);
                    }
                }
            }
        }
    }
}
