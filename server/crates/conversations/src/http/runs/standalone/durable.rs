//! Defend against a lost response followed by restarting the API process.
//! The durable owner lease belongs to the standalone command only. Neither
//! an account lock nor a database transaction is held over an upstream call.
use super::super::replays::schedule_cleanup as sweep;
use super::*;
use crate::storage::commands::{self, Admission};

pub(super) async fn replay(
    api: &Api,
    actor: &Principal,
    owner: Owner,
    id: String,
    fingerprint: String,
) -> Result<Vec<u8>> {
    let access = api.access(actor.clone());
    let dir = &api.directory;
    dir.job(&dir.0.readers, move |inner, cancel| {
        let account = inner.account(owner);
        let _shared = account.lifecycle.try_read().ok_or(Error::Busy)?;
        let _permission = access.guard()?;
        cancel.check()?;
        let files =
            commands::open(&inner.base, &inner.key, owner, false).map_err(|_| Error::Unknown)?;
        match commands::replay(&files, &id, &fingerprint, chrono::Utc::now().timestamp()) {
            Ok(Some((reply, _))) => Ok(reply),
            Err(Error::Changed) => Err(Error::Changed),
            _ => Err(Error::Unknown),
        }
    })
    .await
}

pub(super) async fn admit(
    api: &Api,
    actor: &Principal,
    owner: Owner,
    id: String,
    fingerprint: String,
    known: Option<Bytes>,
) -> Result<Admission> {
    let access = api.access(actor.clone());
    let dir = &api.directory;
    let result = dir
        .job(&dir.0.writers, move |inner, cancel| {
            let account = inner.account(owner);
            let _shared = account.lifecycle.try_read().ok_or(Error::Busy)?;
            let _permission = access.guard()?;
            cancel.check()?;
            let files = commands::open(&inner.base, &inner.key, owner, true)?;
            commands::reserve(
                files,
                &id,
                fingerprint,
                chrono::Utc::now().timestamp(),
                known.as_deref(),
            )
        })
        .await?;
    match &result {
        Admission::Launch(_) => sweep(dir, owner, commands::HOLD),
        Admission::Stored => sweep(dir, owner, TTL),
        Admission::Replay(..) => {}
    }
    Ok(result)
}

pub(super) async fn finish(
    api: &Api,
    actor: Principal,
    owner: Owner,
    ticket: commands::Ticket,
    reply: Bytes,
) -> Result<()> {
    let dir = &api.directory;
    let access = api.access(actor);
    // Admission has already been published. Don't drop a known response
    // just because all blocking slots happen to be busy this instant.
    let slot = dir
        .0
        .writers
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| Error::Unknown)?;
    dir.dispatch(slot, move |inner, cancel| {
        let account = inner.account(owner);
        let _shared = account.lifecycle.read();
        let _permission = access.guard()?;
        cancel.check()?;
        ticket.finish(&inner.key, chrono::Utc::now().timestamp(), &reply)
    })
    .await?;
    sweep(dir, owner, TTL);
    Ok(())
}
