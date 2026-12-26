//! Remote schemas are not allowed to perform network or file access. Deny
//! cycles and put a cost ceiling on reference expansion before compiling.
use super::*;
use std::sync::Arc;
use std::sync::LazyLock;
use tokio::sync::Semaphore;
static CHECKS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(2)));
fn size(root: &Value, v: &Value, schema: bool, depth: usize, fuel: &mut usize) -> Result<()> {
    if depth > 24 || *fuel == 0 {
        return Err(Failure::Oversize);
    }
    *fuel -= 1;
    match v {
        Value::Array(a) => {
            for item in a {
                size(root, item, schema, depth + 1, fuel)?
            }
        }
        Value::Object(o) => {
            for (k, field) in o {
                if schema {
                    match k.as_str() {
                        "$dynamicRef" | "$recursiveRef" | "$id" | "$anchor" | "$dynamicAnchor" => {
                            return Err(Failure::Invalid);
                        }
                        "$ref" => {
                            let pointer = field
                                .as_str()
                                .and_then(|s| s.strip_prefix('#'))
                                .filter(|p| {
                                    p.starts_with('/') && p.len() <= 1024 && !p.contains('%')
                                })
                                .ok_or(Failure::Invalid)?;
                            size(
                                root,
                                root.pointer(pointer).ok_or(Failure::Invalid)?,
                                true,
                                depth + 1,
                                fuel,
                            )?;
                        }
                        "pattern" if field.as_str().is_some_and(|s| s.len() > 512) => {
                            return Err(Failure::Invalid);
                        }
                        "patternProperties"
                            if field.as_object().is_some_and(|m| {
                                m.len() > 16 || m.keys().any(|key| key.len() > 512)
                            }) =>
                        {
                            return Err(Failure::Invalid);
                        }
                        _ => (),
                    }
                }
                size(root, field, schema, depth + 1, fuel)?
            }
        }
        Value::Number(n)
            if n.as_f64()
                .is_none_or(|v| v.abs() >= 9_007_199_254_740_992.0) =>
        {
            return Err(Failure::Invalid);
        }
        _ => (),
    }
    Ok(())
}
pub async fn validate(schema: &Value, arguments: &Value) -> Result<()> {
    if schema["type"] != "object"
        || schema.to_string().len() > 65536
        || !arguments.is_object()
        || arguments.to_string().len() > 64000
    {
        return Err(Failure::Invalid);
    }
    let permit = CHECKS
        .clone()
        .try_acquire_owned()
        .map_err(|_| Failure::Unavailable)?;
    let mut budget = 2048;
    size(schema, schema, true, 0, &mut budget)?;
    let mut other = 4096;
    size(arguments, arguments, false, 0, &mut other)?;
    if (2048 - budget) * (4096 - other) > 1_000_000 {
        return Err(Failure::Oversize);
    }
    let schema = schema.clone();
    let arguments = arguments.clone();
    tokio::task::spawn_blocking(move || {
        let _guard = permit;
        let patterns = jsonschema::PatternOptions::regex()
            .size_limit(128 * 1024)
            .dfa_size_limit(128 * 1024);
        let validator = jsonschema::options()
            .offline()
            .with_pattern_options(patterns)
            .build(&schema)
            .map_err(|_| Failure::Invalid)?;
        if !validator.is_valid(&arguments) {
            return Err(Failure::Invalid);
        }
        Ok(())
    })
    .await
    .map_err(|_| Failure::Invalid)?
}

#[tokio::test]
async fn rejects_unsafe_or_unbounded_schemas() {
    let valid = json!({"type":"object","$defs":{"id":{"type":"integer","minimum":1}},"properties":{"id":{"$ref":"#/$defs/id"}},"additionalProperties":false,"required":["id"]});
    validate(&valid, &json!({"id":4})).await.unwrap();
    for invalid in [
        json!({"id":"4"}),
        json!({"id":0}),
        json!({}),
        json!({"id":9_007_199_254_740_993_u64}),
        json!({"id":4,"extra":false}),
    ] {
        assert!(validate(&valid, &invalid).await.is_err())
    }
    for reference in [
        "https://test.invalid/x",
        "file:///tmp/never",
        "urn:no",
        "#/properties/id",
    ] {
        let remote = json!({"type":"object","properties":{"id":{"$ref":reference}}});
        assert!(validate(&remote, &json!({"id":4})).await.is_err())
    }
    assert!(
        validate(
            &json!({"type":"object","properties":{"id":{"pattern":"(?=abc)"}}}),
            &json!({"id":"abc"})
        )
        .await
        .is_err()
    )
}
