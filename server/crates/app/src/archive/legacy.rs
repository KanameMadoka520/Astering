//! Read a single .81 table JSON array incrementally. Legacy xorm marshaled
//! several JSON/decimal database values as base64 byte slices.
use super::*;
use astering_records::{Field, Kind, cell, encode};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::io::{BufRead, BufReader};

fn convert(table: &str, field: &Field, value: Value) -> Outcome<Option<String>> {
    let raw = match value {
        Value::Null => None,
        Value::String(s) if field.kind == Kind::Bytes => {
            let binary = STANDARD.decode(s).map_err(|_| INVALID)?;
            Some(hex::encode(binary))
        }
        Value::String(s) if field.kind == Kind::Float && s.parse::<f64>().is_err() => {
            Some(String::from_utf8(STANDARD.decode(s).map_err(|_| INVALID)?).map_err(|_| INVALID)?)
        }
        Value::String(s)
            if matches!(
                (table, field.name),
                ("api_tokens", "permissions")
                    | ("notifications", "notification")
                    | ("project_views", "filter" | "bucket_configuration")
                    | ("saved_filters", "filters")
                    | ("users", "frontend_settings" | "extra_settings_links")
                    | ("compass_entries", "tags")
                    | ("webhooks", "events")
            ) =>
        {
            if serde_json::from_str::<Value>(&s).is_ok() {
                Some(s)
            } else {
                let decoded = String::from_utf8(STANDARD.decode(s).map_err(|_| INVALID)?)
                    .map_err(|_| INVALID)?;
                serde_json::from_str::<Value>(&decoded)?;
                Some(decoded)
            }
        }
        Value::String(s) => Some(s),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(v) => Some(v.to_string()),
        _ => return Err(INVALID),
    };
    cell(field, raw).map_err(|e| Failure(e.0))
}

fn delimiter(input: &mut impl BufRead) -> Outcome<Option<u8>> {
    loop {
        let Some(&v) = input.fill_buf()?.first() else {
            return Ok(None);
        };
        if !v.is_ascii_whitespace() {
            return Ok(Some(v));
        }
        input.consume(1);
    }
}

pub(super) async fn ingest(
    db: &mut PgConnection,
    table: &str,
    fields: &Table,
    input: impl Read,
) -> Outcome<()> {
    let mut input = BufReader::new(input);
    if delimiter(&mut input)? != Some(b'[') {
        return Err(INVALID);
    }
    input.consume(1);
    let columns = fields
        .iter()
        .map(|f| format!("\"{}\"", f.name))
        .collect::<Vec<_>>()
        .join(",");
    let mut sink = db
        .copy_in_raw(&format!(
            "COPY public.\"{table}\"({columns}) FROM STDIN WITH (FORMAT text, ENCODING 'UTF8')"
        ))
        .await?;
    let mut buf = Vec::with_capacity(128 * 1024);
    let mut count = 0u64;
    let result: Outcome<()> = async {
        while delimiter(&mut input)? != Some(b']') {
            if count != 0 {
                if delimiter(&mut input)? != Some(b',') {
                    return Err(INVALID);
                }
                input.consume(1);
            }
            if delimiter(&mut input)? != Some(b'{') {
                return Err(INVALID);
            }
            let mut reader =
                serde_json::Deserializer::from_reader((&mut input).take(64 * 1024 * 1024));
            let mut record = BTreeMap::<String, Value>::deserialize(&mut reader)?;
            if record.len() != fields.len() {
                return Err(INVALID);
            }
            let row = fields
                .iter()
                .map(|f| convert(table, f, record.remove(f.name).ok_or(INVALID)?))
                .collect::<Outcome<_>>()?;
            encode(&mut buf, &row);
            count += 1;
            if buf.len() >= 128 * 1024 {
                sink.send(&buf[..]).await?;
                buf.clear()
            }
        }
        input.consume(1);
        if delimiter(&mut input)?.is_some() {
            return Err(INVALID);
        }
        if !buf.is_empty() {
            sink.send(&buf[..]).await?;
        }
        Ok(())
    }
    .await;
    if let Err(e) = result {
        let _ = sink.abort("invalid .81 input").await;
        return Err(e);
    }
    if sink.finish().await? != count {
        return Err(INVALID);
    }
    Ok(())
}
