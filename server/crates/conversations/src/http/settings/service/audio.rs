//! Every speech call pins one owner's connection and, if shared, a single
//! grant. Re-resolve on use and during streaming. Never switch destinations
//! or keys part-way through an audio operation after a settings change.
use super::*;
use astering_agent_runtime::speech::{Speech, SpeechEvent, SpeechFrame, SpeechMode, Transcript};
use ring::digest::{Digest, SHA256, digest};
use ring::hmac;
use std::fmt::Write as _;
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
    follows_default: bool,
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
    .map(|speech| speech.with_non_streaming(c["non_streaming"] == true))
    .map_err(|_| Error::InvalidPage)
}
impl Catalog {
    pub(super) fn audio(&self, id: &str) -> Result<(Speech, Digest)> {
        let (connection, _, route) = self.bound(id)?;
        let provider = provider(connection)?
            .routed(route)
            .map_err(|_| Error::Forbidden)?;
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
        self.speech_bound(key, None, false).await
    }

    fn speech_binding_message(&self, id: &str, fingerprint: &Digest) -> Vec<u8> {
        [
            b"astering-speech-binding-v1\0".as_slice(),
            self.principal.user_id.get().to_be_bytes().as_slice(),
            id.as_bytes(),
            fingerprint.as_ref(),
        ]
        .concat()
    }

    pub(super) fn speech_binding(&self, id: &str, fingerprint: &Digest) -> String {
        let tag = hmac::sign(
            &self.directory.0.speech_binding_key,
            &self.speech_binding_message(id, fingerprint),
        );
        let mut encoded = String::with_capacity(64);
        for byte in tag.as_ref() {
            write!(encoded, "{byte:02x}").expect("fixed size string");
        }
        encoded
    }

    pub async fn speech_bound(
        &self,
        key: &str,
        version: Option<&str>,
        follows_default: bool,
    ) -> Result<SpeechModel> {
        let catalog = self.catalog((!key.is_empty()).then(|| key.into())).await?;
        let default = text(&catalog.private, "transcription");
        if follows_default && (key.is_empty() || key != default || version.is_none()) {
            return Err(Error::Changed);
        }
        let id = if key.is_empty() { default } else { key };
        let (p, fingerprint) = catalog.audio(id)?;
        if let Some(version) = version {
            if key.is_empty()
                || version.len() != 64
                || !version.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(Error::Changed);
            }
            let mut tag = [0; 32];
            for (i, byte) in tag.iter_mut().enumerate() {
                *byte = u8::from_str_radix(&version[i * 2..i * 2 + 2], 16)
                    .map_err(|_| Error::Changed)?;
            }
            hmac::verify(
                &self.directory.0.speech_binding_key,
                &self.speech_binding_message(id, &fingerprint),
                &tag,
            )
            .map_err(|_| Error::Changed)?;
        }
        Ok(SpeechModel {
            auth: self.clone(),
            id: id.to_owned(),
            model: p.model().into(),
            endpoint: display(id, &p),
            protocol: p.protocol().into(),
            live: p.live_rate(),
            short: p.short_rate(),
            fingerprint,
            follows_default,
            navigation: false,
        })
    }
    pub async fn live_connections(&self, include_binding: bool) -> Result<Vec<Value>> {
        let catalog = self.catalog(None).await?;
        let mut items = vec![];
        let mut add = |c: &Value, id: String, grant: Option<&Grant>| {
            let Ok((provider, fingerprint)) = catalog.audio(&id) else {
                return;
            };
            let Some(rate) = provider.live_rate() else {
                return;
            };
            let mut item = json!({"id":id,"name":text(c,"name"),"model":provider.model(),"protocol":provider.protocol(),"sample_rate":rate,
                "endpoint":display(&id,&provider),"default":id==text(&catalog.private,"transcription")});
            if include_binding {
                item["connection_version"] = self.speech_binding(&id, &fingerprint).into();
            }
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
        let catalog = self.auth.catalog(Some(self.id.clone())).await?;
        if self.follows_default && text(&catalog.private, "transcription") != self.id {
            return Err(Error::Changed);
        }
        let (p, hash) = catalog.audio(&self.id)?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mimo_file_streaming_follows_the_saved_connection() {
        let mut connection = json!({
            "kind": "transcription",
            "protocol": "mimo-asr",
            "base_url": "https://speech.example.test/v1",
            "model": "mimo-v2.5-asr",
            "speech": {"language": "zh"}
        });
        assert!(provider(&connection).unwrap().file_streaming());
        connection["non_streaming"] = json!(false);
        assert!(provider(&connection).unwrap().file_streaming());
        connection["non_streaming"] = json!(true);
        assert!(!provider(&connection).unwrap().file_streaming());
    }
}
