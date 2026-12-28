use super::{ERROR, StatusCode, Value, json, native};

const ENTRY: &str = "/time-entries/{id}";
const START: &str = "/time-entries";
const STOP: &str = "/time-entries/timer/stop";

pub(super) fn describe(doc: &mut Value) -> Result<(), StatusCode> {
    let schema = &mut doc["components"]["schemas"];
    schema["TimeEntryReadBody"]["properties"]["max_permission"]["description"] = json!(
        "Access to the current project. 0 read, 1 write, 2 administrator. Only the time entry's author can edit or delete it."
    );
    for key in ["TimeEntry", "TimeEntryReadBody"] {
        schema[key]["properties"]["start_time"]["description"] =
            json!("Start instant with a UTC offset. A running timer cannot start in the future.");
    }
    for (path, methods) in doc["paths"].as_object_mut().ok_or(ERROR)? {
        if native::module(path) != Some("time_tracking") {
            continue;
        }
        for (verb, op) in methods.as_object_mut().ok_or(ERROR)? {
            let path = path.as_str();
            let verb = verb.as_str();
            op["x-astering-module"] = json!("time_tracking");
            let scope = match (path, verb) {
                (START, "get") => "time_entries.read_all",
                (START, "post") => "time_entries.create",
                (STOP, _) => "time_entries.timer_stop",
                (ENTRY, "get") => "time_entries.read_one",
                (ENTRY, "delete") => "time_entries.delete",
                (ENTRY, _) => "time_entries.update",
                ("/tasks/{task_id}/time-entries", _) => "tasks.time_entries",
                ("/projects/{project_id}/time-entries", _) => "projects.time_entries",
                _ => return Err(ERROR),
            };
            op["x-astering-token-scope"] = json!(scope);
            let detail = match (path, verb) {
                (START, "post") => {
                    "Log work against one readable project or task. The author comes from authentication. A null or omitted end_time starts a timer and atomically ends the previous one, including a timer hidden by lost access. Conditions apply only when starting a timer. Completed entries can overlap and leave the timer running."
                }
                (STOP, _) => {
                    "Stop the caller's current visible timer. A missing or inaccessible timer returns 404. Hidden records are never returned."
                }
                (ENTRY, "put") => {
                    "Replace your own entry. Both the original and new targets must be readable. Omitting both target IDs preserves the current target. Omitting start_time preserves the original start. Completed entries cannot be reopened."
                }
                (ENTRY, "patch") => {
                    "Change your own entry. Both targets must be readable. Use merge patch or JSON Patch on task_id, project_id, start_time, end_time and comment. Only test can address id, user_id, updated or created. Completed entries cannot be reopened."
                }
                (ENTRY, "delete") => {
                    "Delete your own entry on a readable project or task. Deleting a running timer discards it."
                }
                (ENTRY, "get") => {
                    "Read one entry on a readable project or task. The ETag covers the entry and the caller's current project permission."
                }
                _ => op["description"].as_str().unwrap_or_default(),
            };
            let sharing = if verb == "get" && path != ENTRY {
                "Link shares receive an empty list."
            } else {
                "Link shares are forbidden."
            };
            op["description"] = json!(format!(
                "{detail} Requires the time_tracking module. {sharing} API token scope is {scope}."
            ));
            if path == ENTRY || verb == "post" {
                conditional(op, path != ENTRY)?;
            }
            if verb == "patch" {
                let content = &mut op["requestBody"]["content"];
                content["application/merge-patch+json"]["schema"]["properties"]
                    .as_object_mut()
                    .ok_or(ERROR)?
                    .retain(|k, _| {
                        matches!(
                            k.as_str(),
                            "task_id" | "project_id" | "comment" | "start_time" | "end_time"
                        )
                    });
                content["application/merge-patch+shorthand"]["schema"] = json!({"type":"string","description":"Text shorthand for the same writable fields."});
                content["application/json-patch+json"]["schema"] = json!({
                    "type":"array","minItems":1,"maxItems":64,
                    "items":{"type":"object","required":["op","path"],"properties":{
                        "op":{"type":"string","enum":["add","replace","remove","test"]},
                        "path":{"type":"string","enum":["/task_id","/project_id","/comment","/start_time","/end_time","/id","/user_id","/updated","/created"]},
                        "value":{}
                    }}
                });
            }
        }
    }
    Ok(())
}

fn conditional(op: &mut Value, timer: bool) -> Result<(), StatusCode> {
    if op.get("parameters").is_none() {
        op["parameters"] = json!([]);
    }
    let params = op["parameters"].as_array_mut().ok_or(ERROR)?;
    params.retain(|p| p["in"] != "header");
    let subject = if timer {
        "the caller's current visible timer"
    } else {
        "the entry"
    };
    for (key, condition) in [
        (
            "If-Match",
            format!(
                "Require a strong ETag matching {subject}. Use the tag from GET /time-entries/{{id}}."
            ),
        ),
        (
            "If-None-Match",
            format!(
                "Require no matching ETag for {subject}. Use * to require that no such visible entry exists."
            ),
        ),
    ] {
        params.push(
            json!({"name":key,"in":"header","description":condition,"schema":{"type":"string"}}),
        );
    }
    let responses = &mut op["responses"];
    responses["412"] =
        json!({"description":"The supplied ETag condition failed. Reload before retrying."});
    if timer {
        responses["409"] = json!({"description":"Multiple historical timers are running. Resolve them individually."});
    } else if responses["200"]
        .get("headers")
        .and_then(|headers| headers.get("ETag"))
        .is_some()
    {
        responses["304"] = json!({"description":"The authorized representation is unchanged."});
    }
    Ok(())
}
