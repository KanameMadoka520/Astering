use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Mutex, Weak};

type Target = (i64, String, String);
type Lock = tokio::sync::Mutex<()>;
const TTL: i64 = 600;
type Tagger = Hmac<Sha256>;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Selection {
    pub kind: String,
    pub id: String,
    pub revision: String,
    pub action: String,
}

impl Selection {
    pub fn valid(&self) -> bool {
        matches!(self.kind.as_str(), "file" | "conversation")
            && matches!(
                self.action.as_str(),
                "trash" | "purge" | "clear_previews" | "delete"
            )
            && (1..=64).contains(&self.id.chars().count())
            && (1..=128).contains(&self.revision.chars().count())
    }
    pub fn file_id(&self) -> Option<i64> {
        self.id
            .parse::<i64>()
            .ok()
            .filter(|x| *x > 0 && x.to_string() == self.id)
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Confirmation {
    #[serde(flatten)]
    pub choice: Selection,
    pub uid: i64,
    pub session: String,
    pub name: String,
    pub usages: String,
    pub expires: i64,
}

pub(in crate::drive) struct Storage {
    signer: Tagger,
    pub(super) shared: tokio::sync::OnceCell<bool>,
    locks: Mutex<HashMap<Target, Weak<Lock>>>,
    receipts: Mutex<HashMap<[u8; 32], i64>>,
    pub(super) scans: Arc<Semaphore>,
}

impl Storage {
    pub(in crate::drive) fn new(secret: &str) -> std::result::Result<Self, &'static str> {
        if secret.is_empty() {
            return Err("Missing server secret");
        }
        let mut signer =
            Tagger::new_from_slice(secret.as_bytes()).map_err(|_| "Invalid server secret")?;
        signer.update(b"astering-personal-storage-v1:");
        Ok(Self {
            signer,
            shared: tokio::sync::OnceCell::new(),
            receipts: Mutex::default(),
            locks: Mutex::default(),
            scans: Arc::new(Semaphore::new(3)),
        })
    }
    pub(super) fn expires() -> chrono::DateTime<Utc> {
        Utc::now() + chrono::TimeDelta::seconds(TTL)
    }
    pub(super) fn sign(&self, value: &Confirmation) -> Result<String> {
        let data = serde_json::to_vec(value).map_err(|_| UNAVAILABLE)?;
        let mut mac = self.signer.clone();
        mac.update(&data);
        let token = format!(
            "{}.{}",
            BASE64.encode(data),
            BASE64.encode(mac.finalize().into_bytes())
        );
        if token.len() > 8192 {
            return Err(UNAVAILABLE);
        }
        Ok(token)
    }
    pub(super) fn verify(
        &self,
        token: &str,
        uid: i64,
        sid: &str,
        now: i64,
    ) -> Option<Confirmation> {
        if token.len() > 8192 {
            return None;
        }
        let (payload, signature) = token.split_once('.')?;
        let data = BASE64.decode(payload).ok()?;
        let mut mac = self.signer.clone();
        mac.update(&data);
        mac.verify_slice(&BASE64.decode(signature).ok()?).ok()?;
        let v: Confirmation = serde_json::from_slice(&data).ok()?;
        (v.uid == uid
            && !sid.is_empty()
            && v.session == sid
            && v.expires > now
            && v.expires <= now + TTL + 1
            && v.choice.valid())
        .then_some(v)
    }
    pub(super) fn lock(&self, v: &Confirmation) -> Result<Arc<Lock>> {
        let key = (v.uid, v.choice.kind.clone(), v.choice.id.clone());
        let mut map = self.locks.lock().map_err(|_| UNAVAILABLE)?;
        if let Some(lock) = map.get(&key).and_then(Weak::upgrade) {
            return Ok(lock);
        }
        if map.len() >= 256 {
            map.retain(|_, lock| lock.strong_count() > 0);
            if map.len() >= 256 {
                return Err(UNAVAILABLE);
            }
        }
        let lock = Arc::new(Lock::default());
        map.insert(key, Arc::downgrade(&lock));
        Ok(lock)
    }

    // Only the digest is retained. A slot is reserved before mutating data so a
    // full cache never turns a successful deletion into an untracked operation.
    pub(super) fn reserve(&self, token: &str, expires: i64) -> Result<Option<Receipt<'_>>> {
        let key = Sha256::digest(token.as_bytes()).into();
        let now = Utc::now().timestamp();
        let mut entries = self.receipts.lock().map_err(|_| UNAVAILABLE)?;
        if entries.contains_key(&key) {
            return Ok(None);
        }
        if entries.len() >= 2048 {
            entries.retain(|_, expiry| *expiry > now);
            if entries.len() >= 2048 {
                return Err(UNAVAILABLE);
            }
        }
        entries.insert(key, expires);
        Ok(Some(Receipt {
            storage: self,
            key,
            done: false,
        }))
    }
}

pub(super) struct Receipt<'a> {
    pub(super) storage: &'a Storage,
    pub(super) key: [u8; 32],
    pub done: bool,
}
impl Drop for Receipt<'_> {
    fn drop(&mut self) {
        if !self.done
            && let Ok(mut entries) = self.storage.receipts.lock()
        {
            entries.remove(&self.key);
        }
    }
}

// .81 signs a fingerprint of all reviewed references. Every currently
// confirmable file operation has an empty reference list.
pub(super) fn fingerprint() -> String {
    BASE64.encode(Sha256::digest([]))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confirmations_are_scoped_and_expire() {
        let store = Storage::new("synthetic").unwrap();
        let choice = Selection {
            kind: "file".into(),
            id: "17".into(),
            revision: "4".into(),
            action: "trash".into(),
        };
        let value = Confirmation {
            choice,
            uid: 7,
            session: "test".into(),
            name: "海报资料".into(),
            usages: fingerprint(),
            expires: 5000,
        };
        let token = store.sign(&value).unwrap();
        assert_eq!(
            store
                .verify(&token, 7, "test", 4400)
                .unwrap()
                .choice
                .file_id(),
            Some(17)
        );
        for (uid, sid, time) in [
            (7, "test", 5000),
            (7, "other", 4400),
            (8, "test", 4400),
            (7, "test", 4390),
        ] {
            assert!(store.verify(&token, uid, sid, time).is_none());
        }
        let other = Storage::new("different").unwrap();
        assert!(other.verify(&token, 7, "test", 4400).is_none());
        assert!(
            store
                .verify(&format!("{token}."), 7, "test", 4400)
                .is_none()
        );
    }
}
