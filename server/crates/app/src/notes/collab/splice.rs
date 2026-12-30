//! Browser offsets are UTF-16 code units. Walk the article exactly once,
//! rejecting offsets inside a surrogate pair, beyond EOF or out of order.
use super::*;
use serde::Serialize;

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Splice {
    from: usize,
    to: usize,
    insert: String,
}

fn span<'a>(input: &mut &'a str, units: &mut usize, until: usize) -> Result<&'a str> {
    let bad = || invalid("note_invalid_range");
    let mut remaining = until.checked_sub(*units).ok_or_else(bad)?;
    let mut bytes = 0;
    for c in input.chars() {
        if remaining == 0 {
            break;
        }
        remaining = remaining.checked_sub(c.len_utf16()).ok_or_else(bad)?;
        bytes += c.len_utf8();
    }
    if remaining != 0 {
        return Err(bad());
    }
    let (slice, tail) = input.split_at(bytes);
    *input = tail;
    *units = until;
    Ok(slice)
}

#[derive(Default)]
struct Count {
    chars: usize,
    preview: String,
    used: usize,
}

impl Count {
    fn push(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.chars += text.chars().count();
        if self.used >= 180 {
            return;
        }
        if self.used > 0 {
            self.preview.push('…');
            self.used += 1;
        }
        let sample = text.chars().take(180 - self.used);
        self.used += sample.clone().count();
        self.preview.extend(sample);
    }
}

pub(super) fn apply(original: &str, changes: &[Splice]) -> Result<(String, Value)> {
    if changes.len() > 4096 {
        return Err(invalid("note_invalid_range"));
    }
    let mut added = Count::default();
    let mut removed = Count::default();
    let mut source = original;
    let mut position = 0;
    let mut body = String::with_capacity(original.len());
    for change in changes {
        body.push_str(span(&mut source, &mut position, change.from)?);
        removed.push(span(&mut source, &mut position, change.to)?);
        if body.len() + change.insert.len() > ARTICLE || change.insert.contains('\0') {
            return Err(invalid("note_invalid_content"));
        }
        body.push_str(&change.insert);
        added.push(&change.insert);
    }
    if body.len() + source.len() > ARTICLE {
        return Err(invalid("note_invalid_content"));
    }
    body.push_str(source);
    let mut details = json!({"added":added.chars,"removed":removed.chars});
    if added.chars > 0 {
        details["after"] = added.preview.into();
    }
    if removed.chars > 0 {
        details["before"] = removed.preview.into();
    }
    Ok((body, details))
}

/// Legacy full saves and assistant writes must enter the same revision stream.
pub(super) fn difference(a: &str, b: &str) -> Vec<Splice> {
    if a == b {
        return vec![];
    }
    let mut bytes = 0;
    let mut from = 0;
    for (old, new) in a.chars().zip(b.chars()) {
        if old != new {
            break;
        }
        bytes += old.len_utf8();
        from += old.len_utf16();
    }
    let mut suffix = 0;
    for (old, new) in a[bytes..].chars().rev().zip(b[bytes..].chars().rev()) {
        if old != new {
            break;
        }
        suffix += old.len_utf8();
    }
    let to = from + a[bytes..a.len() - suffix].encode_utf16().count();
    vec![Splice {
        from,
        to,
        insert: b[bytes..b.len() - suffix].to_owned(),
    }]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unicode_roundtrip_and_scalar_counts() {
        let cases = [
            "",
            "012",
            "🌟a🌟",
            "🌟b🌟",
            "x\n笔记",
            "a🪐b",
            "a🌞b",
            "🌟🌟",
            "a\u{301}",
        ];
        for a in cases {
            for b in cases {
                assert_eq!(apply(a, &difference(a, b)).unwrap().0, b);
            }
        }
        let (body, info) = apply(
            "a🌠bc",
            &[
                Splice {
                    from: 1,
                    to: 3,
                    insert: "早".into(),
                },
                Splice {
                    from: 4,
                    to: 4,
                    insert: "🎆".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(body, "a早b🎆c");
        assert_eq!(info["removed"], 1);
        assert_eq!(info["added"], 2);
    }
    #[test]
    fn reject_invalid_or_overlapping_ranges() {
        let edit = |from, to| Splice {
            from,
            to,
            insert: "".into(),
        };
        for list in [
            vec![edit(1, 1)],
            vec![edit(0, 1)],
            vec![edit(5, 5)],
            vec![edit(2, 0)],
            vec![edit(0, 3), edit(2, 3)],
        ] {
            assert!(apply("🌟x", &list).is_err());
        }
    }
}
