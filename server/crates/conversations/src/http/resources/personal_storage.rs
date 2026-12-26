//! .81 personal storage view. Never project messages, raw state or paths.
use super::*;
use crate::Directory;
use axum::extract::Query;
use serde::Serialize;

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Params {
    page: Option<usize>,
    per_page: Option<usize>,
    q: String,
    scope: Option<String>,
    running: Option<String>,
    sort_by: Option<String>,
    order_by: Option<String>,
}

// Deserialize only metadata and visible attachment IDs. Hidden context and
// native state count toward ciphertext bytes, never the number of attachments.
#[derive(Deserialize)]
struct Stored {
    id: Uuid,
    title: String,
    updated: chrono::DateTime<chrono::FixedOffset>,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    archived: bool,
    draft_attachments: Option<Vec<Attachment>>,
    turns: Option<Vec<Part>>,
}
#[derive(Deserialize)]
struct Attachment {
    id: String,
}
#[derive(Deserialize)]
struct Part {
    attachments: Option<Vec<Attachment>>,
}

#[derive(Serialize)]
struct Item {
    kind: &'static str,
    url: String,
    id: Uuid,
    title: String,
    updated: chrono::DateTime<chrono::FixedOffset>,
    pinned: bool,
    archived: bool,
    revision: String,
    bytes: i64,
    running: bool,
    compacting: bool,
    attachment_count: usize,
    shared_attachments: bool,
}

fn read(files: &Files<'_>, id: Uuid) -> Result<Item> {
    let (stamp, bytes, revision) = files.reviewed(id)?;
    let v: Stored = serde_json::from_slice(&bytes)?;
    if v.id != id || v.title.len() > 4096 {
        return Err(Error::InvalidRecord);
    }
    let attachment_count = v
        .draft_attachments
        .into_iter()
        .flatten()
        .chain(
            v.turns
                .into_iter()
                .flatten()
                .flat_map(|t| t.attachments)
                .flatten(),
        )
        .map(|a| a.id)
        .collect::<BTreeSet<_>>()
        .len();
    Ok(Item {
        kind: "conversation",
        url: format!("/ai?chat={id}"),
        id,
        title: v.title,
        updated: v.updated,
        pinned: v.pinned,
        archived: v.archived,
        revision,
        bytes: stamp.size() as i64,
        running: false,
        compacting: false,
        attachment_count,
        shared_attachments: attachment_count > 0,
    })
}

impl Directory {
    /// This metadata is for the authenticated human only. Always revalidate
    /// the SID on delivery. Approval signs the ciphertext revision, never text.
    pub async fn storage_preview(
        &self,
        principal: &Principal,
        id: Uuid,
    ) -> Result<(String, String, i64, bool)> {
        let owner = Owner::new(principal.user_id.get())?;
        self.job(&self.0.readers, move |inner, cancel| {
            let item = read(&inner.files(owner)?, id)?;
            cancel.check()?;
            Ok((
                item.title,
                item.revision,
                item.bytes,
                inner.live.get(owner, id).is_some(),
            ))
        })
        .await
    }

    pub async fn storage_delete(
        &self,
        identity: &Identity,
        principal: &Principal,
        id: Uuid,
        revision: &str,
    ) -> Result<i64> {
        let owner = Owner::new(principal.user_id.get())?;
        let access = Access {
            identity: identity.clone(),
            principal: principal.clone(),
        };
        remove(self, access, owner, id, Some(revision.to_owned())).await
    }
}

pub(super) async fn list(
    State(api): State<Api>,
    Extension((owner, _)): Actor,
    Query(q): Query<Params>,
) -> Response {
    let (page, requested) = (q.page.unwrap_or(1), q.per_page.unwrap_or(25));
    let scope = q.scope.unwrap_or_else(|| "all".into());
    let running = q.running.unwrap_or_else(|| "all".into());
    let sort = q.sort_by.unwrap_or_else(|| "bytes".into());
    let order = q.order_by.unwrap_or_else(|| "desc".into());
    if !(1..=1_000_000).contains(&page)
        || !(1..=100).contains(&requested)
        || q.q.chars().count() > 255
        || !matches!(scope.as_str(), "all" | "active" | "archived")
        || !matches!(running.as_str(), "all" | "running" | "idle")
        || !matches!(sort.as_str(), "bytes" | "updated" | "title")
        || !matches!(order.as_str(), "asc" | "desc")
    {
        return api.invalid();
    }
    let per_page = requested.min(api.directory.0.max_page).max(1);
    let needle = q.q.trim().to_lowercase();
    let result=api.directory.job(&api.directory.0.readers,move |inner,cancel|{
        let mut rows=Vec::new();
        let mut unreadable=0usize;
        let mut remaining=256u64*1024*1024;
        let complete=match inner.files(owner){
            Err(Error::Missing)=>true,
            Err(e)=>return Err(e),
            Ok(files)=>{
                let scan=files.visit_stamps(|id,stamp|{
                    cancel.check()?;
                    let stamp=match stamp {
                        Ok(s)=>s,
                        Err(Error::Missing)=>return Ok(()),
                        Err(_)=>{unreadable+=1;return Ok(())}
                    };
                    remaining=remaining.checked_sub(stamp.size()).ok_or(Error::Limit)?;
                    let item=match read(&files,id){
                        Ok(item) if files.stamp(id).is_ok_and(|value|value==stamp)=>item,
                        Err(Error::Missing)=>return Ok(()),
                        _=>{unreadable+=1;return Ok(())}
                    };
                    if scope!="all" && item.archived!=(scope=="archived"){return Ok(())}
                    let key=if sort=="title"||!needle.is_empty(){item.title.to_lowercase()}else{String::new()};
                    if key.contains(&needle){rows.push((key,item))}
                    Ok(())
                });
                match scan { Ok(())=>true,Err(Error::Limit)=>false, Err(e)=>return Err(e) }
            }
        };
        rows.retain_mut(|(_,item)|{
            if let Some(slot)=inner.live.get(owner,item.id){
                item.running=true;
                item.compacting=slot.compacting();
            }
            running=="all"||item.running==(running=="running")
        });
        rows.sort_unstable_by(|(ka,a),(kb,b)|{
            let cmp=match sort.as_str(){
                "bytes"=>a.bytes.cmp(&b.bytes),
                "title"=>ka.cmp(kb),_=>a.updated.cmp(&b.updated)
            };
            (if order=="asc"{cmp}else{cmp.reverse()}).then_with(||a.id.cmp(&b.id))
        });
        cancel.check()?;
        let total=rows.len();
        let items:Vec<_>=rows.into_iter().skip((page-1)*per_page).take(per_page).map(|(_,item)|item).collect();
        Ok(serde_json::json!({"page":page,"per_page":per_page,"total_pages":total.div_ceil(per_page),"total":total,"items":items,
            "complete":complete&&unreadable==0,"unreadable_count":unreadable}))
    }).await;
    match result {
        Ok(page) => api.success("StorageConversationPage", page),
        Err(_) => api.failure(StatusCode::SERVICE_UNAVAILABLE, "storage_unavailable"),
    }
}
