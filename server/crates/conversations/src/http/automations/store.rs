use super::*;
use tokio::runtime::Handle;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mode {
    Read,
    Write,
    Claim,
}

/// Serialize with .81's file lock, independent of chat and model settings.
/// Account lifetime is checked before creating directories and rechecked
/// at the atomic rename. Background work has no browser session to borrow.
pub(super) async fn access<T: Send + 'static>(
    api: &Api,
    user: Owner,
    principal: Option<Principal>,
    mode: Mode,
    action: impl FnOnce(&mut Book) -> Result<T> + Send + 'static,
) -> Result<T> {
    if principal
        .as_ref()
        .is_some_and(|p| p.is_automation() || p.user_id.get() != user.0)
    {
        return Err(Fault::Forbidden);
    }
    let identity = api.identity.clone();
    let access = principal.map(|p| api.access(p));
    let dir = &api.directory;
    let write = mode != Mode::Read;
    let permits = if write {
        &dir.0.writers
    } else {
        &dir.0.readers
    };
    let slot = permits
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| Fault::Busy)?;
    dir.dispatch(slot, move |inner, cancel| {
        let account = inner.account(user);
        let _lifetime = account.lifecycle.read();
        let guard = || {
            cancel.check()?;
            if let Some(access) = &access
                && mode != Mode::Claim
            {
                return access.guard();
            }
            // A user awaiting deletion may still pause or remove a schedule.
            // A new manual claim needs BOTH an eligible background account
            // and the live initiating SID, under the same publication lock.
            Handle::current()
                .block_on(async {
                    let mut tx = identity.automation_account(user.0).await?;
                    if let Some(access) = &access {
                        access.principal.revalidate(&mut tx).await?;
                    }
                    Ok::<_, astering_identity::AuthError>(tx)
                })
                .map_err(|_| Error::Forbidden)
        };
        let initial = guard()?;
        let files = match Files::at(&inner.base, &inner.key, user, write) {
            Err(Error::Missing) if !write => return Ok(action(&mut Book::empty())),
            value => value?,
        };
        drop(initial);
        let _lock = files.lock_book()?;
        let mut book = match files.load_book() {
            Ok(bytes) => serde_json::from_slice::<Book>(&bytes)?,
            Err(Error::Missing) => Book::empty(),
            Err(e) => return Err(e),
        };
        if let Err(fault) = book.check() {
            return Ok(Err(fault));
        }
        let result = action(&mut book);
        if write && result.is_ok() {
            files.save_book(serde_json::to_vec(&book)?, guard)?;
        }
        Ok(result)
    })
    .await?
}
