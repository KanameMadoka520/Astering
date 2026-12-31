//! Server-side capability for personal text tasks. Downstream note processing
//! receives no credential, endpoint, user preference, implicit tool or history.
pub(super) mod audio;
mod voice;
mod wellness;
use super::*;
use crate::Directory;
use astering_agent_runtime::{Answer, Gateway, Message, Network};
use astering_identity::Identity;
pub use audio::SpeechModel;
use std::{future::Future, sync::Arc, time::Duration};
pub use wellness::{
    CalorieRange, MealAnalysis, MealAnalysisInput, MealLanguage, MealPreset, WellnessModel,
};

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
    binding: Binding,
    protocol: String,
    endpoint: String,
    destination: ring::digest::Digest,
    model: String,
    window: u64,
    output: u64,
    streaming: bool,
    image: bool,
}

enum Binding {
    Direct,
    VoiceProfile(String),
    DefaultAssistant,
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
            binding: Binding::Direct,
            model: p.model().into(),
            endpoint: p.endpoint().into(),
            destination: selected.destination,
            protocol: p.protocol().into(),
            window: selected.window,
            output: p.max_output(),
            streaming: p.streaming(),
            image: selected.image,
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
    async fn current(&self) -> Result<Selection> {
        let default = matches!(self.binding, Binding::DefaultAssistant);
        let key = if default {
            String::new()
        } else {
            self.id.clone()
        };
        let catalog = self.auth.catalog(Some(key)).await?;
        let c = match &self.binding {
            Binding::VoiceProfile(profile) => catalog.voice_choice(profile)?.0,
            Binding::Direct => catalog.find(&self.id)?,
            Binding::DefaultAssistant => catalog.wellness_choice()?.ok_or(Error::Changed)?,
        };
        let p = &c.provider;
        if c.id != self.id
            || p.model() != self.model
            || p.protocol() != self.protocol
            || p.endpoint() != self.endpoint
            || c.destination.as_ref() != self.destination.as_ref()
            || p.max_output() != self.output
            || c.window != self.window
            || p.streaming() != self.streaming
            || (default && c.image != self.image)
        {
            return Err(Error::Changed);
        }
        Ok(c)
    }

    pub async fn organize(&self, instructions: &str, source: String) -> Result<TextReply> {
        let prompt = [
            Message::new("system", instructions),
            Message::new("user", source),
        ];
        let reply = self
            .request(&prompt, Error::Storage, || async { Ok(()) })
            .await?;
        Ok(TextReply {
            text: reply.message.content,
            model: reply.model,
            input: reply.usage.input as i64,
            output: reply.usage.output as i64,
            partial: reply.usage.partial || !reply.usage.reported,
        })
    }

    async fn request<F, Fut>(
        &self,
        prompt: &[Message],
        upstream_error: Error,
        authorize: F,
    ) -> Result<Answer>
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<()>>,
    {
        match self.request_if_fits(prompt, authorize).await {
            Ok(Some(reply)) => Ok(reply),
            Ok(None) | Err(Error::Remote) => Err(upstream_error),
            Err(error) => Err(error),
        }
    }

    /// Only an explicit rejection before generation is safe to split and
    /// resubmit. An interrupted or malformed answer may already be billable.
    async fn request_if_fits<F, Fut>(
        &self,
        prompt: &[Message],
        authorize: F,
    ) -> Result<Option<Answer>>
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<()>>,
    {
        let mut selection = self.current().await?;
        let credentials: Vec<_> = selection.credential_ids().map(str::to_owned).collect();
        for id in credentials {
            let Some(provider) = selection.credential(&id) else {
                continue;
            };
            authorize().await?;
            let mut emitted = false;
            let result = {
                let mut progress = |part: &str| emitted |= !part.is_empty();
                let request = Network.request(provider, prompt, &[], &mut progress);
                tokio::pin!(request);
                loop {
                    tokio::select! {
                        result = &mut request => break result,
                        _ = tokio::time::sleep(Duration::from_secs(2)) => {
                            self.current().await?;
                            authorize().await?;
                        }
                    }
                }
            };
            selection = self.current().await?;
            let reply = match result {
                Err(error) if retry_credential(error, emitted) => continue,
                Err(
                    astering_agent_runtime::Failure::Context
                    | astering_agent_runtime::Failure::Http(413),
                ) if !emitted => return Ok(None),
                result => result.map_err(|_| Error::Remote)?,
            };
            if !reply.message.tool_calls.is_empty() {
                return Err(Error::InvalidRecord);
            }
            return Ok(Some(reply));
        }
        Err(Error::Remote)
    }
}
