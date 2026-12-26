//! Preserve provider order without exposing unfinished speech as a command.
//! Counts UTF-8 bytes including separators incrementally, like the .81 sink.
use super::{BTreeMap, SpeechDelta, StreamResult};

const IDS: usize = 2048;
const BYTES: usize = 64 * 1024;

#[derive(Default)]
pub(super) struct Transcript {
    positions: BTreeMap<String, usize>,
    lines: Vec<(bool, String)>,
    bytes: usize,
    occupied: usize,
}
impl Transcript {
    pub fn update(&mut self, delta: &SpeechDelta) -> StreamResult<bool> {
        let index = self.positions.get(&delta.id).copied();
        let previous = match index {
            Some(i) => {
                let (done, text) = &self.lines[i];
                if *done {
                    if delta.complete && *text != delta.text {
                        return Err("provider");
                    }
                    // Providers may resend a final or a late partial.
                    return Ok(false);
                }
                text.len()
            }
            None if self.lines.len() >= IDS => return Err("limit"),
            None => 0,
        };
        let bytes = self.bytes - previous + delta.text.len();
        let occupied =
            self.occupied - usize::from(previous != 0) + usize::from(!delta.text.is_empty());
        if bytes + occupied.saturating_sub(1) > BYTES {
            return Err("limit");
        }
        let line = (delta.complete, delta.text.clone());
        if let Some(i) = index {
            self.lines[i] = line;
        } else {
            self.positions.insert(delta.id.clone(), self.lines.len());
            self.lines.push(line);
        }
        self.bytes = bytes;
        self.occupied = occupied;
        Ok(true)
    }
    pub fn text(&self) -> String {
        self.lines
            .iter()
            .filter(|(done, text)| *done && !text.is_empty())
            .map(|(_, text)| text.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn delta(id: &str, text: &str, complete: bool) -> SpeechDelta {
        SpeechDelta {
            id: id.into(),
            text: text.into(),
            complete,
            start_ms: 0,
            end_ms: 1,
            timing_estimated: false,
        }
    }
    #[test]
    fn only_confirmed_commands_survive_provider_reordering() {
        let mut t = Transcript::default();
        for d in [
            delta("first", "笔", false),
            delta("second", "摘要", true),
            delta("third", "不完整", false),
        ] {
            assert_eq!(t.update(&d), Ok(true));
        }
        assert_eq!(t.text(), "摘要");
        assert_eq!(t.update(&delta("first", "笔记", true)), Ok(true));
        assert_eq!(t.update(&delta("second", "摘要", true)), Ok(false));
        assert_eq!(t.update(&delta("second", "过期", false)), Ok(false));
        assert_eq!(t.update(&delta("second", "冲突", true)), Err("provider"));
        assert_eq!(t.text(), "笔记\n摘要");
    }
    #[test]
    fn exact_limits_with_revisions_empty_lines_and_utf8() {
        let mut t = Transcript::default();
        let full = "x".repeat(BYTES);
        assert_eq!(t.update(&delta("1", &full, false)), Ok(true));
        assert_eq!(t.update(&delta("2", "", false)), Ok(true));
        assert_eq!(t.update(&delta("3", "语", true)), Err("limit"));
        assert_eq!(t.update(&delta("1", &full[4..], true)), Ok(true));
        assert_eq!(t.update(&delta("3", "语", true)), Ok(true));
        assert_eq!(t.text().len(), BYTES);
        for id in 4..=IDS {
            assert_eq!(t.update(&delta(&id.to_string(), "", true)), Ok(true));
        }
        assert_eq!(t.update(&delta("extra", "", true)), Err("limit"));
    }
}
