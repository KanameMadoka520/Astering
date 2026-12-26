use super::*;
pub(super) struct Progress {
    pub id: String,
    pub rate: u32,
    started: Instant,
    pub ready: Option<Instant>,
    pub stopped: Option<Instant>,
    pub saved: u32,
    bytes: u64,
    first_audio: Option<Instant>,
    last_audio: u64,
    partial: u32,
    pub first_text: u64,
    last_text: u64,
    adjusted: bool,
    control: u32,
}
impl Default for Progress {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            rate: 0,
            started: Instant::now(),
            ready: None,
            stopped: None,
            saved: 0,
            bytes: 0,
            first_audio: None,
            last_audio: 0,
            partial: 0,
            first_text: 0,
            last_text: 0,
            adjusted: false,
            control: 0,
        }
    }
}
#[derive(Deserialize)]
struct Command {
    action: String,
    recording_started_at: Option<DateTime<FixedOffset>>,
}

fn allowance(elapsed_ms: u64, rate: u32, note: bool) -> u64 {
    let bps = rate as u64 * 2;
    let realtime = elapsed_ms * bps / 1000;
    if note {
        (2 * realtime + 32768)
            .min(realtime + 30 * bps)
            .min(480 * bps)
    } else {
        (realtime + 6 * bps).min(180 * bps).min(16 * 1024 * 1024)
    }
}
impl Progress {
    pub fn elapsed(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }
    pub fn duration(&self) -> u64 {
        (self.bytes * 500)
            .checked_div(self.rate as u64)
            .unwrap_or_default()
    }
    pub fn text(&mut self, delta: &SpeechDelta) {
        if !delta.complete {
            self.partial += 1;
        }
        if !delta.text.trim().is_empty() {
            self.last_text = self.elapsed().max(1);
            if self.first_text == 0 {
                self.first_text = self.last_text;
            }
        }
    }
    pub fn snapshot(&self) -> Value {
        json!({"elapsed_ms":self.elapsed(),"audio_duration_ms":self.duration(),"received_bytes":self.bytes,
               "last_audio_ms":self.last_audio,"partial_updates":self.partial,"saved_segments":self.saved,
               "first_text_ms":self.first_text,"last_text_ms":self.last_text})
    }
    pub async fn parse(
        &mut self,
        msg: Message,
        start: &mut Start,
        app: &Application,
        actor: &Actor,
    ) -> StreamResult<Option<SpeechFrame>> {
        let ready = self.ready.ok_or("invalid_audio")?;
        if self.stopped.is_some() {
            return Err("invalid_audio");
        }
        match msg {
            Message::Text(data) => {
                let command: Command = serde_json::from_str(&data).map_err(|_| "invalid_audio")?;
                match command.action.as_str() {
                    "capture_started"
                        if start.note_id > 0
                            && self.bytes == 0
                            && !self.adjusted
                            && start.recording_offset_ms == 0 =>
                    {
                        start.recording_started_at =
                            Some(command.recording_started_at.ok_or("invalid_audio")?);
                        start.offset(app, actor).await?;
                        self.adjusted = true;
                        Ok(None)
                    }
                    "commit" if start.mode() == SpeechMode::Command => {
                        self.control += 1;
                        if self.control > 60 {
                            return Err("limit");
                        }
                        Ok(Some(SpeechFrame::Commit))
                    }
                    "stop" => {
                        self.stopped = Some(Instant::now());
                        Ok(Some(SpeechFrame::Finish))
                    }
                    _ => Err("invalid_audio"),
                }
            }
            Message::Binary(bytes) => {
                if bytes.is_empty() || bytes.len() > 32768 || !bytes.len().is_multiple_of(2) {
                    return Err("invalid_audio");
                }
                let total = self.bytes + bytes.len() as u64;
                let note = start.note_id > 0;
                let origin = if note {
                    ready
                } else {
                    *self.first_audio.get_or_insert_with(Instant::now)
                };
                if !note && total > 180 * self.rate as u64 * 2 {
                    return Err("limit");
                }
                if total > allowance(origin.elapsed().as_millis() as u64, self.rate, note) {
                    return Err("invalid_audio");
                }
                self.bytes = total;
                self.last_audio = self.elapsed();
                Ok(Some(SpeechFrame::Pcm(bytes.to_vec())))
            }
            _ => Err("invalid_audio"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_buffer() {
        assert_eq!(allowance(0, 24000, true), 32768);
        assert!(allowance(8000, 16000, true) >= 16 * 32000);
        assert_eq!(allowance(420000, 16000, true), 450 * 32000);
        assert_eq!(allowance(700000, 16000, true), 480 * 32000);
        assert_eq!(allowance(700000, 24000, false), 180 * 48000);
    }
}
