//! Adapt the immutable .81 input once, before selecting installed routes,
//! converting dialects or resolving standalone schemas. The SDK uses the
//! unfiltered catalog, so it is independent of one deployment's settings.
use super::{ERROR, StatusCode, Value, admin, json, time};

pub(super) fn module(path: &str) -> Option<&'static str> {
    match path {
        "/admin/invite-links"
        | "/admin/invite-links/{id}"
        | "/admin/teams"
        | "/invite-links/check" => Some("invitations"),
        p if p.starts_with("/admin/") => Some("administration"),
        p if p.starts_with("/time-entries") || p.ends_with("/time-entries") => {
            Some("time_tracking")
        }
        _ => None,
    }
}

pub(super) fn catalog(source: &str) -> Result<Value, StatusCode> {
    let mut doc: Value = serde_json::from_str(source).map_err(|_| ERROR)?;
    let v2 = doc.get("openapi").is_some();
    doc["info"]["version"] = json!(env!("CARGO_PKG_VERSION"));
    if v2 {
        doc["info"]["license"] = json!({
            "name": env!("CARGO_PKG_LICENSE"),
            "url":"https://github.com/KanameMadoka520/Astering/blob/main/LICENSE"
        });
        doc["info"]["description"] = json!(format!(
            "Use GET /info to discover this site's astering_modules. A module makes operations available. The authenticated account still needs the required role and project access.\n\n{}",
            doc["info"]["description"].as_str().ok_or(ERROR)?
        ));
        let auth = &mut doc["components"]["securitySchemes"];
        auth["JWTKeyAuth"]["description"] =
            json!("User session issued by /api/v2/login or a configured sign-in provider.");
        auth["APITokenAuth"]["description"] =
            json!("A scoped Astering API token created at /api/v2/tokens.");
        doc["components"]["schemas"]["Connection"]["properties"]["fallback_keys"] = json!({
            "type":"array",
            "maxItems":7,
            "description":"Ordered backup credentials for a chat connection with a primary key. Omit to keep the saved list at the same endpoint and protocol. Send an empty array to remove all backups. Saved keys are returned as slot IDs only.",
            "items":{
                "type":"object","additionalProperties":false,"required":["id"],
                "properties":{
                    "id":{"type":"string","minLength":1,"maxLength":80,"pattern":"^[A-Za-z0-9_-]+$"},
                    "api_key":{"type":"string","maxLength":4096,"writeOnly":true,
                        "description":"Required for a new ID. Omit or leave empty to keep the secret for an existing ID at the same endpoint and protocol."}
                }
            }
        });
        doc["paths"]["/system/mail-settings/test"] = json!({"post": {
            "operationId":"system-test-mail",
            "summary":"Send a test email",
            "description":"Requires a site-settings administrator session. Uses only the reviewed, saved SMTP revision. Pass 0 when configuration comes from the deployment environment. A 204 confirms SMTP acceptance. Inbox delivery depends on the relay and recipient.",
            "security":[{"JWTKeyAuth":[]}],
            "requestBody":{"required":true,"content":{"application/json":{"schema":{
                "type":"object","additionalProperties":false,"required":["recipient","revision"],
                "properties":{
                    "recipient":{"type":"string","format":"email","maxLength":320},
                    "revision":{"type":"integer","format":"int64","minimum":0}
                }
            }}}},
            "responses":{
                "204":{"description":"The SMTP relay accepted the test email."},
                "401":{"description":"A valid session is required."},
                "403":{"description":"Site-settings administrator permission is required."},
                "409":{"description":"Reload the saved configuration before testing."},
                "422":{"description":"Invalid input or SMTP is disabled."},
                "429":{"description":"Another test is in progress or still in its cooldown."},
                "500":{"description":"Could not read the saved configuration."},
                "502":{"description":"The test failed or the relay did not confirm delivery."},
                "504":{"description":"The test deadline elapsed and delivery may be unknown."}
            }
        }});
        time::describe(&mut doc)?;
        super::compass::describe(&mut doc)?;
        super::drive::describe(&mut doc);
        super::wellness::describe(&mut doc);
        super::notes::describe(&mut doc);
        crate::live::navigation_schema(&mut doc);
        let chat = &mut doc["components"]["schemas"]["RunInput"]["properties"];
        if !chat["attachment_ids"].is_object() {
            return Err(ERROR);
        }
        chat["read_text_attachment_ids"] = json!({
            "type":"array","maxItems":16,"items":{"type":"string","pattern":"^[a-f0-9]{64}$"},
            "description":"Only for a conversation message. Explicitly allow the current model to read the first 64,000 bytes of each selected UTF-8 text or JSON attachment. IDs must also be in attachment_ids. Unselected files in the message provide metadata only."
        });
        let run = &mut doc["components"]["schemas"]["Automation-runRequest"]["properties"];
        if !run["request_id"].is_object() {
            return Err(ERROR);
        }
        run["plan_revision"] = json!({
            "type":"integer", "format":"int64", "minimum":1,
            "description":"Use the revision shown when Run was first pressed. Keep the same request_id and plan_revision across retries. A prior receipt still wins. A new run against a changed plan returns 409 without starting."
        });
        for path in [
            "/ai/automations",
            "/notes",
            "/compass/spaces/{space}/entries",
            "/projects/{project}/tasks",
            "/projects/{project}/tasks/bulk",
        ] {
            let operation = &mut doc["paths"][path]["post"];
            if !operation["operationId"].is_string() {
                return Err(ERROR);
            }
            if operation["parameters"].is_null() {
                operation["parameters"] = json!([]);
            }
            // Same SDK operation, response, scopes and request. The alias
            // refuses missing keys and cannot match an old create handler.
            operation["x-astering-receipt-path"] = json!(format!("{path}/with-receipt"));
            operation["parameters"].as_array_mut().ok_or(ERROR)?.push(json!({
                "name":"Idempotency-Key","in":"header","required":false,
                "description":"Use a new UUID v4 per creation. If /info advertises creation_receipt_paths, append /with-receipt to require this header even during a downgrade. Never retry a protected creation at the unprotected path. If the response is lost, reuse the same key only for the same account, destination and unchanged submission within 10 minutes. A confirmed retry returns 201 and the original record. Check the list before submitting a fresh creation.",
                "schema":{"type":"string","format":"uuid"}
            }));
            // Compass also uses 409 for conflicting revisions or image references.
            if operation["responses"]["409"].is_null() {
                operation["responses"]["409"] = json!({});
            }
            operation["responses"]["409"]["description"] = json!(
                "The submission conflicts with current data, image references or an earlier request. Check the current records before retrying."
            );
            if path == "/ai/automations" {
                operation["responses"]["409"]["description"] = json!(
                    "The plan was changed or removed, the creation key conflicts or the plan limit was reached. Read the directory before proceeding."
                );
                operation["responses"]["503"] = json!({
                    "description":"Schedule storage is unavailable. Check the directory before retrying the original creation."
                });
            } else {
                operation["responses"]["503"] = json!({
                    "description":"The schema for confirming creations is not installed. No record was added."
                });
            }
        }
        let push = &mut doc["paths"]["/user/push/bark/test"]["post"];
        if !push["operationId"].is_string() {
            return Err(ERROR);
        }
        push["parameters"] = json!([{
            "name":"If-Match","in":"header","required":false,
            "description":"Pass the saved settings.revision as one strong quoted decimal tag to test only the reviewed destination. Omit for legacy clients.",
            "schema":{"type":"string","example":"\"17\""}
        }]);
        push["responses"]["412"] = json!({
            "description":"The supplied tag does not match the saved settings. No delivery was reserved or sent."
        });
        let preview = &mut doc["paths"]["/drive/files/{file}/preview"]["get"];
        let params = preview["parameters"].as_array_mut().ok_or(ERROR)?;
        params.push(json!({
            "name":"size","in":"query","description":"Maximum width in pixels for sm, md, lg and xl is 100, 200, 400 and 800 respectively.",
            "schema":{"type":"string","enum":["sm","md","lg","xl"],"default":"sm"}
        }));
        params.push(json!({"name":"If-None-Match","in":"header","schema":{"type":"string"}}));
        preview["responses"]["200"] = json!({
            "description":"A bounded thumbnail. Animated images use GIF. Static images use PNG for transparency or JPEG for opaque pixels.",
            "headers":{"ETag":{"schema":{"type":"string"}}},
            "content":{
                "image/jpeg":{"schema":{"type":"string","format":"binary"}},
                "image/gif":{"schema":{"type":"string","format":"binary"}},
                "image/png":{"schema":{"type":"string","format":"binary"}}
            }
        });
        preview["responses"]["304"] =
            json!({"description":"The authorized thumbnail is unchanged."});
    } else {
        doc["host"] = json!("");
        doc["schemes"] = json!([]);
        doc["info"]["description"] = json!(
            "Astering API v1 supports existing clients. For new integrations use /api/v2/docs.\n\nUse a session bearer token or a scoped API token. Paginated lists return x-pagination-total-pages and x-pagination-result-count. Check both the HTTP status and the error code."
        );
    }
    admin::describe(&mut doc, v2)?;
    if v2 {
        grant_revisions(&mut doc)?;
        let position = &mut doc["paths"]["/tasks/{task}/position"]["put"];
        position["parameters"].as_array_mut().ok_or(ERROR)?.push(json!({
            "name":"X-Astering-List-Order","in":"header","required":false,
            "description":"Guard a flat list move. Send one JSON object with project_id, query (URL-encoded page, per_page=50, sort_by=position, order_by=asc, optional secondary sort, completion filter, filter_include_nulls and filter_timezone), task_ids (this page before the move) and to (zero-based destination). When moving to the first or last row also supply the adjacent page's previous or next task ID if present. A stale page or wrong placement returns 409 and rolls back.",
            "schema":{"type":"string","maxLength":4096}
        }));
        position["responses"]["409"] = json!({"description":"The displayed list no longer matches the requested move. Refresh the list before choosing a destination."});
        let board = &mut doc["paths"]["/projects/{project}/views/{view}/buckets/tasks"]["get"];
        board["parameters"].as_array_mut().ok_or(ERROR)?.push(json!({
            "name":"X-Astering-Board", "in":"header", "required":false,
            "description":"Opt in to sharing duplicate relation descriptions within this response. Without this header each relation retains its text.",
            "schema":{"type":"string","enum":["shared-descriptions-v1"]}
        }));
        doc["components"]["schemas"]["BucketsWithTasksBodyBody"]["properties"]["shared_relation_descriptions"] = json!({
            "type":"boolean", "readOnly":true,
            "description":"Only when true, restore a missing related_tasks description from the top-level task with matching id and project_id in these items. Never borrow from another response or cached task. An explicit empty string stays empty."
        });
        let calendar = &mut doc["paths"]["/tasks/calendar"]["get"];
        calendar["parameters"].as_array_mut().ok_or(ERROR)?.push(json!({
            "name":"X-Astering-Calendar-Pages","in":"header",
            "description":"An interactive account may request adjacent pages from this same authorized calendar snapshot. Other clients can ignore this hint. The requested page always uses the ordinary pagination rules.",
            "schema":{"type":"integer","minimum":1,"maximum":16,"default":1}
        }));
        let result = &mut doc["components"]["schemas"]["CalendarTasksResponse"]["properties"];
        if !result["items"].is_object() {
            return Err(ERROR);
        }
        result["following_pages"] = json!({
            "description":"Optional subsequent pages, in order, using the same metadata. Advance by one plus the number actually returned. The server may supply fewer pages to bound memory.",
            "type":"array","maxItems":15,
            "items":{"type":"array","items":{"$ref":"#/components/schemas/CalendarTask"}}
        });
        doc["components"]["schemas"]["VikunjaInfos"]["properties"]["conversation_history_window"] = json!({
            "type":"boolean","readOnly":true,
            "description":"An optional history window is available on settled conversations. Full detail is unchanged."
        });
        doc["paths"]["/ai/conversations/{id}"]["get"]["x-astering-history-window"] = json!({
            "path":"/ai/conversations/{id}/history-window",
            "method":"GET",
            "description":"Omit start and revision for the most recent page. For earlier pages send a zero-based start and the same revision. Discard old pages and reopen on HTTP 409. Never treat a partial page as full detail.",
            "response":{"$ref":"#/components/schemas/ConversationHistoryWindow"},
            "limit":{"minimum":1,"maximum":40,"default":16}
        });
        doc["components"]["schemas"]["ConversationHistoryWindow"] = json!({
            "type":"object","required":["mode","total_turns","start","revision","conversation"],
            "properties":{
                "mode":{"type":"string","enum":["window","full"]},
                "total_turns":{"type":"integer","minimum":0},
                "start":{"type":"integer","minimum":0},
                "revision":{"type":"string","pattern":"^(?:[0-9a-f]{64})?$"},
                "conversation":{"$ref":"#/components/schemas/Conversation"}
            }
        });
        doc["components"]["schemas"]["VikunjaInfos"]["properties"]["creation_receipt_paths"] = json!({
            "type":"boolean","readOnly":true,
            "description":"An operation with x-astering-receipt-path accepts the same payload and authorization at that path. The alias requires Idempotency-Key. Do not retry at the original path after a downgrade."
        });
        doc["components"]["schemas"]["VikunjaInfos"]["properties"]["automation_creation_receipts"] = json!({
            "type":"boolean","readOnly":true,
            "description":"Automation creation accepts a UUID v4 Idempotency-Key scoped to one account and unchanged submission for 10 minutes."
        });
        doc["components"]["schemas"]["VikunjaInfos"]["properties"]["task_creation_receipts"] = json!({
            "type":"boolean","readOnly":true,
            "description":"Single and bulk task creation accept Idempotency-Key UUID v4 for an explicit retry of the same ordered payload and project within 10 minutes."
        });
        doc["components"]["schemas"]["VikunjaInfos"]["properties"]["routine_check_in_guards"] = json!({
            "type":"boolean","readOnly":true,
            "description":"This server supports conditional check-in and undo with the observed amount and completion timestamp."
        });
        doc["components"]["schemas"]["VikunjaInfos"]["properties"]["routine_progress_guards"] = json!({
            "type":"boolean","readOnly":true,
            "description":"This server supports conditional updates to the absolute progress of a task routine."
        });
        let check = &mut doc["components"]["schemas"]["Task-routine-check-inRequest"]["properties"];
        if !check.is_object() {
            return Err(ERROR);
        }
        check["expected_current_amount"] = json!({
            "type":"integer","minimum":0,"maximum":9_007_199_254_740_991_i64,
            "description":"Pass with revision and expected_completed_at to apply only to the period you saw. A change returns 409 without writing."
        });
        check["expected_completed_at"] = json!({
            "type":"string","format":"date-time",
            "description":"Copy routine.completed_at exactly with UTC precision. Supply revision and expected_current_amount as well. Incomplete periods use 0001-01-01T00:00:00Z."
        });
        let progress =
            &mut doc["components"]["schemas"]["Task-routine-progressRequest"]["properties"];
        if !progress.is_object() {
            return Err(ERROR);
        }
        progress["expected_current_amount"] = json!({
            "type":"integer","format":"int64","minimum":0,"maximum":9_007_199_254_740_991_i64,
            "description":"Pass with expected_completed_at to apply only to the progress you saw. A changed period, configuration or observed value returns 409 without writing."
        });
        progress["expected_completed_at"] = json!({
            "type":"string","format":"date-time",
            "description":"Copy routine.completed_at exactly in UTC, including fractional seconds. Supply expected_current_amount as well. Incomplete periods use 0001-01-01T00:00:00Z."
        });
        let control = &mut doc["components"]["schemas"]["ShareControl"]["properties"];
        if !control.is_object() {
            return Err(StatusCode::INTERNAL_SERVER_ERROR);
        }
        control["revoke_only"] = json!({
            "type":"boolean",
            "description":"The site restricts this model connection. Existing grants can be revoked, but cannot be issued or used."
        });
    }
    // Edit prose only. Protocol field names, legacy headers, URI schemes,
    // paths, component refs, operation IDs and attribution must survive.
    copy_edit(&mut doc, v2);
    Ok(doc)
}

fn grant_revisions(doc: &mut Value) -> Result<(), StatusCode> {
    for (name, schema) in [
        ("user", "UserWithPermission"),
        ("team", "TeamWithPermission"),
    ] {
        let fields = &mut doc["components"]["schemas"][schema]["properties"];
        if !fields["permission"].is_object() {
            return Err(ERROR);
        }
        fields["grant_revision"] = json!({
            "type":"string","readOnly":true,
            "description":"Optional opaque version of this direct project grant. Pass the entire quoted value unchanged as If-Match when updating or revoking it."
        });
        let path = format!("/projects/{{project}}/{name}s");
        let list = &mut doc["paths"][&path]["get"];
        list["parameters"].as_array_mut().ok_or(ERROR)?.push(json!({
            "name":"expand","in":"query","required":false,
            "description":"Include grant_revision and group duplicate historical rows for the same recipient using the highest direct permission.",
            "schema":{"type":"string","enum":["grant_revision"]}
        }));
        let item = &mut doc["paths"][format!("{path}/{{{name}}}")];
        for verb in ["put", "delete"] {
            let op = &mut item[verb];
            op["parameters"].as_array_mut().ok_or(ERROR)?.push(json!({
                "name":"If-Match","in":"header","required":false,
                "description":"Restrict this operation to the direct grant reviewed in the expanded list. Older clients may omit the condition.",
                "schema":{"type":"string"}
            }));
            op["responses"]["412"] = json!({
                "description":"The grant changed or no longer exists. No change was applied. Reload and verify access before retrying."
            });
        }
    }
    Ok(())
}

fn copy_edit(node: &mut Value, v2: bool) {
    match node {
        Value::Array(list) => list.iter_mut().for_each(|v| copy_edit(v, v2)),
        Value::Object(map) => {
            for (key, v) in map {
                if matches!(key.as_str(), "summary" | "description")
                    && let Value::String(s) = v
                {
                    if s.contains("vikunja.io")
                        || s.contains("licensed")
                        || s.contains("license availability")
                        || s.contains("Vikunja")
                        || s.contains("vikunja")
                    {
                        *s = clean(s, v2);
                    }
                } else {
                    copy_edit(v, v2);
                }
            }
        }
        _ => {}
    }
}

fn clean(text: &str, v2: bool) -> String {
    let mut s = text
        .replace(" See https://vikunja.io/docs/filters for the filter language.", "")
        .replace(" See https://vikunja.io/docs/filters.", "")
        .replace("; see https://vikunja.io/docs/errors/", ".")
        .replace(" See https://vikunja.io/docs/webhooks/#signing.", "")
        .replace(" Check out https://vikunja.io/docs/filters for a full explanation of the feature.", "")
        .replace(" Check out https://vikunja.io/docs/filters for a full explanation.", "")
        .replace(" Check out the docs about how to use this: https://vikunja.io/docs/webhooks/#signing", "")
        .replace("a Vikunja or Astering export zip", "a compatible export ZIP")
        .replace("vikunja-file", "a legacy export archive")
        .replace("licensed administration", "instance administration")
        .replace("licensed capabilities", "deployment operator rights")
        .replace("licensed instance-admin roles", "instance-admin roles")
        .replace("licensed admin features", "instance administration")
        .replace("licensed admin gates", "instance-administrator roles")
        .replace("Read-only flags; instance_admin does not imply license availability.", "Read-only flags. An instance administrator does not automatically have deployment operator rights.");
    if !v2 {
        s = s
            .replace("Vikunjda data export", "legacy data export")
            .replace("Vikunja", "Astering")
            .replace("vikunja", "Astering");
    }
    s
}
