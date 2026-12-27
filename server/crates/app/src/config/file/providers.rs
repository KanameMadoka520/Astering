//! The provider map cannot be expanded by replacing every underscore
//! with a dot. Resolve known suffixes, preserving underscores in provider IDs.
use super::{
    BTreeMap, DUPLICATE, Path, Result, VALUE, Value, env, environment, file_reference, indirect,
};
use serde_json::Map;

const PREFIX: &str = "AUTH_OPENID_PROVIDERS_";
const FIELDS: &[&str] = &[
    "name",
    "clientid",
    "clientsecret",
    "authurl",
    "logouturl",
    "scope",
    "emailfallback",
    "usernamefallback",
    "forceuserinfo",
    "requireavailability",
    "allowed_origins",
];
const FLAGS: &[&str] = &[
    "emailfallback",
    "usernamefallback",
    "forceuserinfo",
    "requireavailability",
];

fn valid(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn from_names(sets: &mut BTreeMap<String, Map<String, Value>>) -> Result<()> {
    for (name, _) in env::vars_os() {
        let Some(actual) = name
            .to_str()
            .and_then(|s| {
                s.strip_prefix("ASTERING_")
                    .or_else(|| s.strip_prefix("VIKUNJA_"))
            })
            .and_then(|s| s.strip_prefix(PREFIX))
        else {
            continue;
        };
        if actual == "FILE" {
            continue;
        }
        let field = actual.strip_suffix("_FILE").unwrap_or(actual);
        let id = FIELDS
            .iter()
            .find_map(|k| field.strip_suffix(&format!("_{}", k.to_ascii_uppercase())))
            .ok_or(VALUE)?;
        if !valid(id) {
            return Err(VALUE);
        }
        sets.entry(id.to_ascii_lowercase()).or_default();
    }
    Ok(())
}

pub(super) fn render(root: &Path, raw: Option<Value>) -> Result<Option<String>> {
    let mut groups = BTreeMap::new();
    if let Some(raw) = raw {
        let Value::Object(providers) = raw else {
            return Err(VALUE);
        };
        for (key, provider) in providers {
            if !valid(&key) {
                return Err(VALUE);
            }
            let Value::Object(settings) = provider else {
                return Err(VALUE);
            };
            let mut fields = Map::new();
            for (field, data) in settings {
                let name = field.to_ascii_lowercase();
                if !FIELDS.contains(&name.as_str()) {
                    return Err("Unknown OpenID provider field");
                }
                if fields.insert(name, data).is_some() {
                    return Err(DUPLICATE);
                }
            }
            if groups.insert(key.to_ascii_lowercase(), fields).is_some() {
                return Err(DUPLICATE);
            }
        }
    }
    from_names(&mut groups)?;
    if groups.is_empty() {
        return Ok(None);
    }
    if groups.len() > 32 {
        return Err(VALUE);
    }
    let mut total = 0;
    for (id, map) in &mut groups {
        for field in FIELDS {
            let carrier = format!(
                "{PREFIX}{}_{}",
                id.to_ascii_uppercase(),
                field.to_ascii_uppercase()
            );
            let mut data = if let Some(reference) = environment(&format!("{carrier}_FILE")) {
                Value::String(indirect(root, &reference)?)
            } else if let Some(path) = map.get(*field).and_then(file_reference) {
                Value::String(indirect(root, path)?)
            } else if let Some(value) = environment(&carrier) {
                Value::String(value)
            } else if let Some(value) = map.remove(*field) {
                value
            } else {
                continue;
            };
            if let Some(raw) = data.as_str() {
                total += raw.len();
                if total > super::FILE_LIMIT {
                    return Err(VALUE);
                }
                if FLAGS.contains(field) {
                    data = Value::Bool(match raw {
                        "1" | "true" | "True" | "TRUE" => true,
                        "0" | "false" | "False" | "FALSE" | "" => false,
                        _ => return Err(VALUE),
                    });
                }
            }
            map.insert((*field).into(), data);
        }
    }
    serde_json::to_string(&groups).map(Some).map_err(|_| VALUE)
}
