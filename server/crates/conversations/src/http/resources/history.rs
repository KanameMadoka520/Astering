//! An opt-in history view of the same authorized, decorated conversation.
//! Do not make a second history file or change the complete .81 GET response.
use super::{Actor, Api, ChatPath, Conversation, Response, State, StatusCode};
use crate::{Error, Result};
use axum::extract::{Query, rejection::QueryRejection};
use ring::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};
use std::io::{BufWriter, Write};

const FIRST_WINDOW: usize = 200;
const DEFAULT_LIMIT: usize = 16;
const MAX_LIMIT: usize = 40;

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    start: Option<usize>,
    limit: Option<usize>,
    revision: Option<String>,
}

#[derive(Serialize)]
struct Page {
    mode: &'static str,
    total_turns: usize,
    start: usize,
    revision: String,
    conversation: Conversation,
}

pub(super) async fn read(
    State(api): State<Api>,
    actor: Actor,
    path: ChatPath,
    input: std::result::Result<Query<Request>, QueryRejection>,
) -> Response {
    match input {
        Ok(Query(request)) if request.valid() => {
            super::read_detail(api, actor, path, Some(request)).await
        }
        _ => api.failure(StatusCode::BAD_REQUEST, "invalid_conversation_window"),
    }
}

impl Request {
    fn valid(&self) -> bool {
        (1..=MAX_LIMIT).contains(&self.limit.unwrap_or(DEFAULT_LIMIT))
            && self.start.is_some() == self.revision.is_some()
            && self.revision.as_ref().is_none_or(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
    }

    pub(super) fn render(&self, api: &Api, detail: Conversation, active: bool) -> Result<Response> {
        match self.page(detail, active) {
            Ok(page) => Ok(api.success("ConversationHistoryWindow", page)),
            Err(Error::Changed) => {
                Ok(api.failure(StatusCode::CONFLICT, "conversation_history_changed"))
            }
            Err(Error::InvalidPage) => {
                Ok(api.failure(StatusCode::BAD_REQUEST, "invalid_conversation_window"))
            }
            Err(e) => Err(e),
        }
    }

    fn page(&self, mut conversation: Conversation, active: bool) -> Result<Page> {
        let total_turns = conversation.turns.len();
        if active || !windowable(&conversation) {
            if self.revision.is_some() {
                return Err(Error::Changed);
            }
            return Ok(Page {
                mode: "full",
                total_turns,
                start: 0,
                revision: String::new(),
                conversation,
            });
        }

        // Check the version before the range. A stale cursor from a longer
        // history must cause a reset, never a request to clamp to another turn.
        let revision = generation(&conversation)?;
        if self.revision.as_ref().is_some_and(|r| r != &revision) {
            return Err(Error::Changed);
        }
        let limit = self.limit.unwrap_or(DEFAULT_LIMIT);
        let start = self
            .start
            .unwrap_or_else(|| total_turns.saturating_sub(limit));
        if start >= total_turns {
            return Err(Error::InvalidPage);
        }
        conversation.turns.truncate(start.saturating_add(limit));
        conversation.turns = conversation.turns.split_off(start);
        Ok(Page {
            mode: "window",
            total_turns,
            start,
            revision,
            conversation,
        })
    }
}

fn windowable(conversation: &Conversation) -> bool {
    conversation.turns.len() >= FIRST_WINDOW
        && !conversation.compacting
        && conversation.compact_error.is_empty()
        && conversation.compact_text.is_empty()
        // A successful summary keeps its final progress receipt. Only use
        // windows when there is an actual checkpoint to go with that receipt.
        && conversation.compact_progress.as_ref().is_none_or(|progress| {
            progress.error_code.is_empty()
                && conversation.compactions.last().is_some_and(|checkpoint| {
                    (1..=conversation.turns.len() as i64).contains(&checkpoint.through)
                        && !checkpoint.summary.trim().is_empty()
                })
        })
        && conversation.turns.last().is_some_and(|last| {
            last.status == "completed"
                && !last.retryable
                && last.result.pending.is_none()
                && last.result.question.is_empty()
                && last.result.pause.is_empty()
                && last.result.error_code.is_empty()
        })
}

// Hash only the public projection, including the current attachment availability.
// Neither a receipt nor an unrelated title/pin edit changes the generation.
// Feed the digest incrementally to avoid a second full transcript allocation.
fn generation(conversation: &Conversation) -> Result<String> {
    struct Sink(Context);
    impl Write for Sink {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.0.update(data);
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut sink = Sink(Context::new(&SHA256));
    let mut writer = BufWriter::new(&mut sink);
    serde_json::to_writer(
        &mut writer,
        &(
            "astering/history/1",
            &conversation.id,
            &conversation.turns,
            &conversation.compactions,
            &conversation.compact_progress,
            &conversation.draft_attachments,
        ),
    )?;
    writer.flush().map_err(|_| Error::Storage)?;
    drop(writer);
    let digest = sink.0.finish();
    let mut value = String::with_capacity(64);
    for b in digest.as_ref() {
        use std::fmt::Write as _;
        write!(&mut value, "{b:02x}").map_err(|_| Error::InvalidRecord)?;
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detail::wire::{ChatAttachment, ChatTurn, Compaction};

    fn settled() -> Conversation {
        Conversation {
            id: "history".into(),
            turns: (0..FIRST_WINDOW)
                .map(|index| ChatTurn {
                    id: index.to_string(),
                    status: "completed".into(),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn metadata_does_not_invalidate_pages_but_text_receipts_files_and_summaries_do() {
        let mut detail = settled();
        let revision = generation(&detail).unwrap();
        detail.title = "Renamed".into();
        detail.pinned = true;
        detail.unread = true;
        assert_eq!(generation(&detail).unwrap(), revision);
        detail.turns[12].result.reply = "Edited".into();
        let edited = generation(&detail).unwrap();
        assert_ne!(edited, revision);
        detail.turns[2].attachments.push(ChatAttachment::default());
        let attached = generation(&detail).unwrap();
        assert_ne!(attached, edited);
        detail.turns[2].attachments[0].missing = true;
        let missing = generation(&detail).unwrap();
        assert_ne!(missing, attached);
        detail.compactions.push(Compaction {
            through: 12,
            summary: "First day".into(),
            ..Default::default()
        });
        assert_ne!(generation(&detail).unwrap(), missing);
    }

    #[test]
    fn a_follow_up_never_merges_live_or_failed_work_into_a_settled_window() {
        let page = Request::default().page(settled(), false).unwrap();
        assert_eq!(page.start, FIRST_WINDOW - DEFAULT_LIMIT);
        let follow = Request {
            start: Some(0),
            revision: Some(page.revision),
            limit: Some(MAX_LIMIT),
        };
        assert!(follow.valid());
        let first = follow.page(settled(), false).unwrap();
        assert_eq!(first.conversation.turns.len(), MAX_LIMIT);
        assert!(matches!(follow.page(settled(), true), Err(Error::Changed)));
        let mut after = settled();
        after.turns.last_mut().unwrap().status = "failed".into();
        assert!(matches!(follow.page(after, false), Err(Error::Changed)));
        assert_eq!(
            Request::default().page(settled(), true).unwrap().mode,
            "full"
        );
    }
}
