//! Navigation receives model choices, not arbitrary tools or private chat
//! settings. An expected connection verifies a template, never overrides it.
use super::*;

impl Catalog {
    // Resolve the binding again from this catalog snapshot. The previous
    // connection can still be valid for other uses after a profile is edited.
    pub(super) fn voice_choice(&self, profile_id: &str) -> Result<(Selection, u64)> {
        if profile_id.is_empty() {
            return self.candidate(None);
        }
        let prefs = preferences_of(&self.private)?;
        let profile = prefs
            .profiles
            .iter()
            .find(|p| p.id == profile_id)
            .ok_or(Error::Changed)?;
        self.candidate(Some(profile))
    }

    fn candidate(&self, profile: Option<&Profile>) -> Result<(Selection, u64)> {
        let opt = profile.map(|p| &p.options);
        let id = opt.map_or("", |o| o.connection_id.as_str());
        let timeout = opt.map_or(0, |o| o.timeout_seconds);
        let timeout = if timeout == 0 { 25 } else { timeout.min(25) };
        Ok((self.find(id)?, timeout.into()))
    }
    fn with_grant(&self, id: &str, mut choice: Value) -> Value {
        if let Some(key) = id.strip_prefix("shared-")
            && let Some((g, _)) = self.grants.iter().find(|(g, _)| g.id.to_string() == key)
        {
            choice["shared_by"] = json!(g.name);
            if let Some(exp) = &g.expiry {
                choice["expires_at"] = json!(exp);
            }
        }
        choice
    }
    fn speech_ids(&self) -> impl Iterator<Item = String> + '_ {
        connections(&self.private)
            .iter()
            .filter(|c| c["kind"] == "transcription")
            .map(|c| text(c, "id").to_owned())
            .chain(
                self.grants
                    .iter()
                    .filter(|(_, c)| c["kind"] == "transcription")
                    .map(|(g, _)| format!("shared-{}", g.id)),
            )
    }
    fn voice_capabilities(&self) -> Value {
        let mut flags = json!({
            "personal":self.audio(text(&self.private,"transcription")).is_ok(),
            "assistant":self.find("").is_ok(),
        });
        if !connections(&self.private).is_empty() || !self.grants.is_empty() {
            flags["options"] = true.into();
        }
        if self.private["voice_aliases"]["aliases"]
            .as_array()
            .is_some_and(|v| !v.is_empty())
        {
            flags["has_aliases"] = true.into();
        }
        flags
    }
}
impl ModelSession {
    // A profile may keep its ID when its provider changes. The device may
    // restore only the profile, model and destination previously selected.
    fn voice_binding(&self, profile: &str, choice: &Selection) -> String {
        let material = json!([
            "astering-voice-intent-v1",
            profile,
            choice.provider.model(),
            choice.provider.protocol(),
            choice.destination.as_ref()
        ]);
        let fingerprint =
            ring::digest::digest(&ring::digest::SHA256, material.to_string().as_bytes());
        self.speech_binding(&choice.id, &fingerprint)
    }

    pub async fn voice_capabilities(&self) -> Result<Value> {
        Ok(self.catalog(None).await?.voice_capabilities())
    }
    pub async fn voice_options(&self, include_binding: bool) -> Result<Value> {
        let c = self.catalog(None).await?;
        let preferences = preferences_of(&c.private)?;
        let mut profiles = vec![];
        for profile in std::iter::once(None).chain(preferences.profiles.iter().map(Some)) {
            let Ok((selection, _)) = c.candidate(profile) else {
                continue;
            };
            let id = profile.map_or("", |p| p.id.as_str());
            let mut item = json!({"id":id,"name":profile.map_or("",|p|p.name.as_str()),
                "model":selection.provider.model(),"streaming":selection.provider.streaming(),"connection_id":selection.id});
            if include_binding {
                item["connection_version"] = self.voice_binding(id, &selection).into();
            }
            profiles.push(c.with_grant(&selection.id, item));
        }
        let mut speech = vec![];
        let mut default_speech = String::new();
        for id in c.speech_ids() {
            let Ok((p, fingerprint)) = c.audio(&id) else {
                continue;
            };
            let name = if let Some(token) = id.strip_prefix("shared-") {
                c.grants
                    .iter()
                    .find(|(g, _)| g.id.to_string() == token)
                    .map(|(_, v)| v)
            } else {
                owner_connection(&c.private, &id)
            }
            .map_or("", |v| text(v, "name"));
            let mut item = json!({"name":name,"id":id,"model":p.model(),"streaming":p.short_rate().is_some(),
                "connection_id":id});
            if include_binding {
                item["connection_version"] = self.speech_binding(&id, &fingerprint).into();
            }
            if let Some(rate) = p.short_rate() {
                item["sample_rate"] = rate.into();
            }
            if id == text(&c.private, "transcription") {
                default_speech = id.clone();
            }
            speech.push(c.with_grant(&id, item));
        }
        Ok(json!({"profiles":profiles,"speech":speech,"default_speech":default_speech}))
    }
    pub async fn voice_assistant(
        &self,
        profile_id: &str,
        expected: &str,
        version: Option<&str>,
    ) -> Result<(TextModel, u64)> {
        let c = self
            .catalog((!expected.is_empty()).then(|| expected.to_owned()))
            .await?;
        let (choice, timeout) = c.voice_choice(profile_id)?;
        if (!expected.is_empty() && choice.id != expected)
            || version.is_some_and(|v| {
                expected.is_empty() || v != self.voice_binding(profile_id, &choice)
            })
        {
            return Err(Error::Changed);
        }
        let mut model = TextModel::selected(self, choice);
        model.binding = Binding::VoiceProfile(profile_id.to_owned());
        Ok((model, timeout))
    }

    /// The caller validates and normalizes spoken aliases. Replace only
    /// this field under the same CAS lock as all encrypted preferences.
    pub async fn voice_aliases(&self, replace: Option<Value>) -> Result<Value> {
        let owner = Owner::new(self.principal.user_id.get())?;
        let access = Access {
            identity: self.identity.clone(),
            principal: self.principal.clone(),
        };
        self.directory.job(&self.directory.0.writers,move|inner,cancel|{
            let account=inner.account(owner);
            let _lock=account.settings.lock();
            let _lease=replace.is_some().then(|| inner.settings_lease(owner)).transpose()?;
            cancel.check()?;
            drop(access.guard()?);
            let mut private=read(inner,owner)?;
            let previous=&private["voice_aliases"];
            let revision=previous["revision"].as_i64().unwrap_or_default();
            if let Some(mut item)=replace{
                if item["revision"].as_i64()!=Some(revision){return Err(Error::Changed)}
                if !(0..9_007_199_254_740_991).contains(&revision) || item["aliases"].as_array().is_none_or(|a|a.len()>48){return Err(Error::InvalidPage)}
                item["revision"]=(revision+1).into();
                private["voice_aliases"]=item.clone();
                let files=Files::settings(&inner.base,&inner.key,owner,true)?;
                files.save_settings(serde_json::to_vec(&private)?,||{cancel.check()?;access.guard()})?;
                Ok(item)
            }else{
                Ok(json!({"revision":revision,"aliases":previous["aliases"].as_array().cloned().unwrap_or_default()}))
            }
        }).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn omit_optional_flags_but_preserve_explicit_true() {
        let mut c = Catalog {
            owner: crate::Owner::new(1).unwrap(),
            routes: Default::default(),
            private: json!({}),
            grants: vec![],
        };
        let empty = json!({"personal":false,"assistant":false});
        assert_eq!(c.voice_capabilities(), empty);
        c.private = json!({"connections":[],"voice_aliases":{"aliases":[]}});
        assert_eq!(c.voice_capabilities(), empty);
        c.private = json!({"connections":[{"id":"test"}],"voice_aliases":{"aliases":[{"phrase":"private"}]}});
        assert_eq!(
            c.voice_capabilities(),
            json!({"personal":false,"assistant":false,"options":true,"has_aliases":true})
        );
    }
}
