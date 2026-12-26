//! One independent .81-compatible delta-v1 baseline per GET. Emit changes
//! only within the public projection. Never diff private checkpoints.
use super::*;

pub(super) fn accepts(accept: &str) -> bool {
    accept.split(',').any(|part| {
        let mut words = part.split(';').map(str::trim);
        words
            .next()
            .is_some_and(|s| s.eq_ignore_ascii_case("text/event-stream"))
            && words.any(|w| {
                w.split_once('=').is_some_and(|(key, value)| {
                    key.trim().eq_ignore_ascii_case("vikunja-events")
                        && matches!(value.trim(), "delta-v1" | "\"delta-v1\"")
                })
            })
    })
}

pub(super) fn frame(
    delta: bool,
    revision: u64,
    previous: &Value,
    value: &Value,
) -> (&'static str, Value) {
    if !delta {
        return ("activity", value.clone());
    }
    if revision > 1 {
        let mut ops = Vec::new();
        if diff(previous, value, &mut vec![], &mut ops) && !ops.is_empty() {
            return (
                "delta",
                json!({"revision":revision,"base":revision-1,"patch":ops}),
            );
        }
    }
    ("snapshot", json!({"revision":revision,"snapshot":value}))
}

// A compact stream does not require inventing a second wire format. Bound
// patch complexity for replacements, and fall back to a snapshot on unusual
// structures or keys the legacy browser refuses to apply.
fn diff(previous: &Value, value: &Value, path: &mut Vec<String>, ops: &mut Vec<Value>) -> bool {
    if previous == value {
        return true;
    }
    if path.len() > 18 || ops.len() >= 96 {
        return false;
    }
    match (previous, value) {
        (Value::Object(a), Value::Object(b)) => {
            for key in a.keys().filter(|k| !b.contains_key(*k)) {
                if forbidden(key) || ops.len() >= 96 {
                    return false;
                }
                path.push(key.clone());
                ops.push(json!({"op":"remove","path":path,"value":null}));
                path.pop();
            }
            for (key, next) in b {
                if forbidden(key) || ops.len() >= 96 {
                    return false;
                }
                path.push(key.clone());
                if let Some(old) = a.get(key) {
                    if !diff(old, next, path, ops) {
                        return false;
                    }
                } else {
                    ops.push(json!({"op":"set","path":path,"value":next}))
                }
                path.pop();
            }
        }
        (Value::Array(a), Value::Array(b)) if b.len() >= a.len() => {
            for (i, next) in b.iter().enumerate() {
                if ops.len() >= 96 {
                    return false;
                }
                path.push(i.to_string());
                if let Some(old) = a.get(i) {
                    if !diff(old, next, path, ops) {
                        return false;
                    }
                } else {
                    ops.push(json!({"op":"set","path":path,"value":next}));
                }
                path.pop();
            }
        }
        (Value::String(a), Value::String(b)) if b.starts_with(a) => {
            ops.push(json!({"op":"append","path":path,"value":&b[a.len()..]}));
        }
        _ => ops.push(json!({"op":"set","path":path,"value":value})),
    }
    true
}
fn forbidden(key: &str) -> bool {
    matches!(key, "__proto__" | "prototype" | "constructor")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_legacy_frames() {
        assert!(!accepts("application/json; vikunja-events=delta-v1"));
        assert!(accepts("text/event-stream; vikunja-events=\"delta-v1\""));
        let a = json!({"turn":{"obsolete":true,"result":{"reply":"刚刚","steps":[{"text":"x".repeat(40960)}]}}});
        let mut b = a.clone();
        b["turn"]["result"]["reply"] = "刚刚传来的图".into();
        b["turn"]["result"]["steps"]
            .as_array_mut()
            .unwrap()
            .push(json!({"text":"end"}));
        b["turn"].as_object_mut().unwrap().remove("obsolete");
        let (name, v) = frame(true, 2, &a, &b);
        assert_eq!(name, "delta");
        assert_eq!(v["base"], 1);
        assert_eq!(v["patch"][0]["op"], "remove");
        assert_eq!(
            v["patch"][1],
            json!({"op":"append","path":["turn","result","reply"],"value":"传来的图"})
        );
        assert_eq!(v["patch"][2]["path"][3], "1");
        assert!(v.to_string().len() < 350);
        assert_eq!(frame(true, 1, &a, &b).0, "snapshot");
        assert_eq!(frame(false, 2, &a, &b).0, "activity");
        b["turn"]["__proto__"] = 42.into();
        assert_eq!(frame(true, 2, &a, &b).0, "snapshot")
    }
}
