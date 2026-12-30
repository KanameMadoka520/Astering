//! Shared writing is opt-in per document. All collaboration operations require a user session.
use super::{Value, json};

fn object(properties: Value, required: &[&str]) -> Value {
    json!({"type":"object","additionalProperties":false,"properties":properties,"required":required})
}
fn reference(name: &str) -> Value {
    json!({"$ref":format!("#/components/schemas/Note{name}")})
}
fn array(name: &str) -> Value {
    json!({"type":"array","items":reference(name)})
}
pub(super) fn describe(doc: &mut Value) {
    let s = &mut doc["components"]["schemas"];
    let integer = json!({"type":"integer","format":"int64","minimum":0});
    let id = json!({"type":"integer","format":"int64","minimum":1});
    let text = json!({"type":"string"});
    let flag = json!({"type":"boolean"});
    let stamp = json!({"type":"string","format":"date-time"});
    let uuid = json!({"type":"string","format":"uuid"});
    let role = json!({"type":"string","enum":["owner","editor","viewer"]});
    let person = reference("Contributor");
    s["NoteContributor"] = object(
        json!({"id":integer,"name":text,"username":text}),
        &["id", "name", "username"],
    );
    for (field, mut definition) in [
        ("role", role.clone()),
        ("shared", flag.clone()),
        ("owner", person.clone()),
        ("last_editor", person.clone()),
        ("member_count", id.clone()),
        ("collab_version", id.clone()),
    ] {
        definition["readOnly"] = json!(true);
        s["AsterNote"]["properties"][field] = definition;
    }
    s["AsterNoteSegment"]["properties"]["author"] =
        json!({"$ref":"#/components/schemas/NoteContributor","readOnly":true});
    s["NoteMember"] = object(
        json!({"user":person,"role":role,"joined_at":stamp}),
        &["user", "role", "joined_at"],
    );
    s["NoteCollaboration"] = object(
        json!({"version":id,"role":role,"members":array("Member")}),
        &["version", "role", "members"],
    );
    s["NoteMembershipChange"] = object(
        json!({"username":text,"user_id":id,"expected_version":id,
        "role":{"type":"string","enum":["viewer","editor","remove"]}}),
        &["username", "expected_version", "role"],
    );
    s["NoteLeave"] = object(json!({"expected_version":id}), &["expected_version"]);
    s["NoteActivity"] = object(
        json!({
            "id":id,"revision":integer,"author":person,"created":stamp,
            "kind":{"type":"string","enum":["created","edit","voice","import","assistant","grant","revoke","leave"]},
            "added":integer,"removed":integer,"before":text,"after":text,"title_changed":flag,"pin_changed":flag,
            "segment_id":id,"appended":flag,"subject":person,"role":{"type":"string","enum":["viewer","editor"]}
        }),
        &[
            "id", "revision", "author", "created", "kind", "added", "removed",
        ],
    );
    s["NoteActivityPage"] = object(
        json!({"items":array("Activity"),"next_cursor":id,"has_more":flag}),
        &["items", "has_more"],
    );
    s["NoteSplice"] = object(
        json!({"from":integer,"to":integer,"insert":text}),
        &["from", "to", "insert"],
    );
    s["NotePatch"] = object(
        json!({"expected_revision":id,"client_id":uuid,"changes":array("Splice"),
        "title":text,"pinned":flag}),
        &["expected_revision", "client_id", "changes"],
    );
    s["NoteEditResult"] = object(
        json!({"revision":id,"updated":stamp,"content_bytes":integer,"title":text,"pinned":flag,"excerpt":text}),
        &[
            "revision",
            "updated",
            "content_bytes",
            "title",
            "pinned",
            "excerpt",
        ],
    );
    s["NoteDelta"] = object(
        json!({"revision":id,"author_id":integer,"client_id":uuid,"changes":array("Splice"),
        "title":text,"pinned":flag,"append":text}),
        &["revision", "author_id", "changes"],
    );
    s["NoteUpdates"] = object(
        json!({"revision":id,"segment_count":integer,"transcript_bytes":integer,"content_bytes":integer,
        "updated":stamp,"version":id,"role":role,"shared":flag,"member_count":id,"last_editor":person,
        "changes":array("Delta"),"reset":flag,"excerpt":text}),
        &[
            "revision",
            "segment_count",
            "transcript_bytes",
            "content_bytes",
            "updated",
            "version",
            "role",
            "shared",
            "member_count",
            "changes",
            "reset",
            "excerpt",
        ],
    );
    s["NotePresenceUpdate"] = object(
        json!({"session":uuid,"revision":id,"anchor":integer,"head":integer,"editing":flag,"leave":flag}),
        &["session", "revision"],
    );
    s["NotePeer"] = object(
        json!({"user":person,"revision":id,"anchor":integer,"head":integer,"editing":flag}),
        &["user", "revision", "editing"],
    );
    s["NotePresence"] = object(
        json!({"peers":array("Peer"),"revision":id,"version":id,"segment_count":integer}),
        &["peers", "revision", "version", "segment_count"],
    );
    if let Some(params) = doc["paths"]["/notes"]["get"]["parameters"].as_array_mut() {
        params.push(json!({"name":"scope","in":"query","schema":{"type":"string","enum":["all","mine","shared","incoming"]}}));
    }
    if let Some(params) = doc["paths"]["/notes/{id}"]["delete"]["parameters"].as_array_mut() {
        params.push(json!({"name":"expected_segments","in":"query","schema":integer,"description":"Abort if another contributor appended a transcript since confirmation."}));
    }
    for (suffix, method, operation, label, input, output) in [
        (
            "collaboration",
            "get",
            "note-collaboration",
            "Read document members and my role",
            "",
            "Collaboration",
        ),
        (
            "members",
            "put",
            "note-member-update",
            "Share by exact username or update an existing member (owner only)",
            "MembershipChange",
            "Collaboration",
        ),
        (
            "leave",
            "post",
            "note-collaboration-leave",
            "Leave a shared document",
            "Leave",
            "",
        ),
        (
            "activity",
            "get",
            "note-activity",
            "Read contributions since joining, newest first",
            "",
            "ActivityPage",
        ),
        (
            "edits",
            "post",
            "note-edit",
            "Commit ordered non-overlapping UTF-16 splices against a revision, with a unique ID per edit",
            "Patch",
            "EditResult",
        ),
        (
            "updates",
            "get",
            "note-updates",
            "Fetch changes after a confirmed revision or request a fresh snapshot",
            "",
            "Updates",
        ),
        (
            "presence",
            "post",
            "note-presence",
            "Exchange temporary presence and selection positions without text",
            "PresenceUpdate",
            "Presence",
        ),
    ] {
        let mut params = vec![json!({"name":"id","in":"path","required":true,"schema":id})];
        if suffix == "activity" {
            for name in ["before", "per_page"] {
                params.push(json!({"name":name,"in":"query","schema":id}));
            }
        } else if suffix == "updates" {
            params.push(json!({"name":"since","in":"query","required":true,"schema":id}));
        }
        let mut op = json!({"operationId":operation,"summary":label,"tags":["notes"],"security":[{"JWTKeyAuth":[]}],
            "parameters":params,"responses":{"default":{"description":"Error","content":{"application/problem+json":{
                "schema":{"$ref":"#/components/schemas/VikunjaErrorModel"}}}}}});
        if !input.is_empty() {
            op["requestBody"] =
                json!({"required":true,"content":{"application/json":{"schema":reference(input)}}});
        }
        if output.is_empty() {
            op["responses"]["204"] = json!({"description":"Left the document"});
        } else {
            op["responses"]["200"] = json!({"description":"OK","content":{"application/json":{"schema":reference(output)}}});
        }
        doc["paths"][format!("/notes/{{id}}/{suffix}")][method] = op;
    }
}
