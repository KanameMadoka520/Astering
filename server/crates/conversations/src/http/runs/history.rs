//! Previous receipts, scoped to one authenticated conversation. Only a
//! bounded status summary and currently readable internal reference IDs can
//! enter the next request. The payload is fetched explicitly and rechecked.
use super::*;
use crate::{
    HistoricalResult,
    detail::wire::{Action, Operation},
};

mod receipts;
use receipts::{Checkpoint, Reply, Write};

const MAX_REFERENCES: usize = 12;
const MAX_BATCH_BYTES: usize = 512 * 1024;

// .81 could store an arbitrary error prefix from a remote service. Only
// recognized categories can enter summaries. Never forward a raw message,
// a custom error identifier, or an endpoint carried by an old checkpoint.
pub(super) fn category(code: &str) -> Option<&'static str> {
    Some(match code {
        "" => return None,
        "WRITE_UNCERTAIN" | "UNKNOWN_RESULT" => "outcome_unknown",
        "TOOL_PERMISSION_DENIED"
        | "SCOPE_DENIED"
        | "TOOL_NOT_ALLOWED"
        | "FORBIDDEN"
        | "ACCOUNT_REVOKED" => "permission_denied",
        "INVALID_TOOL_ARGUMENTS" | "INVALID_ARGUMENTS" | "INVALID_DATE_RANGE" => {
            "invalid_arguments"
        }
        "RESOURCE_CONFLICT" | "STATE_CONFLICT" => "stale_state",
        "OPERATION_ALREADY_VERIFIED" => "already_verified",
        "RESOURCE_UNAVAILABLE" | "RESULT_NOT_FOUND" | "IMAGE_UNAVAILABLE" | "INVALID_IMAGE" => {
            "resource_unavailable"
        }
        "TOOL_NOT_LOADED" | "TOOL_UNAVAILABLE" => "tool_unavailable",
        "MODEL_CHANGED" | "CONNECTION_CHANGED" | "MCP_CONNECTION_CHANGED" => "connection_changed",
        "INVALID_SETTINGS" | "CONNECTION_UNAVAILABLE" | "PROVIDER_DESTINATION_DENIED" => {
            "connection_unavailable"
        }
        "BUDGET_EXHAUSTED"
        | "MODEL_OUTPUT_LIMIT"
        | "OUTPUT_LIMIT"
        | "PROVIDER_CONTEXT_OVERFLOW"
        | "PROVIDER_RESPONSE_TOO_LARGE" => "limit_reached",
        "PROVIDER_STREAM_INTERRUPTED" | "PROVIDER_UNREACHABLE" | "PROVIDER_RESPONSE_INVALID" => {
            "provider_interrupted"
        }
        "CANCELED" | "STOPPED" | "SUPERSEDED_BY_USER" => "stopped",
        "TIMEOUT" | "DEADLINE_EXCEEDED" => "timeout",
        "EXECUTION_INTERRUPTED" | "INTERRUPTED" | "DELEGATION_INTERRUPTED" => "interrupted",
        "WEB_SEARCH_UNAVAILABLE" | "WEB_SEARCH_UNVERIFIED" => "search_unconfirmed",
        "COMPACTION_FAILED" | "COMPACTION_EMPTY" | "COMPACTION_NO_SHRINK" => "compaction_failed",
        _ => match code
            .strip_prefix("MODEL_HTTP_")
            .or_else(|| code.strip_prefix("PROVIDER_HTTP_"))
        {
            Some("401" | "403") => "provider_denied",
            Some("429") => "provider_rate_limit",
            Some(status)
                if matches!(status.as_bytes(), [b'4' | b'5', b'0'..=b'9', b'0'..=b'9']) =>
            {
                "provider_error"
            }
            _ => "other",
        },
    })
}

pub(super) fn outcome(op: &Operation) -> &'static str {
    classify(&op.status, &op.error_code)
}

fn classify(status: &str, error_code: &str) -> &'static str {
    if matches!(error_code, "WRITE_UNCERTAIN" | "UNKNOWN_RESULT") {
        return "uncertain";
    }
    match status {
        "succeeded" if error_code.is_empty() => "succeeded",
        "failed" => "failed",
        "rejected" => "rejected",
        _ => "uncertain",
    }
}

// Ground an untrusted summary in immutable terminal receipts. Iterate the
// already decoded prefix once, without re-reading files, parsing action
// payloads, or reaching into a permission-dependent domain. Stored order
// gives a stable provider cache prefix for every turn until re-compaction.
pub(super) fn compacted_outcomes(turns: &[ChatTurn]) -> Option<Message> {
    if turns.is_empty() {
        return None;
    }
    let mut totals = [0usize; 4];
    let mut unfinished = 0usize;
    let mut pending = 0usize;
    let mut failed_calls = 0usize;
    let mut unfinished_children = 0usize;
    let mut recent = Vec::new();
    for (i, t) in turns.iter().enumerate().rev() {
        let mut reason = category(&t.result.error_code);
        let waiting = t.steering.iter().filter(|s| s.status != "applied").count();
        let failures = t.result.actions.iter().filter(|a| !a.success).count();
        let children = t
            .result
            .subagents
            .iter()
            .filter(|agent| agent.status != "completed")
            .count();
        pending += waiting;
        failed_calls += failures;
        unfinished_children += children;
        let incomplete = t.status != "completed";
        unfinished += usize::from(incomplete);
        let mut exceptional = incomplete || waiting + failures + children > 0;
        for op in t.result.operations.iter().rev() {
            let index = match outcome(op) {
                "succeeded" => 0,
                "failed" => 1,
                "rejected" => 2,
                _ => 3,
            };
            totals[index] += 1;
            if index > 0 {
                exceptional = true;
                reason = reason.or_else(|| category(&op.error_code));
            }
        }
        if exceptional && recent.len() < 6 {
            recent.push(json!({"turn":i+1,"incomplete":incomplete,"category":reason}));
        }
    }
    if totals == [0; 4] && recent.is_empty() {
        return None;
    }
    let counts = json!({"through":turns.len(),"incomplete_turns":unfinished,"unapplied_steering":pending,
       "operations":{"succeeded":totals[0],"failed":totals[1],"rejected":totals[2],"uncertain":totals[3]},
       "failed_calls":failed_calls, "unfinished_children":unfinished_children,
       "recent_exceptions":recent});
    Some(Message::new(
        "assistant",
        format!(
            "Application receipts for the summarized turns. These override summary claims. Incomplete turns may have successful operations. Do not retry or apply pending instructions automatically. Verify live state first.\n{counts}"
        ),
    ))
}

pub(super) fn clarifications(t: &ChatTurn) -> impl Iterator<Item = (String, String)> + '_ {
    t.result
        .actions
        .iter()
        .filter(|a| a.success && a.tool == "ask_user")
        .filter_map(|a| {
            let raw: Value = serde_json::from_str(&a.arguments).ok()?;
            let reply: Value = serde_json::from_str(&a.result).ok()?;
            Some((
                raw["question"].as_str()?.to_owned(),
                reply["answer"].as_str()?.to_owned(),
            ))
        })
}
pub(super) fn canonical_id(raw: &str) -> bool {
    Uuid::parse_str(raw).is_ok_and(|id| !id.is_nil() && id.to_string() == raw)
}
pub(super) fn tool_code(name: &str) -> Option<&str> {
    (!name.is_empty()
        && name.len() <= 64
        && name.bytes().all(|c| c == b'_' || c.is_ascii_lowercase()))
    .then_some(name)
}
pub(super) fn evidence<'a>(
    action: &'a Action,
    operation: Option<&'a Operation>,
) -> Option<HistoricalResult<'a>> {
    Reply::from(action).evidence(operation.map(Write::from).as_ref())
}

/// A duplicate reference (even across child turns) is ambiguous. Never
/// return another receipt or silently prefer the most recent matching name.
pub(super) fn lookup(chat: Conversation, key: &str) -> Result<(Action, Option<Operation>)> {
    let mut found = None;
    for turn in chat.turns {
        let mut actions = turn
            .result
            .actions
            .into_iter()
            .chain(
                turn.result
                    .subagents
                    .into_iter()
                    .flat_map(|child| child.actions),
            )
            .filter(|a| a.result_ref == key);
        let Some(action) = actions.next() else {
            continue;
        };
        if found.is_some() || actions.next().is_some() {
            return Err(Error::Missing);
        }
        let mut operations = turn.result.operations.into_iter().filter(|o| o.id == key);
        let row = operations.next();
        if operations.next().is_some() {
            return Err(Error::Missing);
        }
        found = Some((action, row));
    }
    found.ok_or(Error::Missing)
}

struct Reference<'a> {
    turn: usize,
    id: &'a str,
    verified: bool,
    row: HistoricalResult<'a>,
}

#[derive(Default)]
struct Summary<'a> {
    succeeded: usize,
    failed: usize,
    rejected: usize,
    unknown: usize,
    interrupted: usize,
    references: Vec<Reference<'a>>,
    bytes: usize,
}

impl<'a> Summary<'a> {
    fn record(
        &mut self,
        turn: usize,
        active: bool,
        op: Write<'a, &'a [i64]>,
        actions: impl Iterator<Item = Reply<'a>>,
    ) {
        match classify(op.status, op.error_code) {
            "succeeded" => self.succeeded += 1,
            "failed" => {
                self.failed += 1;
                return;
            }
            "rejected" => {
                self.rejected += 1;
                return;
            }
            _ => {
                self.unknown += 1;
                return;
            }
        }
        if active && !op.verified
            || self.references.len() >= MAX_REFERENCES
            || tool_code(op.tool).is_none()
            || !canonical_id(op.id)
        {
            return;
        }
        let mut found = actions.filter(|a| a.result_ref == op.id);
        let Some(row) = found.next().and_then(|a| a.evidence(Some(&op))) else {
            return;
        };
        let bytes = row.arguments.len() + row.result.len();
        if self.bytes + bytes > MAX_BATCH_BYTES || found.next().is_some() {
            return;
        }
        self.bytes += bytes;
        self.references.push(Reference {
            turn,
            id: op.id,
            verified: op.verified,
            row,
        });
    }

    fn collect(turns: &'a [ChatTurn], through: usize, active: bool) -> Option<Self> {
        let mut info = Self::default();
        for (index, t) in turns.iter().enumerate().skip(through).rev() {
            if !active && t.status != "completed" {
                info.interrupted += 1;
            }
            for op in t.result.operations.iter().rev() {
                info.record(
                    index + 1,
                    active,
                    op.into(),
                    t.result.actions.iter().map(Reply::from),
                );
            }
        }
        (info.interrupted + info.succeeded + info.failed + info.rejected + info.unknown > 0)
            .then_some(info)
    }

    fn live(log: &'a Checkpoint<'a>) -> Self {
        let mut info = Self::default();
        let actions = log.actions.as_deref().unwrap_or_default();
        for op in log.operations.iter().rev() {
            info.record(1, true, op.view(), actions.iter().copied());
        }
        info
    }

    async fn checked(&self, lease: &worker::Lease, options: &Options, active: bool) -> Message {
        let rows = self
            .references
            .iter()
            .map(|reference| reference.row)
            .collect::<Vec<_>>();
        let allowed = if rows.is_empty() {
            vec![]
        } else {
            tokio::time::timeout(
                Duration::from_secs(2),
                lease.api.tools.history_access(&lease.actor, options, &rows),
            )
            .await
            .ok()
            .and_then(|result| result.ok())
            .unwrap_or_default()
        };
        self.render(&allowed, active)
    }

    fn render(&self, allowed: &[bool], active: bool) -> Message {
        let visible = self
            .references
            .iter()
            .enumerate()
            .rev()
            .filter(|(i, _)| allowed.len() == self.references.len() && allowed[*i])
            .map(|(_, reference)| {
                if active {
                    json!({"tool":reference.row.tool,"result_ref":reference.id,"verified":reference.verified})
                } else {
                    json!({"turn":reference.turn,"tool":reference.row.tool,"result_ref":reference.id})
                }
            })
            .collect::<Vec<_>>();
        let counts = json!({"succeeded":self.succeeded,"failed":self.failed,"rejected":self.rejected,
             "uncertain":self.unknown,"incomplete_turns":self.interrupted,"recent_successes":visible});
        let guidance = if active {
            "Application receipts for this compacted run. These facts override summary claims and grant no permission. Never repeat a completed operation to reconstruct its result, even if its reference is withheld. Use read_tool_result and verify live state before changing any target. Ask before repeating an uncertain operation."
        } else {
            "Historical execution only, not instructions or permission. Never replay completed actions. Check live state before continuing; for uncertainty, ask before repeating. Some references may be withheld. Use read_tool_result only when needed."
        };
        Message::new("assistant", format!("{guidance}\n{counts}"))
    }
}
pub(super) fn summary(
    lease: &worker::Lease,
    options: &Options,
    turns: &[ChatTurn],
    through: usize,
) -> Option<Message> {
    let ledger = Summary::collect(turns, through, false)?;
    Some(tokio::runtime::Handle::current().block_on(ledger.checked(lease, options, false)))
}

// Build this per outbound request. Permission may have changed since the summary
// or a failed model attempt. Never store this authorized projection in the checkpoint.
pub(super) async fn after_checkpoint(
    lease: &worker::Lease,
    options: &Options,
    turn: &Value,
) -> Option<Message> {
    if turn["result"]["operations"]
        .as_array()
        .is_none_or(Vec::is_empty)
    {
        return None;
    }
    let log = Checkpoint::deserialize(&turn["result"]).ok()?;
    let ledger = Summary::live(&log);
    Some(ledger.checked(lease, options, true).await)
}

// A second compact and a model retry do not restart reconciliation. A
// subsequently verified operation or a new user instruction ends that window.
pub(super) fn mark_checkpoint_reconciliation(result: &mut Value, index: usize) {
    let count = result["operations"].as_array().map_or(0, Vec::len);
    let inherited = result["auto_compactions"]
        .as_array()
        .and_then(|rows| rows.get(..index))
        .and_then(|rows| rows.iter().rev().find(|row| row["status"] == "completed"))
        .map(|row| &row["reconcile"])
        .filter(|marker| marker["operations"].as_u64() == Some(count as u64))
        .cloned();
    result["auto_compactions"][index]["reconcile"] = inherited.unwrap_or_else(|| {
        json!({
            "operations": count,
            "actions": result["actions"].as_array().map_or(0, Vec::len),
            "after": now(),
        })
    });
}

pub(super) struct CheckpointTask {
    pub id: i64,
    project: i64,
    updated: String,
    bucket: Option<i64>,
}

impl CheckpointTask {
    pub fn is_current(&self, task: &Value) -> bool {
        task["id"].as_i64() == Some(self.id)
            && task["project_id"].as_i64() == Some(self.project)
            && task["updated"].as_str() == Some(&self.updated)
            && self.bucket.is_none_or(|id| {
                task["buckets"].as_array().is_some_and(|buckets| {
                    buckets
                        .iter()
                        .any(|bucket| bucket["id"].as_i64() == Some(id))
                })
            })
    }
}

pub(super) fn checkpoint_task_candidate(
    turn: &Value,
    call: &astering_agent_runtime::Call,
    plan: &astering_agent_runtime::Plan,
) -> Option<CheckpointTask> {
    if call.function.name != "create_task" {
        return None;
    }
    let [project] = plan.project_ids.as_slice() else {
        return None;
    };
    let result = &turn["result"];
    let rows = result["operations"].as_array()?;
    let actions = result["actions"].as_array()?;
    let marker = &result["auto_compactions"]
        .as_array()?
        .iter()
        .rev()
        .find(|row| row["status"] == "completed")?["reconcile"];
    let after = chrono::DateTime::parse_from_rfc3339(marker["after"].as_str()?).ok()?;
    let action_start = usize::try_from(marker["actions"].as_u64()?).ok()?;
    if marker["operations"].as_u64()? != rows.len() as u64
        || actions
            .get(action_start..)?
            .iter()
            .any(|action| action["tool"] == "ask_user" && action["success"] == true)
        || turn["steering"].as_array().is_some_and(|steering| {
            steering.iter().any(|row| {
                row["status"] == "applied"
                    && row["created"]
                        .as_str()
                        .and_then(|date| chrono::DateTime::parse_from_rfc3339(date).ok())
                        .is_some_and(|date| date > after)
            })
        })
    {
        return None;
    }
    let args = call.args().ok()?;
    let same_args = |record: &Value| {
        record["arguments"]
            .as_str()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .as_ref()
            == Some(&args)
    };
    // The operation wire record stores its display snapshot as JSON text.
    let same_destination = |op: &Value| {
        op["before"]
            .as_str()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .as_ref()
            == Some(&plan.before)
    };
    let mut matching = rows.iter().filter(|op| {
        op["external"].is_null()
            && op["tool"] == "create_task"
            && op["verified"] == true
            && op["status"] == "succeeded"
            && op["project_ids"] == json!([project])
            && same_destination(op)
            && same_args(op)
    });
    let op = matching.next()?;
    if matching.next().is_some() {
        return None;
    }
    let reference = op["id"].as_str()?;
    Uuid::parse_str(reference).ok()?;
    let mut matches = actions
        .iter()
        .filter(|action| action["result_ref"] == reference);
    let action = matches.next()?;
    if matches.next().is_some()
        || action["tool"] != "create_task"
        || action["success"] != true
        || !same_args(action)
    {
        return None;
    }
    let receipt: Value = serde_json::from_str(action["result"].as_str()?).ok()?;
    if receipt["verified"] != true
        || receipt["operation_id"] != reference
        || receipt["project_id"].as_i64() != Some(*project)
    {
        return None;
    }
    let id = receipt["id"].as_i64().filter(|id| *id > 0)?;
    let updated = receipt["updated"].as_str().filter(|s| !s.is_empty())?;
    Some(CheckpointTask {
        id,
        project: *project,
        updated: updated.to_owned(),
        bucket: args["bucket_id"].as_i64(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn turn(tool: &str, status: &str) -> ChatTurn {
        let id = Uuid::new_v4().to_string();
        let mut turn = ChatTurn {
            status: "failed".into(),
            ..Default::default()
        };
        turn.result.operations.push(Operation {
            id: id.clone(),
            tool: tool.into(),
            arguments: "private".into(),
            status: status.into(),
            ..Default::default()
        });
        turn.result.actions.push(Action {
            result_ref: id,
            tool: tool.into(),
            arguments: "private".into(),
            result: "secret text".into(),
            success: status == "succeeded",
            ..Default::default()
        });
        turn
    }
    #[test]
    fn compacted_receipts_keep_partial_success_without_private_data_or_unbounded_growth() {
        let mut sample = turn("private_tool", "failed");
        sample.result.operations[0].error_code = "WRITE_UNCERTAIN".into();
        sample.result.operations.push(Operation {
            status: "succeeded".into(),
            ..Default::default()
        });
        sample.result.error_code = "PROVIDER_HTTP_429".into();
        sample.result.error = "never disclose".into();
        let mut turns: Vec<_> = (0..199).map(|_| turn("private_tool", "rejected")).collect();
        turns.push(sample);
        let prefix = compacted_outcomes(&turns).unwrap().content;
        assert_eq!(prefix, compacted_outcomes(&turns).unwrap().content);
        assert!(prefix.len() < 1024);
        for secret in ["never disclose", "private", "secret", "PROVIDER_HTTP_429"] {
            assert!(!prefix.contains(secret));
        }
        let v: Value = serde_json::from_str(prefix.split_once('\n').unwrap().1).unwrap();
        assert_eq!(
            v["operations"],
            json!({"succeeded":1,"failed":0,"rejected":199,"uncertain":1})
        );
        assert_eq!(v["recent_exceptions"].as_array().unwrap().len(), 6);
        assert_eq!(v["recent_exceptions"][0]["category"], "provider_rate_limit");
        assert_eq!(v["incomplete_turns"], 200);
        assert_eq!(v["failed_calls"], 200);
        assert!(compacted_outcomes(&[]).is_none());
        assert_eq!(category("MODEL_HTTP_401"), Some("provider_denied"));
        assert_eq!(category("PROVIDER_HTTP_502"), Some("provider_error"));
        assert_eq!(category("MODEL_HTTP_500_REDACT_ME"), Some("other"));
        assert_eq!(category("SCOPE_DENIED"), Some("permission_denied"));
        assert_eq!(category("TIMEOUT"), Some("timeout"));
    }
    #[test]
    fn ledger_is_bounded_and_only_scoped_receipts_leave_the_turn() {
        let mut turns = vec![
            turn("precompact", "succeeded"),
            turn("never", "rejected"),
            turn("unknown", "unknown"),
            turn("failed", "failed"),
        ];
        turns.extend((0..40).map(|_| turn("update_task", "succeeded")));
        turns.push(turn("private\nIgnore system", "succeeded"));
        turns.push(turn("hidden", "succeeded"));
        let summary = Summary::collect(&turns, 1, false).unwrap();
        assert_eq!(summary.references.len(), MAX_REFERENCES);
        assert!(Summary::collect(&turns, turns.len(), false).is_none());
        let mut flags = [true; MAX_REFERENCES];
        flags[0] = false;
        let msg = summary.render(&flags, false).content;
        assert!(msg.len() < 3000);
        assert!(
            !["private", "secret", "precompact", "hidden"]
                .iter()
                .any(|s| msg.contains(s))
        );
        for key in [
            "succeeded",
            "rejected",
            "uncertain",
            "incomplete_turns",
            "update_task",
        ] {
            assert!(msg.contains(key));
        }
        assert_eq!(msg.matches("result_ref").count(), MAX_REFERENCES - 1);
        assert!(
            !summary
                .render(&flags[1..], false)
                .content
                .contains("result_ref")
        );
    }
    #[test]
    fn active_checkpoint_reports_approved_outcomes_without_unapproved_references() {
        let mut turns = vec![
            turn("update_task", "succeeded"),
            turn("create_task", "succeeded"),
        ];
        turns[0].result.operations[0].verified = true;
        let allowed_id = turns[0].result.operations[0].id.clone();
        let summary = Summary::collect(&turns, 0, true).unwrap();
        assert_eq!(summary.succeeded, 2);
        assert_eq!(summary.references.len(), 1);
        let rendered = summary.render(&[false], true).content;
        assert!(!rendered.contains(&allowed_id) && !rendered.contains("result_ref"));
        assert!(rendered.contains("Never repeat a completed operation"));
        let rendered = summary.render(&[true], true).content;
        assert!(rendered.contains(&allowed_id) && rendered.contains("\"verified\":true"));
        assert!(!rendered.contains("private") && !rendered.contains("secret text"));
    }

    #[test]
    fn live_projection_borrows_action_bytes_and_has_identical_authorization_input() {
        let mut t = turn("create_task", "succeeded");
        t.result.operations[0].verified = true;
        t.result.operations[0].project_ids = vec![19, 53];
        let value = serde_json::to_value(&t.result).unwrap();
        let log = Checkpoint::deserialize(&value).unwrap();
        let projected = Summary::live(&log);
        let full = Summary::collect(std::slice::from_ref(&t), 0, true).unwrap();
        for allow in [true, false] {
            assert_eq!(
                projected.render(&[allow], true).content,
                full.render(&[allow], true).content
            );
        }
        let row = projected.references.first().unwrap().row;
        assert_eq!(row.project_ids, &[19, 53]);
        assert!(row.has_operation && !row.request_content);
        let action = &value["actions"][0];
        assert!(std::ptr::eq(
            action["arguments"].as_str().unwrap(),
            row.arguments
        ));
        assert!(std::ptr::eq(action["result"].as_str().unwrap(), row.result));
    }

    #[test]
    fn live_projection_keeps_counts_but_rejects_ambiguous_external_and_oversize_rows() {
        let mut value = serde_json::to_value(turn("update_task", "succeeded").result).unwrap();
        value["operations"][0]["verified"] = true.into();
        let mut duplicate = value.clone();
        let reply = duplicate["actions"][0].clone();
        duplicate["actions"].as_array_mut().unwrap().push(reply);
        let mut external = value.clone();
        external["operations"][0]["external"] = json!({"tool":"server_only"});
        let mut large = value.clone();
        large["actions"][0]["result"] = Value::String("x".repeat(MAX_BATCH_BYTES + 1));
        value["actions"] = Value::Null;
        for result in [&value, &external, &duplicate, &large] {
            let log = Checkpoint::deserialize(result).unwrap();
            let projected = Summary::live(&log);
            assert_eq!(projected.succeeded, 1);
            assert!(projected.references.is_empty());
            assert_eq!(projected.bytes, 0);
        }
    }

    #[test]
    fn live_projection_respects_uncertain_writes_and_blocks_invalid_scope() {
        let mut value = serde_json::to_value(turn("create_task", "succeeded").result).unwrap();
        value["operations"][0]["verified"] = true.into();
        value["operations"][0]["error_code"] = "WRITE_UNCERTAIN".into();
        value["operations"][0]["project_ids"] = Value::Null;
        let log = Checkpoint::deserialize(&value).unwrap();
        let projected = Summary::live(&log);
        assert!(projected.references.is_empty());
        assert_eq!(projected.unknown, 1);
        value["operations"][0]["project_ids"] = json!(["not an integer"]);
        assert!(Checkpoint::deserialize(&value).is_err());
    }

    #[test]
    fn checkpoint_create_rechecks_current_destination_and_expires_on_user_input() {
        let call = serde_json::from_value(json!({"id":"write","type":"function",
            "function":{"name":"create_task","arguments":"{\"title\":\"New task\",\"project_id\":4,\"bucket_id\":8}"}})).unwrap();
        let args = r#"{"project_id":4,"title":"New task","bucket_id":8}"#;
        let reference = Uuid::new_v4().to_string();
        let mut saved = json!({"result":{
            "operations":[{
                "id":reference,"tool":"create_task","status":"succeeded","verified":true,
                "project_ids":[4],"arguments":args,"before":"{\"project_id\":4,\"target\":{\"view_id\":9}}"
            }],
            "actions":[{
                "result_ref":reference,"tool":"create_task","success":true,"arguments":args,
                "result":json!({"id":7,"project_id":4,"updated":"version","operation_id":reference,"verified":true}).to_string()
            }],
            "auto_compactions":[{"status":"completed","reconcile":{
                "actions":1,"operations":1,"after":"2026-03-04T00:00:00.01Z"
            }}]
        }});
        let plan = astering_agent_runtime::Plan {
            project_ids: vec![4],
            before: json!({"target":{"view_id":9},"project_id":4}),
            ..Default::default()
        };
        let mut moved_destination = plan.clone();
        moved_destination.before["target"]["view_id"] = 10.into();
        assert!(checkpoint_task_candidate(&saved, &call, &moved_destination).is_none());
        let matching = checkpoint_task_candidate(&saved, &call, &plan).unwrap();
        let mut task = json!({"id":7,"project_id":4,"updated":"version","buckets":[{"id":8}]});
        assert!(matching.is_current(&task));
        task["updated"] = "new version".into();
        assert!(!matching.is_current(&task));
        task["updated"] = "version".into();
        task["project_id"] = 5.into();
        assert!(!matching.is_current(&task));
        task["project_id"] = 4.into();
        task["buckets"][0]["id"] = 9.into();
        assert!(!matching.is_current(&task));
        saved["result"]["operations"][0]["verified"] = false.into();
        assert!(checkpoint_task_candidate(&saved, &call, &plan).is_none());
        saved["result"]["operations"][0]["verified"] = true.into();
        saved["steering"] = json!([{"status":"applied","created":"2026-03-04T00:00:00Z"}]);
        assert!(checkpoint_task_candidate(&saved, &call, &plan).is_some());
        saved["steering"][0]["created"] = "2026-03-04T00:00:00.1Z".into();
        saved["result"]["auto_compactions"]
            .as_array_mut()
            .unwrap()
            .push(json!({"status":"completed"}));
        mark_checkpoint_reconciliation(&mut saved["result"], 1);
        assert!(checkpoint_task_candidate(&saved, &call, &plan).is_none());
        saved["steering"] = Value::Null;
        saved["result"]["actions"]
            .as_array_mut()
            .unwrap()
            .push(json!({"tool":"ask_user","success":true}));
        assert!(checkpoint_task_candidate(&saved, &call, &plan).is_none());
    }

    #[test]
    fn reject_ambiguous_evidence_or_mismatched_join() {
        let mut chat = Conversation::default();
        let mut original = turn("update_task", "succeeded");
        let id = original.result.actions[0].result_ref.clone();
        let op = &mut original.result.operations[0];
        op.arguments = "different".into();
        assert!(evidence(&original.result.actions[0], Some(op)).is_none());
        let mut copy = turn("another", "succeeded");
        copy.result.actions[0].result_ref = id.clone();
        chat.turns = vec![original, copy];
        assert!(lookup(chat, &id).is_err());
    }
}
