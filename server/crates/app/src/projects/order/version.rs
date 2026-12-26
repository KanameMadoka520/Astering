//! Reproduce .81's order_version across rolling upgrades. Field order, Go's
//! JSON float representation, absent Done and HTML escaping affect the bytes.
use super::*;
use sha2::{Digest, Sha256};
use std::fmt::Write;

pub(super) fn stamp(s: &Snapshot, kind: i32, mode: i32, filter: &Value) -> Result<String> {
    let original: Option<super::super::layouts::Collection> =
        serde_json::from_value(filter.clone()).map_err(|_| invalid())?;
    let encoded = serde_json::to_string(&original)
        .map_err(|_| invalid())?
        .replace('&', "\\u0026")
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    let mut sha = Sha256::new();
    // .81 marshals the version state by value. Its enum MarshalJSON
    // methods have pointer receivers, so this state uses integer enums.
    let mut buf = format!(
        r#"{{"Scope":{{"project_id":{},"view_id":{},"bucket_id":{}}},"ViewKind":{},"Mode":{},"Filter":{},"Rows":["#,
        s.p.0, s.v.0, s.bucket, kind, mode, encoded
    );
    let include_done = filter["filter"].as_str().is_some_and(|s| !s.is_empty());
    for (n, row) in s.records.iter().enumerate() {
        if n > 0 {
            buf.push(',')
        }
        let done = match row.done.filter(|_| include_done) {
            Some(true) => "true",
            Some(false) => "false",
            None => "null",
        };
        write!(
            &mut buf,
            r#"{{"ID":{},"ProjectID":{},"Done":{},"Position":"#,
            row.id, s.p.0, done
        )
        .map_err(|_| invalid())?;
        let f = row.position();
        if f.abs() >= 1e21 || f != 0. && f.abs() < 1e-6 {
            let e = format!("{f:e}");
            buf.push_str(&if e.contains("e-") {
                e
            } else {
                e.replace('e', "e+")
            });
        } else {
            write!(&mut buf, "{f}").map_err(|_| invalid())?;
        }
        write!(
            &mut buf,
            r#","HasPosition":{},"BucketID":{}}}"#,
            row.pos.is_some(),
            row.bucket
        )
        .map_err(|_| invalid())?;
        if buf.len() > 16384 {
            sha.update(buf.as_bytes());
            buf.clear()
        }
    }
    buf.push_str("]}");
    sha.update(buf.as_bytes());
    Ok(format!("{:x}", sha.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_list_state() {
        let records = (1..=12)
            .map(|id| Record {
                id: id + 1,
                done: Some(id % 3 == 0),
                pos: Some((id * 65536) as f64),
                bucket: 0,
            })
            .collect();
        let data = Snapshot {
            records,
            kind: "list",
            version: String::new(),
            visible: Vec::new(),
            p: ProjectId(9),
            v: ViewId(61),
            bucket: 0,
        };
        let filter = json!({"s":"","sort_by":null,"order_by":null,"filter":"done = false","filter_include_nulls":false});
        assert_eq!(
            stamp(&data, 0, 0, &filter).unwrap(),
            "e83534aa5148324ea5780f8f40736cfa636041bc52a9c46b5c2b672d57b71e50"
        );
    }
}
