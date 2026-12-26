//! The optional X-ASR decoder receives an opcode and bounded 16 kHz PCM,
//! never a hostname, account identifier, token, template or note metadata.
use super::socket::StreamResult;
use astering_conversations::{SpeechDelta, SpeechEvent, SpeechFrame};
use std::path::PathBuf;
use tokio::{
    sync::mpsc,
    time::{Duration, timeout},
};

const MS: usize = 32;
const MAX_TURN: usize = 15_000 * MS;
const TAIL: usize = 240 * MS;
pub(super) fn path() -> Option<PathBuf> {
    #[cfg(test)]
    return None;
    #[cfg(not(test))]
    {
        let path = PathBuf::from(std::env::var_os("ASTERING_NAVIGATION_SOCKET")?);
        (path.is_absolute()
            && path.components().all(|c| {
                matches!(
                    c,
                    std::path::Component::RootDir | std::path::Component::Normal(_)
                )
            }))
        .then_some(path)
    }
}
#[cfg(unix)]
pub(super) async fn exchange(
    path: &std::path::Path,
    opcode: u8,
    body: &[u8],
) -> StreamResult<String> {
    use std::os::unix::fs::FileTypeExt;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::UnixStream,
    };
    if body.len() > MAX_TURN + 44 {
        return Err("invalid_audio");
    }
    let response = async {
        if !tokio::fs::symlink_metadata(path)
            .await?
            .file_type()
            .is_socket()
        {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        let mut socket = UnixStream::connect(path).await?;
        let mut header = [opcode; 5];
        header[1..].copy_from_slice(&(body.len() as u32).to_be_bytes());
        socket.write_all(&header).await?;
        if !body.is_empty() {
            socket.write_all(body).await?;
        }
        let size = socket.read_u32().await? as usize;
        if size > 1024 {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        let mut data = vec![0; size];
        socket.read_exact(&mut data).await?;
        Ok::<_, std::io::Error>(data)
    };
    let wait = Duration::from_millis(if body.is_empty() { 750 } else { 5000 });
    let raw = timeout(wait, response)
        .await
        .map_err(|_| "navigation_unavailable")?
        .map_err(|_| "navigation_unavailable")?;
    let text = String::from_utf8(raw).map_err(|_| "navigation_unavailable")?;
    let words = text.trim();
    if opcode != b'I' && (words.chars().count() > 240 || words.contains(char::is_control)) {
        return Err("invalid_audio");
    }
    Ok(words.to_owned())
}
#[cfg(not(unix))]
pub(super) async fn exchange(_: &std::path::Path, _: u8, _: &[u8]) -> StreamResult<String> {
    Err("navigation_unavailable")
}

#[derive(Default)]
struct Turn {
    pcm: Vec<u8>,
    onset: usize,
    last: usize,
    next: usize,
    previewed_tail: bool,
    decoded: usize,
    last_text: String,
    draft: String,
}
impl Turn {
    fn append(&mut self, chunk: &[u8]) -> StreamResult<bool> {
        if self.pcm.len() + chunk.len() > MAX_TURN {
            return Err("limit");
        }
        let start = self.pcm.len();
        self.pcm.extend_from_slice(chunk);
        for (i, pair) in chunk.as_chunks::<2>().0.iter().enumerate() {
            if i16::from_le_bytes(*pair).unsigned_abs() > 12 {
                let pos = start + 2 * i;
                if self.last == 0 {
                    self.onset = pos;
                    self.next = pos + 550 * MS;
                }
                self.last = pos + 2;
            }
        }
        let quiet = self.pcm.len() - self.last;
        if self.last == 0 || quiet >= 450 * MS {
            return Ok(false);
        }
        if self.pcm.len() < self.next
            && (self.previewed_tail || quiet < TAIL || self.last - self.onset < 160 * MS)
        {
            return Ok(false);
        }
        if quiet >= TAIL {
            self.previewed_tail = true;
        }
        self.next = self.pcm.len()
            + (520 * MS).max((self.pcm.len() - self.onset.saturating_sub(320 * MS)) / 4);
        Ok(true)
    }
    async fn decode(
        &mut self,
        path: &std::path::Path,
        engine: &str,
        done: bool,
    ) -> StreamResult<String> {
        if self.last == 0 {
            return Ok(String::new());
        }
        if self.decoded == self.last {
            return Ok(self.last_text.clone());
        }
        let data =
            &self.pcm[self.onset.saturating_sub(320 * MS)..self.pcm.len().min(self.last + TAIL)];
        if data.len() < 100 * MS {
            return Ok(String::new());
        }
        let op = match (engine, done) {
            ("clear", true) => b'Z',
            ("clear", false) => b'Q',
            (_, true) => b'S',
            (_, false) => b'P',
        };
        let words = exchange(path, op, data).await?;
        if !done && !words.is_empty() && self.pcm.len() - self.last >= TAIL {
            self.decoded = self.last;
            self.last_text = words.clone();
        }
        Ok(words)
    }
}
pub(super) async fn stream(
    engine: &str,
    commands: bool,
    mut frames: mpsc::Receiver<SpeechFrame>,
    events: mpsc::Sender<SpeechEvent>,
) -> StreamResult<()> {
    let path = path().ok_or("navigation_unavailable")?;
    let capability = exchange(&path, b'C', &[]).await?;
    if !(capability == "live-x2" || capability == "live" && engine == "balanced") {
        return Err("navigation_unavailable");
    }
    events
        .send(SpeechEvent::Ready)
        .await
        .map_err(|_| "interrupted")?;
    let mut turn = Turn::default();
    let mut ordinal = 1;
    let mut deadline = None;
    loop {
        let wait = deadline.map_or(Duration::from_secs(180), |at: std::time::Instant| {
            at.saturating_duration_since(std::time::Instant::now())
        });
        let frame = timeout(wait, frames.recv())
            .await
            .map_err(|_| "limit")?
            .ok_or("interrupted")?;
        let complete = match frame {
            SpeechFrame::Pcm(data) => {
                if ordinal > 60 {
                    return Err("limit");
                }
                deadline.get_or_insert_with(|| std::time::Instant::now() + Duration::from_secs(20));
                if !turn.append(&data)? {
                    continue;
                }
                false
            }
            SpeechFrame::Commit if commands && !turn.pcm.is_empty() => true,
            SpeechFrame::Finish if !commands => true,
            SpeechFrame::Finish if turn.pcm.is_empty() => return Ok(()),
            _ => return Err("invalid_audio"),
        };
        let text = match turn.decode(&path, engine, complete).await {
            Ok(t) => t,
            Err(_) if !complete => continue,
            Err(e) => return Err(e),
        };
        if !complete && turn.draft == text {
            continue;
        }
        turn.draft = text.clone();
        let delta = SpeechDelta {
            id: if commands {
                ordinal.to_string()
            } else {
                "command".into()
            },
            text,
            start_ms: 0,
            end_ms: (turn.pcm.len() / MS) as u64,
            timing_estimated: true,
            complete,
        };
        events
            .send(SpeechEvent::Caption(delta))
            .await
            .map_err(|_| "interrupted")?;
        if complete {
            if !commands {
                return Ok(());
            }
            turn = Turn::default();
            ordinal += 1;
            deadline = None;
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::UnixListener,
    };
    #[tokio::test]
    async fn private_recognizer_frames() {
        let dir = tempfile::tempdir().unwrap();
        let server = dir.path().join("worker");
        let socket = UnixListener::bind(&server).unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&server, &link).unwrap();
        assert!(exchange(&link, b'S', b"abc").await.is_err());
        let provider = async {
            for (opcode, audio) in [
                (b'C', b"".as_slice()),
                (b'Q', b"abc"),
                (b'S', b"def"),
                (b'Z', b"ghi"),
            ] {
                let (mut client, _) = socket.accept().await.unwrap();
                assert_eq!(client.read_u8().await.unwrap(), opcode);
                let len = client.read_u32().await.unwrap();
                let mut raw = vec![0u8; len as usize];
                client.read_exact(&mut raw).await.unwrap();
                assert_eq!(raw, audio);
                let data = match opcode {
                    b'C' => "live-x2",
                    b'Q' => "打开",
                    _ => "打开日历",
                };
                client
                    .write_u32(if opcode == b'Z' {
                        1025
                    } else {
                        data.len() as u32
                    })
                    .await
                    .unwrap();
                if opcode != b'Z' {
                    client.write_all(data.as_bytes()).await.unwrap();
                }
            }
        };
        let requester = async {
            assert_eq!(exchange(&server, b'C', b"").await.unwrap(), "live-x2");
            assert_eq!(exchange(&server, b'Q', b"abc").await.unwrap(), "打开");
            assert_eq!(exchange(&server, b'S', b"def").await.unwrap(), "打开日历");
            assert!(exchange(&server, b'Z', b"ghi").await.is_err());
        };
        tokio::join!(provider, requester);
    }
}
