//! Server-side capability for personal text tasks. Downstream note processing
//! receives no credential, endpoint, user preference, implicit tool or history.
pub(super) mod audio;
mod voice;
use super::*;
use crate::Directory;
use astering_agent_runtime::{Gateway, Message, Network};
use astering_identity::Identity;
pub use audio::SpeechModel;
use std::{sync::Arc, time::Duration};

#[derive(Clone)]
pub struct ModelSession {
    directory: Directory,
    identity: Identity,
    principal: Principal,
    trusted: Arc<Vec<i64>>,
}

pub struct TextModel {
    auth: ModelSession,
    id: String,
    // Some("") pins the account's default assistant, None is a direct model.
    voice_profile: Option<String>,
    protocol: String,
    endpoint: String,
    model: String,
    window: u64,
    output: u64,
    streaming: bool,
}

pub struct TextReply {
    pub text: String,
    pub model: String,
    pub input: i64,
    pub output: i64,
    pub partial: bool,
}

pub(in crate::http) fn operators() -> Vec<i64> {
    std::env::var("ASTERING_SUPERADMIN_IDS")
        .unwrap_or_default()
        .split(',')
        .filter_map(|s| s.trim().parse::<i64>().ok())
        .filter(|id| *id > 0)
        .collect()
}

impl Directory {
    pub fn model_session(&self, identity: Identity, principal: Principal) -> ModelSession {
        ModelSession {
            directory: self.clone(),
            identity,
            principal,
            trusted: Arc::new(operators()),
        }
    }
}
impl ModelSession {
    async fn catalog(&self, key: Option<String>) -> Result<Catalog> {
        let access = Access {
            identity: self.identity.clone(),
            principal: self.principal.clone(),
        };
        let owner = Owner::new(self.principal.user_id.get())?;
        let trusted = self.trusted.clone();
        self.directory
            .job(&self.directory.0.readers, move |inner, cancel| {
                cancel.check()?;
                drop(access.guard()?);
                load(inner, owner, &access, &trusted, key.as_deref())
            })
            .await
    }

    /// An explicitly selected chat connection, or cleanup then assistant.
    /// A configured but revoked default never falls back to another provider.
    pub async fn text(&self, key: &str) -> Result<TextModel> {
        let catalog = self.catalog((!key.is_empty()).then(|| key.into())).await?;
        let id = if key.is_empty() {
            text(&catalog.private, "cleanup")
        } else {
            key
        };
        let selected = catalog.find(id)?;
        Ok(TextModel::selected(self, selected))
    }
}
impl TextModel {
    fn selected(auth: &ModelSession, selected: Selection) -> Self {
        let p = selected.provider;
        Self {
            auth: auth.clone(),
            id: selected.id,
            voice_profile: None,
            model: p.model().into(),
            endpoint: p.endpoint().into(),
            protocol: p.protocol().into(),
            window: selected.window,
            output: p.max_output(),
            streaming: p.streaming(),
        }
    }
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn model(&self) -> &str {
        &self.model
    }
    pub fn streaming(&self) -> bool {
        self.streaming
    }
    pub fn window(&self) -> u64 {
        self.window
    }
    pub fn max_output(&self) -> u64 {
        self.output
    }
    async fn current(&self) -> Result<Provider> {
        let catalog = self.auth.catalog(Some(self.id.clone())).await?;
        let c = match &self.voice_profile {
            Some(profile) => catalog.voice_choice(profile)?.0,
            None => catalog.find(&self.id)?,
        };
        let p = c.provider;
        if c.id != self.id
            || p.model() != self.model
            || p.protocol() != self.protocol
            || p.endpoint() != self.endpoint
            || p.max_output() != self.output
            || c.window != self.window
            || p.streaming() != self.streaming
        {
            return Err(Error::Changed);
        }
        Ok(p)
    }

    pub async fn organize(&self, instructions: &str, source: String) -> Result<TextReply> {
        let provider = self.current().await?;
        let prompt = [
            Message::new("system", instructions),
            Message::new("user", source),
        ];
        let mut ignore = |_: &str| {};
        let request = Network.request(&provider, &prompt, &[], &mut ignore);
        tokio::pin!(request);
        let mut review = tokio::time::interval(Duration::from_secs(2));
        review.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        review.tick().await;
        let reply = loop {
            tokio::select! {
                result=&mut request=>break result.map_err(|_|Error::Storage)?,
                _=review.tick()=>{self.current().await?;}
            }
        };
        self.current().await?;
        if !reply.message.tool_calls.is_empty() {
            return Err(Error::InvalidRecord);
        }
        Ok(TextReply {
            text: reply.message.content,
            model: reply.model,
            input: reply.usage.input as i64,
            output: reply.usage.output as i64,
            partial: reply.usage.partial || !reply.usage.reported,
        })
    }
}
