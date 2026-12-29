//! Explicit deployment configuration, never a request parameter. Don't
//! search a home directory or cwd, mutate process env, or include input in
//! diagnostics. The resulting overlay is immutable for the process lifetime.
use super::{Config, environment};
use rustix::fs::{self, Mode, OFlags};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use zeroize::Zeroizing;

mod providers;
mod yaml;
type Result<T> = std::result::Result<T, &'static str>;
type Overlay = BTreeMap<String, Zeroizing<String>>;
const KEYS: &str = include_str!("keys.txt");
const FILE_LIMIT: usize = 512 * 1024;
const VALUE_LIMIT: usize = 64 * 1024;
const BAD_FILE: &str = "Cannot open a regular UTF-8 configuration file within the size limit";
const DUPLICATE: &str = "Duplicate configuration key";
const VALUE: &str = "Invalid configuration value";
static OPTIONS: OnceLock<Overlay> = OnceLock::new();

pub(super) fn configured(key: &str) -> Option<String> {
    OPTIONS.get()?.get(key).map(|s| s.to_string())
}

impl Config {
    pub fn configure_args(args: &mut Vec<String>) -> Result<()> {
        let path = remove_config(args)?;
        // A non-UTF-8 environment value must not demote an explicit
        // credential or authorization policy to a legacy alias/default.
        if env::vars_os().any(|(name, value)| {
            name.to_str()
                .is_some_and(|s| s.starts_with("ASTERING_") || s.starts_with("VIKUNJA_"))
                && value.to_str().is_none()
        }) {
            return Err("Astering environment values must be valid UTF-8");
        }
        let indirect = KEYS
            .lines()
            .any(|key| environment(&format!("{}_FILE", variable(key))).is_some());
        let nested = env::vars_os().any(|(name, _)| {
            name.to_str().is_some_and(|s| {
                s.starts_with("ASTERING_AUTH_OPENID_PROVIDERS_")
                    || s.starts_with("VIKUNJA_AUTH_OPENID_PROVIDERS_")
            })
        });
        // Even installations with only environment variables can have a
        // storage root different from the service's working directory.
        if path.is_none() && !indirect && !nested && environment("SERVICE_ROOTPATH").is_none() {
            return Ok(());
        }
        let repair = matches!(args.as_slice(), [name,job,..] if name=="repair" && job=="attachment-previews");
        let settings = load(path.as_deref(), repair)?;
        OPTIONS
            .set(settings)
            .map_err(|_| "Configuration already loaded")
    }
}

fn variable(key: &str) -> String {
    key.replace('.', "_").to_ascii_uppercase()
}
fn remove_config(args: &mut Vec<String>) -> Result<Option<PathBuf>> {
    let mut file = None;
    let mut remaining = Vec::new();
    let mut it = args.drain(..);
    const USAGE: &str = "Provide exactly one --config PATH";
    while let Some(arg) = it.next() {
        let path = if arg == "--config" {
            it.next().filter(|v| !v.starts_with('-')).ok_or(USAGE)?
        } else if let Some(value) = arg.strip_prefix("--config=") {
            value.to_owned()
        } else {
            remaining.push(arg);
            continue;
        };
        if file.is_some() || path.trim().is_empty() {
            return Err(USAGE);
        }
        file = Some(PathBuf::from(path));
    }
    drop(it);
    *args = remaining;
    Ok(file)
}

fn load(path: Option<&Path>, repair: bool) -> Result<Overlay> {
    let mut input = if let Some(file) = path {
        yaml::decode(&read_file(file, FILE_LIMIT)?)?
    } else {
        BTreeMap::new()
    };
    let cwd = env::current_dir().map_err(|_| "Cannot resolve working directory")?;
    let base = path
        .and_then(Path::parent)
        .map_or_else(|| cwd.clone(), |dir| cwd.join(dir));
    if environment("SERVICE_ROOTPATH_FILE").is_some() {
        return Err("The configuration root must be a directory path");
    }
    let configured_root = environment("SERVICE_ROOTPATH");
    let root_defaults = path.is_some() || configured_root.is_some();
    let root = match configured_root {
        Some(value) => base.join(value),
        None => match input.remove("service.rootpath") {
            None => base,
            Some(Value::String(path)) => base.join(path),
            Some(_) => return Err("Expected service.rootpath to be a directory path"),
        },
    };
    let mut overlay = Overlay::new();
    overlay.insert(
        "SERVICE_ROOTPATH".into(),
        Zeroizing::new(root.to_str().ok_or(VALUE)?.to_owned()),
    );
    for key in KEYS.lines().filter(|s| *s != "service.rootpath") {
        let name = variable(key);
        let value = input.remove(key);
        let path_key = format!("{name}_FILE");
        let value = if let Some(reference) = environment(&path_key) {
            indirect(&root, &reference)?
        } else if let Some(raw) = value.as_ref().and_then(file_reference) {
            indirect(&root, raw)?
        } else if let Some(raw) = environment(&name) {
            raw
        } else if key == "cors.origins"
            && let Some(Value::Array(entries)) = &value
        {
            let mut list = Vec::new();
            for entry in entries {
                let name = entry.as_str().ok_or(VALUE)?;
                if name.is_empty()
                    || name.contains(',')
                    || name.chars().any(|c| c.is_ascii_whitespace())
                {
                    return Err(VALUE);
                }
                list.push(name);
            }
            list.join(",")
        } else if key == "auth.openid.providers" {
            let Some(providers) = providers::render(&root, value)? else {
                continue;
            };
            providers
        } else {
            match value {
                Some(Value::String(s)) => s,
                Some(Value::Bool(b)) => b.to_string(),
                Some(Value::Number(n)) if n.is_i64() || n.is_u64() => n.to_string(),
                None if root_defaults && key == "files.basepath" => "files".into(),
                None if root_defaults && key == "log.path" => "logs".into(),
                None => continue,
                _ => return Err(VALUE),
            }
        };
        if value.contains('\0') {
            return Err(VALUE);
        }
        if key == "files.basepath" {
            overlay.insert("S3_RAW_PREFIX".into(), Zeroizing::new(value.clone()));
        }
        let value = match key {
            "files.basepath"
            | "files.s3.tempdir"
            | "service.unixsocket"
            | "log.path"
            | "audit.logfile"
            | "database.sslcert"
            | "database.sslkey"
            | "database.sslrootcert"
                if !value.is_empty() =>
            {
                root.join(value)
                    .into_os_string()
                    .into_string()
                    .map_err(|_| VALUE)?
            }
            "files.type" if !matches!(value.as_str(), "local" | "s3") => {
                return Err("Choose local or s3 file storage");
            }
            "database.schema" if value != "public" => {
                return Err("Only the public schema is supported");
            }
            _ => value,
        };
        let value = super::compatibility::value(&name, value);
        overlay.insert(name, Zeroizing::new(value));
    }
    if !repair {
        let value = |key: &str| overlay.get(key).map(|s| s.as_str());
        let store = value("RATELIMIT_STORE");
        let alias = store == Some("keyvalue");
        if !alias && value("KEYVALUE_TYPE").is_some_and(|s| s != "memory") {
            return Err(
                "keyvalue.type is used only with ratelimit.store=keyvalue or repair attachment-previews",
            );
        }
        let redis = store == Some("redis") || alias && value("KEYVALUE_TYPE") == Some("redis");
        // The stock .81 file lists a host, DB and password even with Redis
        // disabled. Only the switch enables Redis, as in env-only deployments.
        if !redis && value("REDIS_ENABLED").is_some_and(|s| !matches!(s, "false" | "0")) {
            return Err(
                "Redis settings require ratelimit.store=redis or repair attachment-previews",
            );
        }
    }
    Ok(overlay)
}

fn file_reference(value: &Value) -> Option<&str> {
    let object = value.as_object()?;
    if object.len() != 1 {
        return None;
    }
    object.get("file")?.as_str()
}

fn read_file(path: &Path, limit: usize) -> Result<Zeroizing<String>> {
    let flags = OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::RDONLY;
    let file = File::from(fs::open(path, flags, Mode::empty()).map_err(|_| BAD_FILE)?);
    let meta = file.metadata().map_err(|_| BAD_FILE)?;
    if !meta.is_file() || meta.len() > limit as u64 {
        return Err(BAD_FILE);
    }
    let mut raw = Zeroizing::new(String::new());
    file.take(limit as u64 + 1)
        .read_to_string(&mut raw)
        .map_err(|_| BAD_FILE)?;
    if raw.len() > limit || raw.contains('\0') {
        return Err(BAD_FILE);
    }
    Ok(raw)
}

// Expansion applies only to .file paths, never to stored credentials. No
// shell, glob, implicit substitutions, or fallback on missing variables.
fn expand(path: &str) -> Result<String> {
    let mut rest = path;
    let mut expanded = String::new();
    while let Some((before, tail)) = rest.split_once('$') {
        expanded.push_str(before);
        let (name, after) = if let Some(body) = tail.strip_prefix('{') {
            body.split_once('}').ok_or(BAD_FILE)?
        } else {
            let width = tail
                .bytes()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == b'_')
                .count();
            tail.split_at(width)
        };
        if name.is_empty() || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_') {
            return Err(BAD_FILE);
        }
        expanded.push_str(&env::var(name).map_err(|_| BAD_FILE)?);
        if expanded.len() > 4096 {
            return Err(BAD_FILE);
        }
        rest = after;
    }
    expanded.push_str(rest);
    Ok(expanded)
}

fn indirect(root: &Path, path: &str) -> Result<String> {
    let value = read_file(&root.join(expand(path)?), VALUE_LIMIT)?;
    let value = value.trim_matches(['\n', '\r']);
    if value.is_empty() {
        return Err("Empty configuration value file");
    }
    Ok(value.to_owned())
}

#[cfg(test)]
mod tests;
