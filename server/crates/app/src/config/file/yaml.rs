use super::{BTreeMap, BTreeSet, DUPLICATE, FILE_LIMIT, KEYS, Result, VALUE, Value};
use serde_saphyr::{Budget, DuplicateKeyPolicy, MergeKeyPolicy, Options, from_str_with_options};

type Fields = BTreeMap<String, Value>;

pub(super) fn decode(raw: &str) -> Result<Fields> {
    let mut budget = Budget::default();
    budget.max_depth = 12;
    budget.flow_nesting_limit = 16;
    budget.max_documents = 1;
    budget.max_nodes = 4096;
    budget.max_events = 8192;
    budget.max_aliases = 0;
    budget.max_anchors = 0;
    budget.max_merge_keys = 0;
    budget.max_total_scalar_bytes = FILE_LIMIT;
    let mut opts = Options::default();
    opts.budget = Some(budget);
    opts.with_snippet = false;
    opts.reject_unsupported_tags = true;
    opts.reject_tagged_field_names = true;
    opts.non_finite_float_policy = serde_saphyr::NonFiniteFloatPolicy::RejectAlways;
    opts.leading_zero_numbers_as_strings = true;
    opts.duplicate_keys = DuplicateKeyPolicy::Error;
    opts.merge_keys = MergeKeyPolicy::Error;
    let value: Value = from_str_with_options(raw, opts)
        .map_err(|_| "Invalid YAML: check indentation, duplicate keys, aliases and limits")?;
    let mut output = Fields::new();
    flatten(value, "", &mut output)?;
    Ok(output)
}

fn flatten(value: Value, root: &str, out: &mut Fields) -> Result<()> {
    let Value::Object(map) = value else {
        return Err(VALUE);
    };
    let mut names = BTreeSet::new();
    for (name, value) in map {
        let local = name.to_ascii_lowercase();
        if !names.insert(local.clone()) {
            return Err(DUPLICATE);
        }
        let key = format!("{root}{local}");
        if KEYS.lines().any(|k| k == key) {
            let from_file = super::file_reference(&value).is_some();
            if key == "service.rootpath" && !value.is_string() {
                return Err(VALUE);
            }
            if key != "auth.openid.providers"
                && !(key == "cors.origins" && value.is_array())
                && !from_file
                && (value.is_array() || value.is_object() || value.is_null())
            {
                return Err(VALUE);
            }
            if (key.ends_with("password")
                || key.ends_with("dsn")
                || key.ends_with("proxyurl")
                || key.starts_with("database.ssl")
                || key == "auth.ldap.ca_pem"
                || key == "files.s3.accesskey"
                || key == "files.s3.secretkey"
                || key.ends_with("secret")
                || key.ends_with("accesstoken")
                || key == "license.key")
                && !value.is_string()
                && !from_file
            {
                return Err("Quote credentials as text or use a file reference");
            }
            if out.insert(key, value).is_some() {
                return Err(DUPLICATE);
            }
            continue;
        }
        // Also handle e.g. "database.password.file" as one key.
        if let Some(field) = key
            .strip_suffix(".file")
            .filter(|field| KEYS.lines().any(|k| k == *field))
        {
            if field == "service.rootpath" || !value.is_string() {
                return Err(VALUE);
            }
            if out
                .insert(field.to_owned(), serde_json::json!({"file":value}))
                .is_some()
            {
                return Err(DUPLICATE);
            }
            continue;
        }
        let prefix = format!("{key}.");
        if !KEYS.lines().any(|k| k.starts_with(&prefix)) {
            return Err("Unknown or unsupported YAML setting. See docs/rewrite/CONFIG.csv");
        }
        flatten(value, &prefix, out)?;
    }
    Ok(())
}
