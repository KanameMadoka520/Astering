//! Native additions to the immutable .81 Drive contract.
use super::{Value, json};

pub(super) fn describe(doc: &mut Value) {
    let kind =
        json!({"type":"string","enum":["image","video","audio","document","archive","other"]});
    let id = json!({"type":"integer","minimum":1,"format":"int64"});
    let flag = json!({"type":"boolean"});
    let text = json!({"type":"string"});
    let models = &mut doc["components"]["schemas"];
    let count = json!({"type":"integer","minimum":0,"format":"int64"});
    models["DriveListBodyBody"]["properties"]["legacy_chat_count"] = json!({
        "type":"integer","minimum":0,"format":"int64",
        "description":"Personal session only. Encrypted legacy attachments on disk, outside the regular Drive totals. Available on request."
    });
    models["DriveLegacyChatPage"] = json!({
        "type":"object","additionalProperties":false,"required":["files","unavailable"],
        "properties":{
            "$schema":{"type":"string","readOnly":true},
            "files":{"type":"array","items":{
                "type":"object","additionalProperties":false,"required":["id","name","mime","size","conversation_id"],
                "properties":{
                    "conversation_id":{"type":"string","format":"uuid"},
                    "id":{"type":"string","pattern":"^[0-9a-f]{64}$"},
                    "name":text,"mime":text,"size":id
                }
            }},
            "unavailable":count
        }
    });
    let file = &mut models["DriveFile"]["properties"];
    file["file_type"] = kind.clone();
    file["temporary"] = flag.clone();
    file["in_use"] = json!({"type":"boolean","description":"An indexed holder is present. False is not authorization to delete."});
    let origin = json!({"type":"string","enum":["unknown","drive","temporary","task","project","avatar","chat","compass","import","copy","wellness"]});
    file["origin_kind"] = origin.clone();
    file["origin_title"] = text.clone();
    file["origin_url"] = text.clone();
    file["current_areas"] = json!({"type":"array","description":"Visible present-day use hints for older originals and saved meal photos. Never infer the original upload destination from this field.",
        "items":{"type":"string","enum":["task","project","chat","compass","avatar","wellness"]}});
    models["DriveUsage"]["properties"]["kind"]["enum"]
        .as_array_mut()
        .unwrap()
        .extend([json!("protected"), json!("wellness")]);
    models["DriveChange"]["properties"]["temporary"] = json!({"type":"boolean","description":"On edit, set or clear the private staging flag. Omit to keep the current value."});
    models["DriveChange"]["properties"]["confirm"]["description"] = json!(
        "Permanent deletion requires confirmation and an exact name. No confirmation can bypass an active reference."
    );
    models["ProjectFile"] = json!({
        "type":"object","additionalProperties":false,
        "required":["project_id","project_title","attachment_id","task_id","task_title","file","file_type","can_reuse","occurrences","attached"],
        "properties":{
            "project_id":id,"project_title":text,"task_id":id,"task_title":text,
            "attachment_id":id,"attached":{"type":"string","format":"date-time"},"can_reuse":flag,
            "file":{"$ref":"#/components/schemas/File"},"file_type":kind,"occurrences":id
        }
    });
    models["ProjectFilePage"] = json!({
        "type":"object","additionalProperties":false,"required":["files","total"],
        "properties":{
            "$schema":{"type":"string","readOnly":true},
            "files":{"type":"array","maxItems":60,"items":{"$ref":"#/components/schemas/ProjectFile"}},
            "total":{"type":"integer","minimum":0,"format":"int64"}
        }
    });
    models["ProjectFileReuse"] = json!({
        "type":"object","additionalProperties":false,
        "required":["project_id","file_id","attachment_id","source_task_id","task_id"],
        "properties":{"project_id":id,"file_id":id,"attachment_id":id,"source_task_id":id,"task_id":id}
    });
    let paths = &mut doc["paths"];
    if let Some(params) = paths["/drive/files"]["get"]["parameters"].as_array_mut() {
        params.extend([
            json!({"name":"include_legacy","in":"query","schema":flag,"description":"Include a private count of early chat attachments. Never scans conversation contents."}),
            json!({"name":"file_type","in":"query","schema":kind}),
            json!({"name":"origin","in":"query","schema":origin,"description":"Initial upload area. Independent of current references and of the temporary flag."}),
            json!({"name":"temporary","in":"query","schema":flag}),
            json!({"name":"orphan","in":"query","schema":flag,"description":"Include only unreferenced originals. Requires a personal session to verify encrypted history."}),
        ]);
    }
    paths["/drive/files"]["post"]["parameters"] = json!([{
        "name":"X-Astering-Drive-Destination","in":"header","schema":{"type":"string","enum":["drive","temporary","compass"]},
        "description":"Private upload entry point. Does not grant access to a space."
    }]);
    let failure = json!({"description":"Error","content":{"application/problem+json":{
        "schema":{"$ref":"#/components/schemas/VikunjaErrorModel"}}}});
    paths["/drive/legacy-chat"]["get"] = json!({
        "operationId":"drive-legacy-chat","security":[{"JWTKeyAuth":[]}],"tags":["drive"],
        "summary":"List my early encrypted attachments on demand, without copying files or revealing hidden context",
        "responses":{"200":{"description":"Visible legacy attachments. Use their original authenticated chat routes for downloads.","content":{"application/json":{"schema":{"$ref":"#/components/schemas/DriveLegacyChatPage"}}}},"default":failure}
    });
    paths["/drive/project-files"]["get"] = json!({
        "operationId":"drive-project-files","security":[{"JWTKeyAuth":[]}],"tags":["drive"],
        "summary":"Browse readable project attachments grouped by project and original",
        "parameters":[
            {"name":"project_id","in":"query","schema":id},
            {"name":"file_id","in":"query","schema":id,"description":"With project_id, page the tasks using this original."},
            {"name":"file_type","in":"query","schema":kind},
            {"name":"search","in":"query","schema":{"type":"string","maxLength":255}},
            {"name":"page","in":"query","schema":{"type":"integer","minimum":1,"maximum":1000000}}
        ],
        "responses":{"200":{"description":"Visible attachments only","content":{"application/json":{"schema":{"$ref":"#/components/schemas/ProjectFilePage"}}}},"default":failure}
    });
    paths["/drive/project-files/attach"]["post"] = json!({
        "operationId":"drive-reuse-project-file","security":[{"JWTKeyAuth":[]}],"tags":["drive"],
        "summary":"Reuse a live attachment in another task within the same writable project",
        "requestBody":{"required":true,"content":{"application/json":{"schema":{"$ref":"#/components/schemas/ProjectFileReuse"}}}},
        "responses":{"200":{"description":"Existing or new attachment","content":{"application/json":{"schema":{"$ref":"#/components/schemas/TaskAttachment"}}}},"default":failure}
    });
}
