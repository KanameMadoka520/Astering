use super::*;
use email_address::EmailAddress;
use ldap3::{ResultEntry, SearchEntry};

pub(crate) struct Person {
    pub subject: String,
    pub username: String,
    pub email: String,
    pub name: String,
    pub avatar: Option<Vec<u8>>,
    pub(super) groups: Vec<Group>,
}
pub(super) struct Group {
    pub id: String,
    pub dn: String,
    pub name: String,
    pub description: String,
}

pub(super) struct Entry(SearchEntry);
impl Entry {
    pub fn from(result: ResultEntry) -> Outcome<Self> {
        // ldap3's typed conversion panics for malformed BER. Reject the
        // directory's answer without authorizing a partially decoded record.
        let entry =
            std::panic::catch_unwind(|| SearchEntry::construct(result)).map_err(|_| UNAVAILABLE)?;
        if !clean(&entry.dn, 4096) {
            return Err(UNAVAILABLE);
        }
        Ok(Self(entry))
    }
    pub fn dn(&self) -> &str {
        &self.0.dn
    }
    fn text_values(&self, attr: &str) -> &[String] {
        self.0
            .attrs
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(attr))
            .map_or(&[], |(_, v)| v.as_slice())
    }
    fn first(&self, attr: &str) -> &str {
        self.text_values(attr).first().map_or("", String::as_str)
    }
    fn bytes(&self, attr: &str) -> &[u8] {
        self.0
            .bin_attrs
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(attr))
            .and_then(|(_, v)| v.first())
            .map_or_else(|| self.first(attr).as_bytes(), Vec::as_slice)
    }
    fn directory_id(&self, attr: &str) -> Outcome<String> {
        let raw = self.bytes(attr);
        if attr.eq_ignore_ascii_case("objectGUID") {
            let guid: [u8; 16] = raw.try_into().map_err(|_| UNAVAILABLE)?;
            return Ok(uuid::Uuid::from_bytes_le(guid).to_string());
        }
        let value = std::str::from_utf8(raw).map_err(|_| UNAVAILABLE)?;
        if !clean(value, 250) {
            return Err(UNAVAILABLE);
        }
        Ok(value.into())
    }
    pub fn person(&self, s: &Settings) -> Outcome<Person> {
        let username = self.first(&s.username);
        let name = self.first(&s.display);
        let email = self.first(&s.email);
        if !clean(username, 250)
            || (!name.is_empty() && !clean(name, 250))
            || (!email.is_empty() && (!clean(email, 250) || !EmailAddress::is_valid(email)))
        {
            return Err(UNAVAILABLE);
        }
        let subject = if s.id.is_empty() {
            username.to_owned()
        } else {
            self.directory_id(&s.id)?
        };
        let avatar = if s.avatar.is_empty() {
            None
        } else {
            let bytes = self.bytes(&s.avatar);
            (1..=4 * 1024 * 1024)
                .contains(&bytes.len())
                .then(|| bytes.to_vec())
        };
        Ok(Person {
            subject,
            username: username.into(),
            name: name.into(),
            email: email.into(),
            avatar,
            groups: Vec::new(),
        })
    }
    pub fn group(
        &self,
        s: &Settings,
        user: &str,
        dn: &str,
        personal: bool,
    ) -> Outcome<Option<Group>> {
        if !personal {
            // A ranged attribute is an incomplete membership list. Fail
            // closed instead of silently consuming just the first chunk.
            if self.0.attrs.keys().any(|key| {
                key.split_once(';').is_some_and(|(key, suffix)| {
                    key.eq_ignore_ascii_case(&s.member)
                        && suffix.to_ascii_lowercase().starts_with("range=")
                })
            }) {
                return Err(UNAVAILABLE);
            }
            if !self
                .text_values(&s.member)
                .iter()
                .any(|v| v == user || v == dn)
            {
                return Ok(None);
            }
        }
        let id = if s.id.is_empty() {
            self.0.dn.clone()
        } else {
            self.directory_id(&s.id)?
        };
        let name = self.first("cn");
        let description = self.first("description");
        if !clean(&id, 250)
            || !clean(name, 243)
            || description.len() > 32768
            || description.contains('\0')
        {
            return Err(UNAVAILABLE);
        }
        Ok(Some(Group {
            id,
            dn: self.0.dn.clone(),
            name: format!("{name} (LDAP)"),
            description: description.into(),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mixed_endian_directory_id() {
        let mut entry = Entry(SearchEntry {
            dn: "uid=sample".into(),
            attrs: Default::default(),
            bin_attrs: Default::default(),
        });
        entry
            .0
            .bin_attrs
            .insert("objectguid".into(), vec![(0u8..16).collect()]);
        assert_eq!(
            entry.directory_id("objectGUID").unwrap(),
            "03020100-0504-0706-0809-0a0b0c0d0e0f"
        );
        assert!(entry.directory_id("entryUUID").is_err());
        entry
            .0
            .bin_attrs
            .insert("objectguid".into(), vec![vec![0; 4]]);
        assert!(entry.directory_id("objectGUID").is_err());
    }
}
