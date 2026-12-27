//! Normalize a bounded, data-only subset of the .81 shorthand grammar.
//! Build a merge document for dotted keys and groups. Indexed assignments
//! compile to normal JSON Patch, so no client index ever sizes a Vec.
//! No expressions, file loads, wildcards or query evaluation.
use super::{MAX_EDITS, Rejection, Result};
use serde_json::{Value, json};

const DEPTH: usize = 32;

pub(super) fn parse(text: &str) -> Result<Value> {
    let mut input = Reader {
        text: text.trim(),
        budget: MAX_EDITS,
    };
    if !input.eat('{') {
        return Err(Rejection::invalid());
    }
    let mut fields = json!({});
    let mut indexed = Vec::new();
    if input.eat('}') {
        if !input.text.is_empty() {
            return Err(Rejection::invalid());
        }
        return Ok(fields);
    }
    loop {
        let keys = input.keys(DEPTH)?;
        let index = input.index()?;
        input.delimiter()?;
        if let Some((verb, item)) = index {
            let path = format!("/{}/{}", keys.join("/"), item);
            if input.undefined() {
                if verb == "add" {
                    return Err(Rejection::invalid());
                }
                indexed.push(json!({"op":"remove","path":path}));
            } else {
                let value = input.value(DEPTH - keys.len())?;
                indexed.push(json!({"op":verb,"path":path,"value":value}));
            }
        } else {
            let value = if input.undefined() {
                Value::Null
            } else {
                input.value(DEPTH - keys.len())?
            };
            assign(&mut fields, keys, value)?;
        }
        if input.eat('}') {
            break;
        }
        if !input.eat(',') {
            return Err(Rejection::invalid());
        }
    }
    if !input.text.is_empty() {
        return Err(Rejection::invalid());
    }
    if indexed.is_empty() {
        return Ok(fields);
    }
    // A parent assignment and a subscript on the same parent are ambiguous
    // without an existing document. Reject instead of reordering those edits.
    for (name, value) in fields.as_object().unwrap() {
        if value.is_object()
            || indexed
                .iter()
                .any(|op| op["path"].as_str().and_then(|s| s.split('/').nth(1)) == Some(name))
        {
            return Err(Rejection::invalid());
        }
        let path = format!("/{name}");
        indexed.push(if value.is_null() {
            json!({"op":"remove","path":path})
        } else {
            json!({"op":"add","path":path,"value":value})
        });
    }
    Ok(Value::Array(indexed))
}

fn assign(target: &mut Value, mut path: Vec<String>, value: Value) -> Result<()> {
    let key = path.pop().ok_or_else(Rejection::invalid)?;
    let mut slot = target;
    for name in path {
        let map = slot.as_object_mut().ok_or_else(Rejection::invalid)?;
        slot = map.entry(name).or_insert_with(|| json!({}));
    }
    let map = slot.as_object_mut().ok_or_else(Rejection::invalid)?;
    if map.insert(key, value).is_some() {
        return Err(Rejection::invalid());
    }
    Ok(())
}

struct Reader<'a> {
    text: &'a str,
    budget: usize,
}
impl Reader<'_> {
    fn eat(&mut self, c: char) -> bool {
        if let Some(rest) = self.text.strip_prefix(c) {
            self.text = rest.trim_start();
            return true;
        }
        false
    }
    fn quoted(&mut self) -> Result<String> {
        let mut stream = serde_json::Deserializer::from_str(self.text).into_iter::<String>();
        let value = stream
            .next()
            .and_then(|v| v.ok())
            .ok_or_else(Rejection::invalid)?;
        self.text = self.text[stream.byte_offset()..].trim_start();
        Ok(value)
    }
    fn undefined(&mut self) -> bool {
        if let Some(rest) = self.text.strip_prefix("undefined")
            && rest.trim_start().starts_with([',', '}'])
        {
            self.text = rest.trim_start();
            return true;
        }
        false
    }
    fn delimiter(&mut self) -> Result<()> {
        if self.eat(':') || self.text.starts_with('{') {
            Ok(())
        } else {
            Err(Rejection::invalid())
        }
    }
    fn keys(&mut self, depth: usize) -> Result<Vec<String>> {
        let mut parts = Vec::new();
        loop {
            if parts.len() >= depth || self.budget == 0 {
                return Err(Rejection::invalid());
            }
            self.budget -= 1;
            let name = if self.text.starts_with('"') {
                self.quoted()?
            } else {
                let end = self
                    .text
                    .bytes()
                    .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                    .count();
                let (name, rest) = self.text.split_at(end);
                self.text = rest.trim_start();
                name.to_string()
            };
            if name.is_empty() || name.len() > 256 || name.contains(['/', '~', '\0']) {
                return Err(Rejection::invalid());
            }
            parts.push(name);
            if !self.eat('.') {
                return Ok(parts);
            }
        }
    }
    fn index(&mut self) -> Result<Option<(&'static str, String)>> {
        if !self.eat('[') {
            return Ok(None);
        }
        if self.eat(']') {
            return Ok(Some(("add", "-".into())));
        }
        let op = if self.eat('^') { "add" } else { "replace" };
        let (digits, rest) = self.text.split_once(']').ok_or_else(Rejection::invalid)?;
        let number = digits
            .trim()
            .parse::<u32>()
            .map_err(|_| Rejection::invalid())?;
        self.text = rest.trim_start();
        Ok(Some((op, number.to_string())))
    }
    fn value(&mut self, depth: usize) -> Result<Value> {
        if depth == 0 {
            return Err(Rejection::invalid());
        }
        if self.text.starts_with('"') {
            return self.quoted().map(Value::String);
        }
        if self.eat('{') {
            let mut fields = json!({});
            if self.eat('}') {
                return Ok(fields);
            }
            loop {
                let path = self.keys(depth)?;
                self.delimiter()?;
                let value = if self.undefined() {
                    Value::Null
                } else {
                    self.value(depth - path.len())?
                };
                assign(&mut fields, path, value)?;
                if self.eat('}') {
                    return Ok(fields);
                }
                if !self.eat(',') {
                    return Err(Rejection::invalid());
                }
            }
        }
        if self.eat('[') {
            let mut items = Vec::new();
            if self.eat(']') {
                return Ok(Value::Array(items));
            }
            loop {
                if self.budget == 0 {
                    return Err(Rejection::invalid());
                }
                self.budget -= 1;
                items.push(self.value(depth - 1)?);
                if self.eat(']') {
                    return Ok(Value::Array(items));
                }
                if !self.eat(',') {
                    return Err(Rejection::invalid());
                }
            }
        }
        let end = self.text.find([',', '}', ']']).unwrap_or(self.text.len());
        let token = self.text[..end].trim();
        if token.is_empty()
            || token.contains(['{', '[', '"', '\\'])
            || token.starts_with(['@', '^', '%'])
        {
            return Err(Rejection::invalid());
        }
        self.text = &self.text[end..];
        Ok(serde_json::from_str(token).unwrap_or_else(|_| Value::String(token.to_string())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nested_and_indices() {
        assert_eq!(
            parse("{a.b{c: undefined, d: \"undefined\"}}").unwrap(),
            json!({"a":{"b":{"c":null,"d":"undefined"}}})
        );
        assert_eq!(
            parse("{a.b{c:2},a.d: [true,空]}").unwrap(),
            json!({"a":{"b":{"c":2},"d":[true,"空"]}})
        );
        let input = parse("{tags[^0]: 一, tags[]: 三, tags[1]: 二, tags[0]: undefined}").unwrap();
        let mut base = json!({"tags":["first"]});
        let patch: json_patch::Patch = serde_json::from_value(input).unwrap();
        json_patch::patch(&mut base, &patch).unwrap();
        assert_eq!(base, json!({"tags":["二","三"]}))
    }
    #[test]
    fn no_expansion_or_io() {
        for raw in [
            "{x:@path}",
            "{x:^y}",
            "{x:1,x.z:2}",
            "{x:1,x[]:2}",
            "{a[*]:3}",
            "{x:[1,]}",
            "{x:{y:}}",
            "{x[]: undefined}",
        ] {
            assert!(parse(raw).is_err(), "{raw}")
        }
        assert!(parse(&format!("{{{}x:1}}", "x.".repeat(80))).is_err());
    }
}
