//! Every speech call pins one owner's connection and, if shared, a single
//! grant. Re-resolve on use and during streaming. Never switch destinations
//! or keys part-way through an audio operation after a settings change.
use super::*;
use astering_agent_runtime::speech::{Speech, SpeechEvent, SpeechFrame, SpeechMode, Transcript};
use ring::digest::{Digest, SHA256, digest};
use tokio::sync::mpsc;

pub struct SpeechModel {
    auth: ModelSession,
    id: String,
    model: String,
    endpoint: String,
    protocol: String,
    live: Option<u32>,
    short: Option<u32>,
    fingerprint: Digest,
    navigation: bool,
}
pub(in crate::http::settings) fn provider(c: &Value) -> Result<Speech> {
    if c["kind"] != "transcription" {
        return Err(Error::Forbidden);
    }
    let options = if c["speech"].is_null() {
        Default::default()
    } else {
        let mut v = c["speech"].clone();
        if v["hotwords"].is_null() && v.is_object() {
            v["hotwords"] = json!([]);
        }
        serde_json::from_value(v)?
    };
    Speech::new(
        text(c, "base_url"),
        protocol(c),
        text(c, "model"),
        text(c, "api_key").to_owned(),
        options,
    )
    .map_err(|_| Error::InvalidPage)
}
impl Catalog {
    pub(super) fn audio(&self, id: &str) -> Result<(Speech, Digest)> {
        let connection = if let Some(token) = id.strip_prefix("shared-") {
            self.grants
                .iter()
                .find(|(g, _)| g.id.to_string() == token)
                .map(|(_, c)| c)
        } else {
            owner_connection(&self.private, id)
        }
        .ok_or(Error::Forbidden)?;
        let provider = provider(connection)?;
        // Renaming a shared connection preserves its binding in settings.
        // Do not interrupt a lecture because the owner edited its caption.
        // All routing, credential and recognition options stay pinned.
        let pinned = connection
            .as_object()
            .ok_or(Error::InvalidRecord)?
            .iter()
            .filter(|(k, _)| k.as_str() != "name")
            .collect::<BTreeMap<_, _>>();
        let key = digest(&SHA256, &serde_json::to_vec(&pinned)?);
        Ok((provider, key))
    }
}
fn display(id: &str, p: &Speech) -> String {
    id.strip_prefix("shared-")
        .map(|key| format!("shared:{key}"))
        .unwrap_or_else(|| p.endpoint().into())
}
impl ModelSession {
    pub async fn cleanup_id(&self) -> Result<String> {
        Ok(text(&self.catalog(None).await?.private, "cleanup").into())
    }
    pub async fn speech(&self, key: &str) -> Result<SpeechModel> {
        let catalog = self.catalog((!key.is_empty()).then(|| key.into())).await?;
        let id = if key.is_empty() {
            text(&catalog.private, "transcription")
        } else {
            key
        };
        let (p, fingerprint) = catalog.audio(id)?;
        Ok(SpeechModel {
            auth: self.clone(),
            id: id.to_owned(),
            model: p.model().into(),
            endpoint: display(id, &p),
            protocol: p.protocol().into(),
            live: p.live_rate(),
            short: p.short_rate(),
            fingerprint,
            navigation: false,
        })
    }
    pub async fn live_connections(&self) -> Result<Vec<Value>> {
        let catalog = self.catalog(None).await?;
        let mut items = vec![];
        let mut add = |c: &Value, id: String, grant: Option<&Grant>| {
            let Ok(provider) = provider(c) else { return };
            let Some(rate) = provider.live_rate() else {
                return;
            };
            let mut item = json!({"id":id,"name":text(c,"name"),"model":provider.model(),"protocol":provider.protocol(),"sample_rate":rate,
                "endpoint":display(&id,&provider),"default":id==text(&catalog.private,"transcription")});
            if let Some(g) = grant {
                item["shared_by"] = json!(g.name);
                if let Some(exp) = &g.expiry {
                    item["expires_at"] = json!(exp);
                }
            }
            items.push(item);
        };
        for c in connections(&catalog.private) {
            let id = text(c, "id");
            if owner_connection(&catalog.private, id).is_some() {
                add(c, id.to_owned(), None);
            }
        }
        for (g, c) in &catalog.grants {
            add(c, format!("shared-{}", g.id), Some(g));
        }
        Ok(items)
    }
}
impl SpeechModel {
    pub fn navigation(mut self) -> Self {
        self.navigation = true;
        self
    }
    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }
    pub fn model(&self) -> &str {
        &self.model
    }
    pub fn protocol(&self) -> &str {
        &self.protocol
    }
    pub fn rate(&self) -> Option<u32> {
        self.live
    }
    pub fn short_rate(&self) -> Option<u32> {
        self.short
    }
    async fn current(&self) -> Result<Speech> {
        let (p, hash) = self
            .auth
            .catalog(Some(self.id.clone()))
            .await?
            .audio(&self.id)?;
        if hash.as_ref() != self.fingerprint.as_ref() {
            return Err(Error::Changed);
        }
        Ok(if self.navigation { p.navigation() } else { p })
    }
    pub async fn authorize(&self) -> Result<()> {
        self.current().await.map(drop)
    }
    async fn watch<T>(
        &self,
        request: impl Future<Output = std::result::Result<T, astering_agent_runtime::Failure>>,
    ) -> Result<T> {
        tokio::pin!(request);
        let mut review = tokio::time::interval(Duration::from_secs(2));
        review.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        review.tick().await;
        let result = loop {
            tokio::select! {
                result=&mut request=>break result.map_err(|error|match error{
                    astering_agent_runtime::Failure::Invalid=>Error::InvalidPage,
                    astering_agent_runtime::Failure::Oversize|astering_agent_runtime::Failure::Limit=>Error::InvalidRecord,
                    _=>Error::Storage
                })?,
                _=review.tick()=>self.authorize().await?,
            }
        };
        self.authorize().await?;
        Ok(result)
    }
    pub async fn transcribe(&self, filename: &str, audio: Vec<u8>) -> Result<Transcript> {
        let p = self.current().await?;
        let mut transcript = self.watch(p.transcribe(filename, audio)).await?;
        transcript.endpoint = self.endpoint.clone();
        Ok(transcript)
    }
    pub async fn stream(
        &self,
        mode: SpeechMode,
        frames: mpsc::Receiver<SpeechFrame>,
        events: mpsc::Sender<SpeechEvent>,
    ) -> Result<()> {
        let p = self.current().await?;
        self.watch(p.stream(mode, frames, events)).await
    }
}
