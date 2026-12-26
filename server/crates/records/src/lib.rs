//! Only identifiers compiled from the .81 schema enter SQL. No source DDL,
//! expression, filename, or identifier is copied into a destination statement.
#![forbid(unsafe_code)]
#[derive(Debug)]
pub struct Issue(pub &'static str);
pub type Result<T> = std::result::Result<T, Issue>;
use chrono::{DateTime, NaiveDate, NaiveDateTime};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub const COLUMNS: &str = include_str!("../../../migrations/base/columns.txt");
pub const MIGRATIONS: &str = include_str!("../../../migrations/base/ids.txt");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Text,
    Int,
    Bool,
    Float,
    Date,
    Time,
    Bytes,
}

#[derive(Debug)]
pub struct Field {
    pub name: &'static str,
    pub kind: Kind,
    pub required: bool,
    pub serial: bool,
}

pub type Table = Vec<Field>;
pub type Catalog = BTreeMap<&'static str, Table>;
pub type Row = Vec<Option<String>>;

pub fn catalog() -> Catalog {
    let mut schema: Catalog = BTreeMap::new();
    for line in COLUMNS.lines() {
        let mut parts = line.splitn(5, '|');
        let mut next = || parts.next().expect("fixed schema");
        let (table, name, tpe, required, default) = (next(), next(), next(), next(), next());
        let kind = match tpe {
            "bigint" | "integer" => Kind::Int,
            "boolean" => Kind::Bool,
            "double precision" => Kind::Float,
            "date" => Kind::Date,
            "bytea" => Kind::Bytes,
            "text" | "json" => Kind::Text,
            t if t.starts_with("character varying(") => Kind::Text,
            t if t.starts_with("timestamp") => Kind::Time,
            _ => panic!("unrecognized .81 schema type"),
        };
        let serial = default.starts_with("nextval(");
        assert!(
            !serial || (name == "id" && default == format!("nextval('{table}_id_seq'::regclass)"))
        );
        assert!([name, table].into_iter().all(|n| {
            !n.is_empty()
                && n.bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
        }));
        schema.entry(table).or_default().push(Field {
            name,
            kind,
            required: required == "true",
            serial,
        });
    }
    schema
}

fn timestamp(value: &str) -> Result<NaiveDateTime> {
    if matches!(
        value,
        "0000-00-00 00:00:00" | "0000-00-00 00:00:00.000" | "0000-00-00 00:00:00.000000"
    ) {
        return Ok(NaiveDate::from_ymd_opt(1, 1, 1)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap());
    }
    if let Ok(t) = DateTime::parse_from_rfc3339(value) {
        return Ok(t.naive_utc());
    }
    if let Ok(t) = NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S%.f") {
        return Ok(t);
    }
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .ok()
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .ok_or(Issue("invalid date or time"))
}

pub fn cell(field: &Field, value: Option<String>) -> Result<Option<String>> {
    let Some(value) = value else {
        return if field.required {
            Err(Issue("required column is null"))
        } else {
            Ok(None)
        };
    };
    if value.contains('\0') {
        return Err(Issue("text contains a zero byte"));
    }
    let normalized = match field.kind {
        Kind::Text => value,
        Kind::Int => value
            .parse::<i64>()
            .map_err(|_| Issue("invalid integer"))?
            .to_string(),
        Kind::Bool => match value.as_str() {
            "1" | "true" | "t" => "true".into(),
            "0" | "false" | "f" => "false".into(),
            _ => return Err(Issue("invalid boolean")),
        },
        Kind::Float => {
            let n = value.parse::<f64>().map_err(|_| Issue("invalid number"))?;
            if !n.is_finite() {
                return Err(Issue("non-finite decimal"));
            }
            n.to_string()
        }
        Kind::Date | Kind::Time => {
            let t = timestamp(&value)?;
            if field.kind == Kind::Date {
                if t.time() != chrono::NaiveTime::MIN {
                    return Err(Issue("time would be lost in a date column"));
                }
                t.date().to_string()
            } else {
                if !t.and_utc().timestamp_subsec_nanos().is_multiple_of(1000) {
                    return Err(Issue("timestamp precision exceeds PostgreSQL"));
                }
                t.format("%Y-%m-%d %H:%M:%S%.6f").to_string()
            }
        }
        Kind::Bytes => {
            if value.len() % 2 != 0 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(Issue("invalid binary encoding"));
            }
            format!("\\x{}", value.to_ascii_lowercase())
        }
    };
    Ok(Some(normalized))
}

// COPY text escapes are distinct from literal SQL escaping. In particular,
// "\N" in a user's note must round-trip as text rather than SQL NULL.
pub fn encode(buf: &mut Vec<u8>, row: &Row) {
    for (i, col) in row.iter().enumerate() {
        if i != 0 {
            buf.push(b'\t')
        }
        if let Some(value) = col {
            for b in value.bytes() {
                match b {
                    b'\\' => buf.extend_from_slice(b"\\\\"),
                    b'\n' => buf.extend_from_slice(b"\\n"),
                    b'\r' => buf.extend_from_slice(b"\\r"),
                    b'\t' => buf.extend_from_slice(b"\\t"),
                    _ => buf.push(b),
                }
            }
        } else {
            buf.extend_from_slice(b"\\N")
        }
    }
    buf.push(b'\n');
}

// Compare typed values instead of row order, including multiplicity. There
// are tables without primary keys. Do not retain or print any row hashes.
#[derive(Default, PartialEq, Eq)]
pub struct Checksum {
    pub count: u64,
    sum: [u64; 4],
}
impl Checksum {
    pub fn add(&mut self, values: &Row) {
        let mut hash = Sha256::new();
        for cell in values {
            match cell {
                None => hash.update(u64::MAX.to_be_bytes()),
                Some(s) => {
                    hash.update((s.len() as u64).to_be_bytes());
                    hash.update(s.as_bytes())
                }
            }
        }
        for (sum, bytes) in self.sum.iter_mut().zip(hash.finalize().as_chunks::<8>().0) {
            *sum = sum.wrapping_add(u64::from_be_bytes(*bytes));
        }
        self.count += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_baseline() {
        let c = catalog();
        assert_eq!(c.len(), 68);
        assert_eq!(c.values().map(Vec::len).sum::<usize>(), 553);
        assert_eq!(c.values().flatten().filter(|f| f.serial).count(), 52)
    }
    #[test]
    fn copy_does_not_confuse_text_and_control_sequences() {
        let mut output = vec![];
        encode(
            &mut output,
            &vec![
                Some("\\N".into()),
                None,
                Some("\r\n\t\\.".into()),
                Some("".into()),
            ],
        );
        assert_eq!(output, b"\\\\N\t\\N\t\\r\\n\\t\\\\.\t\n");
    }
    #[test]
    fn normalize_only_unambiguous_values() {
        let f = Field {
            name: "date",
            kind: Kind::Time,
            required: true,
            serial: false,
        };
        let convert = |s: &str| cell(&f, Some(s.into())).map(Option::unwrap);
        assert_eq!(
            convert("2024-02-29T04:05:06.010+08:00").unwrap(),
            "2024-02-28 20:05:06.010000"
        );
        assert_eq!(
            convert("0000-00-00 00:00:00").unwrap(),
            "0001-01-01 00:00:00.000000"
        );
        assert!(convert("2024-02-29 12:00:00.0000003").is_err());
        assert!(convert("2024-04-31").is_err());
        assert!(cell(&f, None).is_err());
    }
}
