//! Successful OTP consumption and session issuance use the same transaction.
//! All callers lock the user first. One bounded record per enrolled user,
//! shared by new processes, contains counters only (no secrets or codes).
use crate::{Api, AuthError, IdentityConfig};
use sqlx::{PgConnection, PgPool};
use totp_rs::Totp;

impl IdentityConfig {
    /// Detect the optional migration once, during startup. Missing or
    /// malformed storage must never turn a running shared service local.
    pub async fn prepare_totp_replay(
        &mut self,
        pool: &PgPool,
        required: bool,
    ) -> Result<bool, AuthError> {
        let exists: bool =
            sqlx::query_scalar("SELECT to_regclass('aster_totp_replay') IS NOT NULL")
                .fetch_one(pool)
                .await?;
        if !exists {
            return if required || self.shared_totp {
                Err(AuthError::CONFIG)
            } else {
                Ok(false)
            };
        }
        let ready: bool = sqlx::query_scalar(
            "SELECT c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity
                AND has_table_privilege(c.oid,'SELECT')
                AND has_table_privilege(c.oid,'INSERT')
                AND has_table_privilege(c.oid,'UPDATE')
                AND (SELECT count(*)=4 FROM pg_attribute a
                      JOIN (VALUES ('user_id','bigint'::regtype),('last_step','bigint'::regtype),
                           ('used_steps','bigint[]'::regtype),('failures','integer'::regtype)) v(n,t)
                      ON a.attname=v.n AND a.atttypid=v.t
                      WHERE a.attrelid=c.oid AND a.attnotnull AND NOT a.attisdropped)
                AND EXISTS (SELECT FROM pg_constraint k JOIN pg_attribute a
                      ON a.attrelid=k.conrelid AND a.attname='user_id'
                      WHERE k.conrelid=c.oid AND k.contype='p' AND k.conkey=ARRAY[a.attnum])
            FROM pg_class c WHERE c.oid=to_regclass('aster_totp_replay')",
        )
        .fetch_one(pool)
        .await?;
        if !ready {
            return Err(AuthError::CONFIG);
        }
        self.shared_totp = true;
        Ok(true)
    }
}

impl Api {
    /// The caller commits both successful sign-ins and recorded failures.
    /// No earlier profile or permission change can precede this check.
    pub(super) async fn consume_factor(
        &self,
        db: &mut PgConnection,
        uid: i64,
        verifier: &Totp,
        code: &str,
        active: bool,
    ) -> Result<u8, AuthError> {
        // A bad draft code consumes the short reauthentication allowance
        // without mutating the login failure ledger. Still consume valid steps.
        let checked = |step: Option<u64>| {
            if !active && step.is_none() {
                Err(AuthError::TOTP)
            } else {
                Ok(step)
            }
        };
        if !self.config.shared_totp {
            return self
                .totp
                .consume(uid, checked(verifier.check_current(code))?);
        }
        // Keep the quarantine and downgrade guard in sync with totp-rs.
        if verifier.step() != 30 || verifier.skew() != 1 {
            return Err(AuthError::CONFIG);
        }
        let (now,last,mut used,failures): (i64,i64,Vec<i64>,i32) = sqlx::query_as(
            "SELECT floor(extract(epoch FROM clock_timestamp())/30)::bigint,
                    coalesce(r.last_step,0),coalesce(r.used_steps,'{}'::bigint[]),coalesce(r.failures,0)
             FROM users u LEFT JOIN aster_totp_replay r ON r.user_id=u.id WHERE u.id=$1",
        ).bind(uid).fetch_one(&mut *db).await?;
        if now < last || now < 1 || !(0..=10).contains(&failures) || used.len() > 3 {
            return Err(AuthError::INTERNAL);
        }
        used.retain(|step| *step >= now - 1);
        let attempts = if let Some(step) = checked(verifier.check(code, (now as u64) * 30))? {
            let step = step as i64;
            if used.contains(&step) {
                return Err(AuthError::TOTP_USED);
            }
            used.push(step);
            0
        } else {
            (failures + 1).min(10)
        };
        sqlx::query("INSERT INTO aster_totp_replay(user_id,last_step,used_steps,failures)
             VALUES ($1,$2,$3,$4) ON CONFLICT(user_id) DO UPDATE SET
             last_step=excluded.last_step,used_steps=excluded.used_steps,failures=excluded.failures")
               .bind(uid).bind(now).bind(used).bind(attempts).execute(db).await?;
        Ok(attempts as u8)
    }

    /// Password recovery must not reopen an already accepted TOTP step.
    pub(super) async fn clear_factor_failures(
        &self,
        db: &mut PgConnection,
        uid: i64,
    ) -> Result<(), AuthError> {
        if self.config.shared_totp {
            sqlx::query("UPDATE aster_totp_replay SET failures=0 WHERE user_id=$1 AND failures<>0")
                .bind(uid)
                .execute(db)
                .await?;
        } else {
            self.totp.clear_failures(uid)?;
        }
        Ok(())
    }
}
