//! Uses .81's Bark namespace and authenticated account ID. The only caller
//! allowed to omit a browser principal is the local background dispatcher.
use super::*;
use crate::Directory;
use astering_identity::{Identity, Principal};
use sqlx::PgConnection;
use tokio::runtime::Handle;
pub(super) const LIMIT: usize = 256 * 1024;
pub(super) const FOLDER: &str = ".tcymc-bark";

impl Directory {
    pub async fn push_owners(&self) -> Result<Vec<i64>> {
        let slot = self
            .0
            .readers
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| Error::Busy)?;
        self.dispatch(slot, |inner, cancel| {
            let base = fs::open(&inner.base, DIR_FLAGS, Mode::empty())?;
            let dir = match fs::openat(&base, FOLDER, DIR_FLAGS, Mode::empty()) {
                Err(Errno::NOENT) => return Ok(vec![]),
                v => v?,
            };
            let mut ids = vec![];
            for entry in Dir::read_from(&dir)? {
                cancel.check()?;
                let entry = entry?;
                let Ok(name) = entry.file_name().to_str() else {
                    continue;
                };
                if let Some(id) = name
                    .strip_suffix(".enc")
                    .and_then(|n| n.parse::<i64>().ok())
                    && id > 0
                    && format!("{id}.enc") == name
                {
                    ids.push(id)
                }
            }
            ids.sort_unstable();
            Ok(ids)
        })
        .await
    }

    /// The callback may reserve a delivery or finalize it, but must never
    /// perform external I/O. It receives a database transaction used only for reads
    /// whose user and advisory locks survive the atomic file replacement.
    pub async fn push_record<T: Send + 'static>(
        &self,
        identity: Identity,
        uid: i64,
        user: Option<Principal>,
        write: bool,
        action: impl FnOnce(&mut PgConnection, Option<Vec<u8>>) -> Result<(T, Option<Vec<u8>>)>
        + Send
        + 'static,
    ) -> Result<T> {
        let owner = Owner::new(uid)?;
        if user
            .as_ref()
            .is_some_and(|p| p.user_id.get() != uid || p.is_automation())
        {
            return Err(Error::Forbidden);
        }
        let pool = if write {
            &self.0.writers
        } else {
            &self.0.readers
        };
        let slot = pool
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| Error::Busy)?;
        self.dispatch(slot,move |inner,cancel|{
            let account=inner.account(owner);
            let _life=account.lifecycle.read();
            let handle=Handle::current();
            let mut tx=handle.block_on(async{
                let mut tx=if let Some(ref p)=user{
                    identity.begin_authorized(p).await
                }else{identity.automation_account(uid).await}.map_err(|_|Error::Forbidden)?;
                if write{
                    sqlx::query("SELECT pg_advisory_xact_lock(0,hashtext('astering:bark:'||$1::bigint::text))")
                        .bind(uid).execute(&mut *tx).await.map_err(|_|Error::Busy)?;
                }
                Ok::<_,Error>(tx)
            })?;
            cancel.check()?;
            let files=match Files::under(&inner.base,&inner.push_key,owner,write,&[FOLDER]){
                Err(Error::Missing) if !write=>return Ok(action(&mut tx,None)?.0),
                other=>other?
            };
            let name=format!("{uid}.enc");
            let aad=uid.to_string();
            let value=match files.load(&name,&aad,LIMIT){
                Ok((_,value))=>Some(value),
                Err(Error::Missing)=>None,
                Err(e)=>return Err(e)
            };
            let (out,bytes)=action(&mut tx,value)?;
            if let Some(bytes)=bytes{
                if !write{return Err(Error::Forbidden)}
                files.save(&name,&aad,bytes,LIMIT-OVERHEAD,||cancel.check())?;
            }
            Ok(out)
        }).await
    }
}
