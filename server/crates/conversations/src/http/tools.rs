use astering_agent_runtime::{Call, Definition, Options, Plan, ToolError, async_trait};
use astering_identity::Principal;
use serde_json::Value;
use uuid::Uuid;

pub const MAX_CHAT_ATTACHMENTS: usize = 16;

pub fn wellness_attachment_ids(args: &Value) -> Result<Vec<&str>, ToolError> {
    let fields = match (args.get("attachment_id"), args.get("attachment_ids")) {
        (None, None) => return Ok(Vec::new()),
        (Some(id), None) if args.get("clear_photo") != Some(&Value::Bool(true)) => {
            std::slice::from_ref(id)
        }
        (None, Some(ids)) if args.get("clear_photo").is_none() => {
            ids.as_array().ok_or(ToolError::Invalid)?
        }
        _ => return Err(ToolError::Invalid),
    };
    if !(1..=MAX_CHAT_ATTACHMENTS).contains(&fields.len()) {
        return Err(ToolError::Invalid);
    }
    let mut ids = Vec::with_capacity(fields.len());
    for field in fields {
        let id = field
            .as_str()
            .filter(|id| {
                id.len() == 64
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            })
            .ok_or(ToolError::Invalid)?;
        if ids.contains(&id) {
            return Err(ToolError::Invalid);
        }
        ids.push(id);
    }
    Ok(ids)
}

/// A sent Drive reference resolved by the authenticated conversation worker.
pub struct ChatFile {
    pub(crate) actor: i64,
    pub(crate) conversation: Uuid,
    pub(crate) item: crate::detail::wire::ChatAttachment,
}
impl ChatFile {
    pub fn matches(&self, actor: &Principal, id: &str) -> bool {
        self.actor == actor.user_id.get() && self.item.id == id
    }
    pub fn attachment_id(&self) -> &str {
        &self.item.id
    }
    pub fn conversation(&self) -> Uuid {
        self.conversation
    }
    pub fn file_id(&self) -> i64 {
        self.item.drive_file_id
    }
    pub fn name(&self) -> &str {
        &self.item.name
    }
    pub fn mime(&self) -> &str {
        &self.item.mime
    }
    pub fn size(&self) -> i64 {
        self.item.size
    }
}

pub(crate) struct ImageOrigin {
    pub kind: &'static str,
    pub host: String,
    pub id: String,
    pub name: String,
}
pub(crate) struct Backdrop {
    pub source: ImageOrigin,
    pub size: (u32, u32),
    pub tile: Vec<u8>,
    pub thumbnail: Vec<u8>,
    pub animation: Option<Vec<u8>>,
    pub import: Option<Vec<u8>>,
}
/// Proof of an exact content-addressed image in the authenticated actor's
/// current conversation. No constructor, serialization, path or original
/// Drive paths cross the domain boundary. Only an explicit meal import
/// carries the sent image for re-encoding into an independent diary photo.
pub struct ChatImage {
    pub(crate) actor: i64,
    pub(crate) file: i64,
    pub(crate) hash: String,
    pub(crate) mime: String,
    pub(crate) size: i64,
    pub(crate) backdrop: Option<Backdrop>,
    pub(crate) wellness: Option<Vec<u8>>,
}
impl ChatImage {
    pub fn wellness_bytes(&self, actor: &Principal, hash: &str) -> Option<&[u8]> {
        self.matches(actor, hash)
            .then_some(self.wellness.as_deref())
            .flatten()
    }
    pub fn provenance(
        &self,
        actor: &Principal,
        source: &str,
    ) -> Option<(&'static str, &str, &str)> {
        let b = self.backdrop.as_ref()?;
        (self.actor == actor.user_id.get() && b.source.id == source).then_some((
            b.source.kind,
            b.source.host.as_str(),
            b.source.name.as_str(),
        ))
    }
    pub fn content_id(&self) -> &str {
        &self.hash
    }
    pub fn dimensions(&self) -> Option<(u32, u32)> {
        self.backdrop.as_ref().map(|b| b.size)
    }
    pub fn import_bytes(&self) -> Option<&[u8]> {
        self.backdrop.as_ref()?.import.as_deref()
    }
    pub fn preview_jpeg(&self) -> Option<&[u8]> {
        self.backdrop.as_ref().map(|b| b.thumbnail.as_slice())
    }
    pub fn preview_gif(&self) -> Option<&[u8]> {
        self.backdrop.as_ref()?.animation.as_deref()
    }
    pub fn blur_tile_rgba(&self) -> Option<&[u8]> {
        self.backdrop.as_ref().map(|b| b.tile.as_slice())
    }
    pub fn file_id(&self) -> i64 {
        self.file
    }
    pub fn size(&self) -> i64 {
        self.size
    }
    pub fn mime(&self) -> &str {
        &self.mime
    }
    pub fn matches(&self, actor: &Principal, hash: &str) -> bool {
        self.actor == actor.user_id.get() && self.hash == hash
    }
}
/// A prior, successful action from this principal's authenticated thread.
/// Its arguments, payload and scope are evidence only, never authorization.
/// The callee must use current grants. This local bridge must not perform
/// writes, contact providers or call back into conversation storage.
#[derive(Clone, Copy)]
pub struct HistoricalResult<'a> {
    /// Only an explicit read_tool_result may require fresh read-model checks.
    pub request_content: bool,
    pub tool: &'a str,
    pub arguments: &'a str,
    pub result: &'a str,
    pub project_ids: &'a [i64],
    pub has_operation: bool,
}
/// Catalog entries are potential capabilities, never grants. The principal is
/// extracted by Identity. Implementations must scope each lookup to that actor
/// and re-check versions, permission and target projects in the same SQL
/// transaction that commits the write. Never replay an indeterminate operation.
#[async_trait]
pub trait Tools: Send + Sync {
    async fn catalog(
        &self,
        _actor: &Principal,
        _options: &Options,
    ) -> Result<Vec<Definition>, ToolError> {
        Ok(vec![])
    }
    /// Return one bit per item. A missing implementation or partial answer
    /// withholds every reference. Domain permits are never cached on disk.
    async fn history_access(
        &self,
        _actor: &Principal,
        _options: &Options,
        _rows: &[HistoricalResult<'_>],
    ) -> Result<Vec<bool>, ToolError> {
        Err(ToolError::Denied)
    }
    async fn prepare(&self, _actor: &Principal, _call: &Call) -> Result<Plan, ToolError> {
        Err(ToolError::Denied)
    }
    async fn check_image_destination(
        &self,
        _actor: &Principal,
        _call: &Call,
    ) -> Result<(), ToolError> {
        Err(ToolError::Denied)
    }
    async fn prepare_image(
        &self,
        _actor: &Principal,
        _call: &Call,
        _source: Option<&ChatImage>,
    ) -> Result<Plan, ToolError> {
        Err(ToolError::Denied)
    }
    async fn execute_image(
        &self,
        _actor: &Principal,
        _call: &Call,
        _source: Option<&ChatImage>,
        _plan: &Plan,
        _operation_id: Uuid,
    ) -> Result<Value, ToolError> {
        Err(ToolError::Denied)
    }
    async fn prepare_chat_files(
        &self,
        _actor: &Principal,
        _call: &Call,
        _sources: &[ChatFile],
    ) -> Result<Plan, ToolError> {
        Err(ToolError::Denied)
    }
    async fn execute_chat_files(
        &self,
        _actor: &Principal,
        _call: &Call,
        _sources: &[ChatFile],
        _plan: &Plan,
        _operation_id: Uuid,
    ) -> Result<Value, ToolError> {
        Err(ToolError::Denied)
    }
    async fn prepare_wellness(
        &self,
        _actor: &Principal,
        _call: &Call,
        _sources: &[ChatImage],
    ) -> Result<Plan, ToolError> {
        Err(ToolError::Denied)
    }
    async fn normalize_wellness_image(
        &self,
        _actor: &Principal,
        _source: &ChatImage,
    ) -> Result<Vec<u8>, ToolError> {
        Err(ToolError::Denied)
    }
    async fn execute_wellness(
        &self,
        _actor: &Principal,
        _call: &Call,
        _sources: &[ChatImage],
        _photos: Vec<Vec<u8>>,
        _plan: &Plan,
        _operation_id: Uuid,
    ) -> Result<Value, ToolError> {
        Err(ToolError::Denied)
    }
    async fn execute(
        &self,
        _actor: &Principal,
        _call: &Call,
        _plan: &Plan,
        _operation_id: Uuid,
    ) -> Result<Value, ToolError> {
        Err(ToolError::Denied)
    }
}

pub(super) struct Disabled;
impl Tools for Disabled {}

impl crate::Directory {
    /// Rust-only dependency injection for protocol simulators. Authentication,
    /// operator settings, secrets, route scope and write policy are unchanged.
    #[doc(hidden)]
    pub fn router_with_gateway(
        &self,
        identity: astering_identity::Identity,
        tools: std::sync::Arc<dyn Tools>,
        gateway: std::sync::Arc<dyn astering_agent_runtime::Gateway>,
    ) -> axum::Router {
        self.configured(
            identity,
            super::settings::service::operators(),
            tools,
            gateway,
        )
    }
}
