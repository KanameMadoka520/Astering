//! Drive references may also be in retained model contexts. Traverse the
//! original JSON with a streaming visitor: encoded strings and bare numeric IDs
//! are never counted as attachments, and arbitrary native state is not cloned.
use serde::de::{DeserializeSeed, Deserializer, MapAccess, SeqAccess, Visitor};
use std::collections::BTreeSet;

use crate::Result;

#[derive(Default)]
pub(crate) struct References {
    pub drive: BTreeSet<i64>,
    pub legacy: BTreeSet<String>,
}

impl References {
    pub fn from_bytes(raw: &[u8]) -> Result<Self> {
        let mut refs = Self::default();
        refs.scan(raw)?;
        Ok(refs)
    }

    pub fn scan(&mut self, raw: &[u8]) -> Result<()> {
        let mut de = serde_json::Deserializer::from_slice(raw);
        let _ = Scan(self, false).deserialize(&mut de)?;
        de.end()?;
        Ok(())
    }
}

enum Field {
    Hash(String),
    Text,
    Number(i64),
    Other,
}

struct Scan<'a>(&'a mut References, bool);

impl<'de> DeserializeSeed<'de> for Scan<'_> {
    type Value = Field;
    fn deserialize<D: Deserializer<'de>>(self, de: D) -> std::result::Result<Field, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Scan<'_> {
    type Value = Field;
    fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
        out.write_str("JSON")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> std::result::Result<Field, A::Error> {
        let (mut name, mut mime, mut size) = (false, false, false);
        let (mut hash, mut drive) = (None, 0);
        while let Some(key) = map.next_key::<String>()? {
            match (
                key.as_str(),
                map.next_value_seed(Scan(self.0, key == "id"))?,
            ) {
                ("name", Field::Text) => name = true,
                ("mime", Field::Text) => mime = true,
                ("size", Field::Number(n)) if n >= 0 => size = true,
                ("drive_file_id", Field::Number(n)) => drive = n,
                ("id", Field::Hash(id)) => hash = Some(id),
                _ => (),
            }
        }
        if name
            && mime
            && size
            && let Some(id) = hash
        {
            if drive > 0 {
                self.0.drive.insert(drive);
            } else {
                self.0.legacy.insert(id);
            }
        }
        Ok(Field::Other)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Field, A::Error> {
        while seq.next_element_seed(Scan(self.0, false))?.is_some() {}
        Ok(Field::Other)
    }
    fn visit_str<E>(self, s: &str) -> std::result::Result<Field, E> {
        if self.1
            && s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            Ok(Field::Hash(s.to_owned()))
        } else {
            Ok(Field::Text)
        }
    }
    fn visit_u64<E>(self, n: u64) -> std::result::Result<Field, E> {
        Ok(Field::Number(n as i64))
    }
    fn visit_i64<E>(self, n: i64) -> std::result::Result<Field, E> {
        Ok(Field::Number(n))
    }
    fn visit_f64<E>(self, _: f64) -> std::result::Result<Field, E> {
        Ok(Field::Other)
    }
    fn visit_unit<E>(self) -> std::result::Result<Field, E> {
        Ok(Field::Other)
    }
    fn visit_bool<E>(self, _: bool) -> std::result::Result<Field, E> {
        Ok(Field::Other)
    }
}
