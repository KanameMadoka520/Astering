//! Single-writer OpenAI PCM timeline. The demand for a commit comes either
//! from the caller (commands), explicit finish, or the note detector. A
//! disconnected producer never implicitly commits a partial command.
use super::*;
use std::collections::{HashMap, VecDeque};
const BLOCK: usize = 4800; // 100 ms of mono PCM16 at 24 kHz
const MAX_TEXT: usize = 65536;

#[derive(Default)]
struct Activity {
    floor: f64,
    last: f64,
    stable: usize,
}
impl Activity {
    fn voiced(&mut self, audio: &[u8]) -> bool {
        let (mut low, mut high) = (f64::MAX, 0f64);
        for frame in audio.chunks(BLOCK / 5) {
            let (mut sum, mut power) = (0f64, 0f64);
            for sample in frame.as_chunks::<2>().0 {
                let value = f64::from(i16::from_le_bytes(*sample));
                sum += value;
                power += value * value;
            }
            let n = (frame.len() / 2) as f64;
            let rms = (power / n - (sum / n).powi(2)).max(0.).sqrt();
            low = low.min(rms);
            high = high.max(rms);
        }
        let band = (low + high) * 0.5;
        let steady = high < low * 1.65 && band < self.last * 1.30 && self.last < band * 1.30;
        self.stable = if steady { self.stable + 1 } else { 0 };
        let noise = high < low * 1.65 && band < 1100. && (self.last == 0. || self.stable >= 3);
        self.last = band;
        let speaking = !noise && high > 12f64.max(self.floor * 1.85);
        if noise {
            self.floor += 0.65 * (band - self.floor)
        } else if !speaking || low < self.floor {
            self.floor += 0.25 * (low - self.floor)
        }
        speaking
    }
}
fn boundary(words: &str, duration: u64, quiet: u64, gap: u64) -> bool {
    if duration >= 25000 {
        return true;
    }
    if quiet < 300 {
        return false;
    }
    let text = words[words.ceil_char_boundary(words.len().saturating_sub(128))..]
        .trim()
        .to_ascii_lowercase();
    let clause = text.trim_end_matches([' ', '。', '！', '？', '.', '!', '?', '；', ';']);
    let last = clause
        .rsplit(|c: char| !c.is_ascii_alphabetic())
        .next()
        .unwrap_or("");
    let open = [
        "我想先",
        "我要先",
        "接下来",
        "然后",
        "因为",
        "所以",
        "但是",
        "不过",
        "或者",
        "以及",
        "还有",
        "比如",
        "比如说",
        "我的意思是",
        "的话",
        "就是",
        "呃",
        "嗯",
        "的",
        "把",
    ]
    .iter()
    .any(|tail| clause.ends_with(tail))
        || clause.ends_with("i mean")
        || matches!(
            last,
            "and"
                | "or"
                | "but"
                | "so"
                | "because"
                | "if"
                | "to"
                | "is"
                | "about"
                | "with"
                | "for"
                | "in"
                | "the"
                | "of"
                | "my"
                | "a"
                | "an"
                | "uh"
                | "um"
        );
    let threshold =
        if open || text.ends_with(['，', '、', '：', ',', ':', '…']) || text.ends_with("..") {
            1400
        } else if duration >= 16000 {
            300
        } else if text.ends_with(['。', '！', '？', '.', '!', '?', '；', ';']) {
            400
        } else if text.is_empty() {
            1100
        } else if duration > 8000 {
            600
        } else {
            800
        };
    quiet >= threshold + (gap * 65 / 100).min(450)
}

struct Turn {
    caption: Delta,
    item: Option<String>,
    acked: bool,
    deadline: Instant,
}
pub(super) struct Turns {
    mode: SpeechMode,
    clock: u64,
    bytes: usize,
    buffer: Vec<u8>,
    lead: Vec<u8>,
    activity: Activity,
    voice: u64,
    gap: u64,
    active: Option<Turn>,
    pending: VecDeque<Turn>,
    retired: HashMap<String, String>,
    published: String,
    total: usize,
}
impl Turns {
    pub fn new(mode: SpeechMode) -> Self {
        Self {
            mode,
            clock: 0,
            bytes: 0,
            buffer: vec![],
            lead: vec![],
            activity: Activity::default(),
            voice: 0,
            gap: 0,
            active: None,
            pending: VecDeque::new(),
            retired: HashMap::new(),
            published: String::new(),
            total: 0,
        }
    }
    pub fn deadline(&self) -> Option<Instant> {
        self.pending.front().map(|t| t.deadline)
    }
    pub fn push(&mut self, input: SpeechFrame) -> Result<Vec<Value>> {
        let mut frames = vec![];
        match input {
            SpeechFrame::Pcm(data) => {
                if self.mode == SpeechMode::Note {
                    self.buffer.extend(data);
                    while self.buffer.len() >= BLOCK {
                        let frame = self.buffer.drain(..BLOCK).collect::<Vec<_>>();
                        self.process(&frame, &mut frames)?;
                    }
                } else {
                    if self.mode == SpeechMode::Command
                        && (!self.pending.is_empty()
                            || self.retired.len() >= 60
                            || self.bytes + data.len() > 48_000 * 15)
                    {
                        return Err(Failure::Limit);
                    }
                    self.start();
                    self.append(data, &mut frames);
                }
            }
            SpeechFrame::Commit => {
                if self.mode != SpeechMode::Command || self.bytes < BLOCK {
                    return Err(Failure::Invalid);
                }
                self.commit(&mut frames)?;
            }
            SpeechFrame::Finish => {
                if self.mode != SpeechMode::Command {
                    if !self.buffer.is_empty() {
                        let last = std::mem::take(&mut self.buffer);
                        self.process(&last, &mut frames)?;
                    }
                    self.commit(&mut frames)?;
                } else if self.active.is_some() {
                    return Err(Failure::Interrupted);
                }
            }
        }
        Ok(frames)
    }
    fn start(&mut self) {
        if self.active.is_none() {
            let begin = self.clock / 48;
            let caption = Delta {
                id: uuid::Uuid::new_v4().to_string(),
                text: String::new(),
                complete: false,
                start_ms: begin,
                end_ms: begin,
                timing_estimated: true,
            };
            self.active = Some(Turn {
                caption,
                item: None,
                acked: false,
                deadline: Instant::now(),
            });
        }
    }
    fn append(&mut self, data: Vec<u8>, frames: &mut Vec<Value>) {
        self.clock += data.len() as u64;
        if let Some(t) = &mut self.active {
            t.caption.end_ms = self.clock / 48;
        }
        self.bytes += data.len();
        frames.push(json!({"type":"input_audio_buffer.append","audio":STANDARD.encode(data)}));
    }
    fn commit(&mut self, frames: &mut Vec<Value>) -> Result<()> {
        if let Some(mut t) = self.active.take() {
            if self.pending.len() >= 8 {
                return Err(Failure::Limit);
            }
            if self.bytes < BLOCK {
                frames.push(json!({"type":"input_audio_buffer.append","audio":STANDARD.encode(vec![0u8;BLOCK-self.bytes])}));
            }
            t.deadline = Instant::now() + Duration::from_secs(30);
            self.pending.push_back(t);
            self.bytes = 0;
            self.gap = self.gap * 7 / 10;
            frames.push(json!({"type":"input_audio_buffer.commit"}));
        }
        Ok(())
    }
    fn process(&mut self, data: &[u8], frames: &mut Vec<Value>) -> Result<()> {
        if self.activity.voiced(data) {
            let silence = (self.clock - self.voice) / 48;
            if self.active.is_some() && (200..=2000).contains(&silence) {
                self.gap = (self.gap + silence) / 2;
            }
            self.start();
            self.voice = self.clock + data.len() as u64;
        }
        if self.active.is_none() {
            self.clock += data.len() as u64;
            self.lead.extend_from_slice(data);
            self.lead.drain(..self.lead.len().saturating_sub(3 * BLOCK));
            return Ok(());
        }
        let mut audio = std::mem::take(&mut self.lead);
        self.clock -= audio.len() as u64; // pre-roll samples already advanced the microphone clock
        audio.extend_from_slice(data);
        self.append(audio, frames);
        if let Some(Turn { caption: t, .. }) = &self.active
            && boundary(
                &t.text,
                t.end_ms - t.start_ms,
                (self.clock - self.voice) / 48,
                self.gap,
            )
        {
            self.commit(frames)?;
        }
        Ok(())
    }
    pub fn receive(&mut self, v: &Value) -> Result<Vec<Delta>> {
        const ACK: &str = "input_audio_buffer.committed";
        const DRAFT: &str = "conversation.item.input_audio_transcription.delta";
        const FINAL: &str = "conversation.item.input_audio_transcription.completed";
        let kind = v["type"].as_str().ok_or(Failure::Malformed)?;
        if !matches!(kind, ACK | DRAFT | FINAL) {
            return Ok(vec![]);
        }
        let item = v["item_id"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 256)
            .ok_or(Failure::Malformed)?;
        if let Some(old) = self.retired.get(item) {
            if kind == FINAL && Some(old.as_str()) != v["transcript"].as_str() {
                return Err(Failure::Malformed);
            }
            return Ok(vec![]);
        }
        let existing = self
            .pending
            .iter()
            .chain(&self.active)
            .position(|p| p.item.as_deref() == Some(item));
        if kind == ACK {
            let i = self
                .pending
                .iter()
                .position(|p| !p.acked)
                .ok_or(Failure::Malformed)?;
            let turn = &mut self.pending[i];
            if existing.is_some_and(|idx| idx != i)
                || turn.item.as_deref().is_some_and(|id| id != item)
            {
                return Err(Failure::Malformed);
            }
            turn.acked = true;
            turn.item = Some(item.to_owned());
            return Ok(vec![]);
        }
        let idx = existing
            .or_else(|| {
                self.pending
                    .iter()
                    .chain(&self.active)
                    .position(|p| p.item.is_none())
            })
            .ok_or(Failure::Malformed)?;
        let turn = self
            .pending
            .iter_mut()
            .chain(&mut self.active)
            .nth(idx)
            .ok_or(Failure::Malformed)?;
        if kind == FINAL {
            let text = v["transcript"].as_str().ok_or(Failure::Malformed)?;
            if !turn.acked
                || existing.is_none()
                || turn.caption.complete && turn.caption.text != text
            {
                return Err(Failure::Malformed);
            }
            turn.caption.text = text.to_owned();
            turn.caption.complete = true;
        } else if !turn.caption.complete {
            turn.item = Some(item.to_owned());
            turn.caption
                .text
                .push_str(v["delta"].as_str().ok_or(Failure::Malformed)?);
        }
        if turn.caption.text.len() > MAX_TEXT || turn.caption.text.contains('\0') {
            return Err(Failure::Oversize);
        }
        let mut out = vec![];
        while self.pending.front().is_some_and(|t| t.caption.complete) {
            let t = self.pending.pop_front().ok_or(Failure::Malformed)?;
            self.total += t.caption.text.len();
            if self.total > MAX_BODY || self.retired.len() >= 1024 {
                return Err(Failure::Oversize);
            }
            self.retired
                .insert(t.item.ok_or(Failure::Malformed)?, t.caption.text.clone());
            if !t.caption.text.trim().is_empty()
                || !self.published.is_empty()
                || self.mode == SpeechMode::Command
            {
                out.push(t.caption);
            }
            self.published.clear();
        }
        if let Some(t) = self.pending.front().or(self.active.as_ref())
            && !t.caption.text.is_empty()
            && t.caption.text != self.published
        {
            self.published = t.caption.text.clone();
            out.push(t.caption.clone());
        }
        Ok(out)
    }
}
