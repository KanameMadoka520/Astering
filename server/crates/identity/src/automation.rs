//! An execution gets a revocable SID, but no access JWT or usable refresh
//! credential. Only the internal runner may create this principal after a
//! durable, owner-bound claim. Never expose a route accepting an owner ID.
use super::{AccountId, AuthError, Identity, Principal, token};
use chrono::Utc;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

impl Identity {
    pub async fn automation_account(
        &self,
        uid: i64,
    ) -> Result<Transaction<'static, Postgres>, AuthError> {
        let mut tx = self.pool.begin().await?;
        let active = sqlx::query_scalar::<_, i64>(
            "SELECT id FROM users WHERE id=$1 AND status=0 AND COALESCE(bot_owner_id,0)=0
             AND NULLIF(deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL FOR SHARE",
        )
        .bind(uid)
        .fetch_optional(&mut *tx)
        .await?;
        if active.is_none() {
            return Err(AuthError::TOKEN);
        }
        Ok(tx)
    }

    pub async fn automation_session(
        &self,
        uid: i64,
        run: Uuid,
        deadline: i64,
    ) -> Result<Principal, AuthError> {
        let remaining = deadline.saturating_sub(Utc::now().timestamp());
        if !(1..=86460).contains(&remaining) {
            return Err(AuthError::TOKEN);
        }
        let mut tx = self.automation_account(uid).await?;
        let sid = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO sessions(id,user_id,token_hash,device_info,ip_address,is_long_session,last_active,created)
             VALUES ($1,$2,$3,$4,'internal',false,$5,$5)")
            .bind(&sid).bind(uid).bind(token::digest(&token::random::<48>()?))
            .bind(format!("Astering automation/{deadline}/{run}"))
            .bind(Utc::now().naive_utc()).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(Principal {
            automation: true,
            user_id: AccountId(uid),
            sid,
            expires_at: deadline,
        })
    }

    pub async fn finish_automation(&self, session: &Principal) -> Result<(), AuthError> {
        sqlx::query(
            "DELETE FROM sessions WHERE id=$1 AND user_id=$2 AND ip_address='internal'
             AND device_info LIKE 'Astering automation/%'",
        )
        .bind(session.session_id())
        .bind(session.user_id.get())
        .execute(&self.pool)
        .await?;
        Ok(())
    }
    pub async fn sweep_automations(&self) -> Result<(), AuthError> {
        sqlx::query(
            "DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE ip_address='internal'
             AND substring(device_info FROM '^Astering automation/([0-9]{1,12})/')::bigint <= $1
             ORDER BY created LIMIT 200 FOR UPDATE SKIP LOCKED)",
        )
        .bind(Utc::now().timestamp())
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}
