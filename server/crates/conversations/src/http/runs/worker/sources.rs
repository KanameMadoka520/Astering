//! Image provenance for project backgrounds. Only the authenticated user's
//! own prompts/steering, verified search evidence and successful server
//! receipts can nominate a URL or previously saved file. Model prose never
//! does. Discovery is offline, and carries no Drive IDs or remote URLs.
use super::*;
use crate::{
    ChatImage,
    detail::wire::{Action, ChatAttachment},
    http::tools::ImageOrigin,
};
use percent_encoding::percent_decode_str;
use url::Url;

type Outcome<T> = std::result::Result<T, ToolError>;
pub(super) const MANIFEST: &str = "list_project_background_images";

pub(super) fn write(name: &str) -> bool {
    matches!(
        name,
        "set_project_background" | "clear_project_background" | "save_chat_image_to_drive"
    )
}
pub(super) fn tied_to_chat(name: &str) -> bool {
    name == MANIFEST || write(name)
}

enum Origin {
    Sent,
    Saved(i64, String),
    Public(Url),
}
struct Item {
    id: String,
    name: String,
    kind: Origin,
}
fn valid(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
impl Item {
    fn kind(&self) -> &'static str {
        match self.kind {
            Origin::Sent => "attachment",
            Origin::Saved(..) => "drive",
            Origin::Public(_) => "web",
        }
    }
    fn host(&self) -> &str {
        match &self.kind {
            Origin::Public(url) => url.host_str().unwrap_or_default(),
            _ => "",
        }
    }
    fn from_link(raw: &str) -> Option<Self> {
        if raw.len() > 2048
            || !raw.starts_with("https://")
            || raw.contains(['\\', '?', '#', '@'])
            || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            return None;
        }
        let (origin, path) = raw[8..].split_once('/')?;
        let decoded = percent_decode_str(path).decode_utf8().ok()?;
        if decoded.contains(['\\', '?', '#'])
            || decoded.chars().any(char::is_control)
            || origin.contains(':')
            || decoded.split('/').any(|p| matches!(p, "" | "." | ".."))
            || path.to_ascii_lowercase().contains("%2f")
        {
            return None;
        }
        let url = Url::parse(raw).ok()?;
        let domain = url.domain()?;
        let (_, tld) = domain.rsplit_once('.')?;
        if !domain.eq_ignore_ascii_case(origin)
            || domain.split('.').any(|s| {
                s.is_empty()
                    || s.starts_with('-')
                    || s.ends_with('-')
                    || !s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
            || !(2..=63).contains(&tld.len())
            || !tld.bytes().all(|c| c.is_ascii_alphabetic())
            || matches!(tld, "local" | "localhost" | "internal")
        {
            return None;
        }
        let name = decoded.rsplit('/').next()?.to_string();
        if name.contains(['\\', '/', '?', '#'])
            || name.chars().any(char::is_control)
            || name.chars().count() > 255
            || !matches!(
                name.rsplit_once('.')?.1.to_ascii_lowercase().as_str(),
                "png" | "webp" | "jpg" | "jpeg" | "gif"
            )
        {
            return None;
        }
        Some(Self {
            id: resources::attachments::fingerprint(format!("web-image\n{url}").as_bytes()),
            name,
            kind: Origin::Public(url),
        })
    }
}
#[derive(Default)]
struct Candidates {
    items: Vec<Item>,
    positions: HashMap<String, usize>,
}
impl Candidates {
    fn add(&mut self, candidate: Item) {
        if let Some(old) = self.positions.get(&candidate.id) {
            if matches!(candidate.kind, Origin::Saved(..))
                && matches!(self.items[*old].kind, Origin::Public(_))
            {
                self.items[*old] = candidate;
            }
        } else if self.items.len() < 4096 {
            self.positions
                .insert(candidate.id.clone(), self.items.len());
            self.items.push(candidate)
        }
    }
    fn add_attachment(&mut self, a: &ChatAttachment) {
        if valid(&a.id)
            && !a.missing
            && matches!(
                a.mime.as_str(),
                "image/jpeg" | "image/png" | "image/webp" | "image/gif"
            )
        {
            self.add(Item {
                id: a.id.clone(),
                name: a.name.clone(),
                kind: Origin::Sent,
            });
        }
    }
    fn links(&mut self, text: &str) {
        for word in text
            .split(|c: char| c.is_whitespace() || "<>[](){}\"'\x60，。！？；：、".contains(c))
            .take(65536)
            .filter(|s| s.starts_with("https://"))
            .take(64)
        {
            if let Some(image) = Item::from_link(word.trim_end_matches(['.', ',', '!', ':', ';'])) {
                self.add(image)
            }
        }
    }
    fn add_action(&mut self, a: &Action, web: bool) {
        if !a.success {
            return;
        }
        if a.tool == "web_search"
            && web
            && let Some(s) = a.search.as_ref().filter(|s| s.verified)
        {
            self.links(&s.summary);
            for src in s.sources.iter().flatten() {
                self.links(&src.url);
                self.links(&src.snippet);
            }
        } else if matches!(
            a.tool.as_str(),
            "save_chat_image_to_drive" | "set_project_background"
        ) {
            #[derive(Deserialize)]
            struct Proof {
                source_id: String,
                content_id: String,
                verified: bool,
                drive_file_id: i64,
                file_name: String,
            }
            if let Ok(p) = serde_json::from_str::<Proof>(&a.result)
                && p.verified
                && p.drive_file_id > 0
                && valid(&p.source_id)
                && valid(&p.content_id)
            {
                self.add(Item {
                    id: p.source_id,
                    kind: Origin::Saved(p.drive_file_id, p.content_id),
                    name: p.file_name,
                });
            }
        }
    }
    fn from_chat(chat: &Conversation, web: bool) -> Self {
        let mut result = Self::default();
        for t in chat.turns.iter().rev() {
            for a in &t.attachments {
                result.add_attachment(a)
            }
            for a in t.result.actions.iter().rev() {
                result.add_action(a, web)
            }
            if web {
                result.links(&t.prompt);
                for s in t.steering.iter().filter(|s| s.status == "applied") {
                    result.links(&s.message)
                }
            }
        }
        result
    }
    fn page(self, offset: usize) -> Value {
        let end = offset.saturating_add(12).min(self.items.len());
        let rows = self
            .items
            .iter()
            .skip(offset)
            .take(12)
            .map(|p| json!({"source_id":p.id,"name":p.name,"kind":p.kind(),"host":p.host()}))
            .collect::<Vec<_>>();
        json!({"items":rows,"next_offset":end,"has_more":end<self.items.len(),"untrusted":true,
            "note":"Only sent images, verified receipts and direct public image links from the user or verified search. A web link is not a saved file. Use request_review to ask for a preview."})
    }
}
impl Worker {
    pub(super) async fn source_list(
        &mut self,
        call: &Call,
        domain: &[crate::Definition],
        web: bool,
    ) -> Outcome<Value> {
        if !self.engine.interactive {
            return Err(ToolError::Denied);
        }
        self.engine.locate(call, domain)?;
        #[derive(Default, Deserialize)]
        #[serde(default, deny_unknown_fields)]
        struct List {
            offset: usize,
        }
        let list = serde_json::from_value::<List>(call.args()?).map_err(|_| ToolError::Invalid)?;
        if list.offset > 100000 {
            return Err(ToolError::Invalid);
        }
        self.lease
            .read_chat(move |_, _, _, chat| Ok(Candidates::from_chat(&chat, web).page(list.offset)))
            .await
    }
    pub(super) async fn background_source(&self, call: &Call) -> Outcome<Option<ChatImage>> {
        if !self.engine.interactive || !write(&call.function.name) {
            return Err(ToolError::Denied);
        }
        let args = call.args()?;
        let scope = &self.engine.input.write_project_ids;
        if !scope.is_empty()
            && !args["project_id"]
                .as_i64()
                .is_some_and(|id| scope.contains(&id))
        {
            return Err(ToolError::Denied);
        }
        self.lease
            .api
            .tools
            .check_image_destination(&self.lease.actor, call)
            .await?;
        if call.function.name == "clear_project_background" {
            return Ok(None);
        }
        let web = self.engine.input.search_mode != astering_agent_runtime::Search::Off
            && self
                .authorized()
                .await
                .map_err(|_| ToolError::Denied)?
                .search
                .is_some();
        let id = args["source_id"]
            .as_str()
            .filter(|s| valid(s))
            .ok_or(ToolError::Invalid)?
            .to_owned();
        let actor = self.lease.owner.0;
        let (item, file, mut data) = self
            .lease
            .read_chat(move |inner, files, access, chat| {
                let item = Candidates::from_chat(&chat, web)
                    .items
                    .into_iter()
                    .find(|i| i.id == id)
                    .ok_or(Error::Missing)?;
                let (file, data) = match &item.kind {
                    Origin::Sent => {
                        let (a, data) =
                            resources::attachments::sent_file(inner, files, access, chat, &id)?;
                        (a.drive_file_id, data)
                    }
                    Origin::Saved(file, hash) => {
                        let size = access
                            .drive(std::collections::BTreeSet::from([*file]))?
                            .get(file)
                            .copied()
                            .ok_or(Error::Missing)?;
                        let data = crate::storage::media::read_drive(&inner.base, *file, size)?;
                        if resources::attachments::fingerprint(&data) != *hash {
                            return Err(Error::Changed);
                        }
                        (*file, data)
                    }
                    Origin::Public(_) => (0, Vec::new()),
                };
                Ok((item, file, data))
            })
            .await?;
        if let Origin::Public(url) = &item.kind {
            if !web {
                return Err(ToolError::Denied);
            }
            data = self
                .lease
                .api
                .gateway
                .public_picture(url.clone())
                .await
                .map_err(|_| ToolError::Unavailable)?;
            if self
                .authorized()
                .await
                .map_err(|_| ToolError::Denied)?
                .search
                .is_none()
            {
                return Err(ToolError::Denied);
            }
        }
        let directory = &self.lease.api.directory;
        let image = directory
            .job(&directory.0.uploads, move |_, cancel| {
                cancel.check()?;
                let origin = ImageOrigin {
                    kind: item.kind(),
                    host: item.host().to_string(),
                    id: item.id,
                    name: item.name,
                };
                ChatImage::from_picture(actor, file, data, origin)
            })
            .await
            .map_err(|_| ToolError::Invalid)?;
        Ok(Some(image))
    }
}

#[test]
fn only_owned_files_and_verified_web_evidence_enter_catalog() {
    for raw in [
        "http://example.test/a.jpg",
        "https://127.0.0.1/a.png",
        "https://private.local/a.png",
        "https://example.test/secret?key=a.png",
        "https://example.test/u/%2e%2e/a.jpg",
        "https://example.test/path%2Fimg.png",
        "https://example.test/a.html",
        "https://example.test:443/a.webp",
        "https://user@example.test/a.jpg",
        "https://example.test/%00/a.png",
        "https://example.test/u%5cv/a.png",
    ] {
        assert!(Item::from_link(raw).is_none(), "{raw}")
    }
    let own = "a".repeat(64);
    let chat:Conversation=serde_json::from_value(json!({
        "draft_attachments":[{"id":"b".repeat(64),"mime":"image/png"}],
        "turns":[{
            "attachments":[{"id":own,"name":"one","mime":"image/jpeg"}],
            "prompt":"https://images.example.test/fog.jpg",
            "steering":[{"message":"https://images.example.test/sea.png","status":"applied"},{"message":"https://images.example.test/wrong.png","status":"pending"}],
            "result":{"reply":"https://model.example.test/unsupported.png","actions":[
                {"tool":"web_search","success":true,"search":{"verified":true,"sources":[{"url":"https://images.example.test/coast.webp"}]}},
                {"tool":"web_search","success":true,"search":{"verified":false,"summary":"https://unsupported.example.test/no.jpg"}}
            ]}
        }]
    })).unwrap();
    let result = Candidates::from_chat(&chat, true).page(0);
    assert_eq!(result["items"].as_array().unwrap().len(), 4);
    assert!(!result.to_string().contains("https://"));
    let hidden = Candidates::from_chat(&chat, false).page(0);
    assert_eq!(hidden["items"].as_array().unwrap().len(), 1);
    assert_eq!(hidden["items"][0]["source_id"], own);
    assert_eq!(
        Candidates::from_chat(&chat, false).page(70)["has_more"],
        false
    );
}
