//! Native v2 only. The client generator shares these response and input types.
use super::{Value, json};

fn object(properties: Value) -> Value {
    let required: Vec<_> = properties.as_object().unwrap().keys().cloned().collect();
    json!({"type":"object","additionalProperties":false,"properties":properties,"required":required})
}
fn reference(name: &str) -> Value {
    json!({"$ref":format!("#/components/schemas/Wellness{name}")})
}
fn array(name: &str) -> Value {
    json!({"type":"array","items":reference(name)})
}
fn nullable(value: &Value) -> Value {
    json!({"anyOf":[value,{"type":"null"}]})
}
fn page(name: &str) -> Value {
    object(json!({"items":array(name),"more":{"type":"boolean"}}))
}
fn query(name: &str, schema: &Value, required: bool) -> Value {
    json!({"name":name,"in":"query","required":required,"schema":schema})
}

pub(super) fn describe(doc: &mut Value) {
    let mode = json!({"type":"string","enum":["off","read","write"],"description":"Access to my own wellness journal in interactive conversations. Off by default."});
    if let Some(params) = doc["paths"]["/ai/prompt"]["get"]["parameters"].as_array_mut() {
        params.push(query("wellness", &mode, false));
    }
    let s = &mut doc["components"]["schemas"];
    s["ToolModules"]["properties"]["wellness"] = mode;
    let integer = json!({"type":"integer","format":"int64"});
    let id = json!({"type":"integer","format":"int64","minimum":1});
    let string = json!({"type":"string"});
    let boolean = json!({"type":"boolean"});
    let date = json!({"type":"string","format":"date"});
    let stamp = json!({"type":"string","format":"date-time"});
    let uuid = json!({"type":"string","format":"uuid"});
    let gallery = json!({"type":"array","items":uuid,"uniqueItems":true,
        "description":"Photo IDs in display order. Keep existing IDs and append staged IDs. Omit to preserve all, use [] to remove all. Mutually exclusive with legacy photo fields."});
    s["WellnessUpload"] = object(json!({"id":uuid}));
    let kind = json!({"type":"string","enum":["breakfast","lunch","dinner","snack","water"]});
    let reply = json!({"type":"string","enum":["text","arona"]});
    let kcal = nullable(&integer);
    s["WellnessPerson"] = object(json!({"id":id,"username":string,"name":string}));
    s["WellnessPeer"] = object(json!({"id":id,"username":string,"name":string,
        "incoming":nullable(&boolean),"outgoing":nullable(&boolean)}));
    s["WellnessPreferences"] = object(
        json!({"water_goal":{"type":"integer","minimum":0,"maximum":10000,
            "description":"Daily mL target, 0 to disable or 100 to 10000."},
        "preset":{"type":"string","enum":["balanced","energy","protein","variety","custom"]},
        "preference":{"type":"string","maxLength":800},"revision":integer}),
    );
    s["WellnessModel"] = object(json!({"model":string,"supports_image":boolean,"binding":string}));
    s["WellnessSettings"] = object(
        json!({"timezone":string,"today":date,"preferences":reference("Preferences"),
        "people":array("Peer"),"model":nullable(&reference("Model"))}),
    );
    s["WellnessLookup"] = object(json!({"username":string}));
    s["WellnessGrant"] =
        object(json!({"username":string,"allow_analysis":boolean,"previous":nullable(&boolean)}));
    s["WellnessRevision"] = object(json!({"revision":integer}));
    s["WellnessReceipt"] = object(json!({"id":id,"revision":integer}));
    s["WellnessDay"] = object(
        json!({"day":date,"water_ml":integer,"water_count":integer,"meal_count":integer,
        "breakfast":integer,"lunch":integer,"dinner":integer,"snack":integer,
        "kcal_low":kcal,"kcal_high":kcal,"kcal_count":integer}),
    );
    s["WellnessSummary"] = object(json!({"days":array("Day")}));
    s["WellnessComment"] = object(
        json!({"id":id,"initiator_id":id,"name":string,"username":string,"kind":reply,
        "body":string,"suggestion":string,"model":string,"used_image":boolean,"created_at":stamp,
        "entry_revision":integer,"kcal_low":kcal,"kcal_high":kcal}),
    );
    s["WellnessComments"] = page("Comment");
    s["WellnessMine"] = object(
        json!({"id":id,"kind":reply,"body":nullable(&string),"model":string,"created_at":stamp}),
    );
    s["WellnessHistory"] = page("Mine");
    s["WellnessEntry"] = object(
        json!({"id":id,"owner_id":id,"username":string,"name":string,
        "kind":kind,"description":string,"water_ml":integer,"kcal":kcal,"kcal_low":kcal,"kcal_high":kcal,
        "logged_at":stamp,"local_day":date,"revision":integer,"has_photo":boolean,"photo_ids":gallery,"can_analyze":boolean,
        "comments":array("Comment"),"more_comments":boolean}),
    );
    s["WellnessEntry"]["properties"]["photo_file_ids"] = json!({
        "type":"array","items":id,"description":"Owner only. Personal Drive originals in the same order as photo_ids. Never used as upload handles."
    });
    s["WellnessFeed"] = page("Entry");
    for (name, key, shape) in [
        ("WellnessNew", "client_id", &uuid),
        ("WellnessEdit", "revision", &integer),
    ] {
        let mut schema = json!({"type":"object","additionalProperties":false,
            "required":["kind","local_time",key],"properties":{
                "kind":kind,"local_time":{"type":"string","description":"Account wall time, YYYY-MM-DDTHH:mm."},
                "description":{"type":"string","maxLength":2000},"water_ml":integer,"kcal":kcal,
                "photo":{"type":"string","description":"Base64 JPEG, PNG, GIF, WebP or HEIC, up to 30 MiB decoded. Prefer multipart photo-entries."},
                "photo_ids":gallery,"clear_photo":boolean}});
        schema["properties"][key] = shape.clone();
        s[name] = schema;
    }
    s["WellnessText"] = object(
        json!({"client_id":uuid,"revision":integer,"body":{"type":"string","maxLength":1000}}),
    );
    s["WellnessAnalyze"] = object(
        json!({"client_id":uuid,"revision":integer,"language":{"type":"string","enum":["zh","en"]}}),
    );
    s["WellnessAnalyze"]["properties"]["model_binding"] = json!({"type":"string","pattern":"^[a-f0-9]{64}$",
        "description":"Pass the binding displayed in wellness settings. Optional only for pre-3.2 clients."});
    s["WellnessAnalyze"]["properties"]["follow"] = json!({"type":"boolean",
        "description":"Return progress for long jobs. Repeat the identical request with the same client_id while HTTP 202 is returned."});
    s["WellnessAnalysisStatus"] = object(json!({
        "phase":{"type":"string","enum":["reading","estimating","reviewing","synthesizing"]},
        "processed":integer,"total":integer}));
    s["WellnessId"] = object(json!({"id":id}));
    let quality = nullable(&json!({"type":"integer","minimum":1,"maximum":5}));
    let mean = nullable(&json!({"type":"number"}));
    let local = json!({"type":"string","description":"Account wall time, YYYY-MM-DDTHH:mm."});
    let rest = json!({"type":"string","enum":["night","nap","other"]});
    s["WellnessSleepItem"] = object(
        json!({"id":id,"revision":integer,"start_local":local,"end_local":local,
        "duration_minutes":integer,"timezone":string,"local_day":date,"quality":quality,"kind":rest,"description":string}),
    );
    s["WellnessSleepDay"] = object(
        json!({"day":date,"duration_minutes":integer,"night_minutes":integer,
        "nap_minutes":integer,"count":integer,"quality":mean}),
    );
    s["WellnessSleepPage"] = object(json!({"days":array("SleepDay"),"items":array("SleepItem")}));
    for (name, key, shape) in [
        ("WellnessSleepNew", "client_id", &uuid),
        ("WellnessSleepEdit", "revision", &id),
    ] {
        let mut schema = json!({"type":"object","additionalProperties":false,
          "required":["kind","start_local","end_local",key],"properties":{
             "kind":rest,"start_local":local,"end_local":local,"description":{"type":"string","maxLength":1000},"quality":quality}});
        schema["properties"][key] = shape.clone();
        s[name] = schema;
    }
    let period = json!({"type":"string","enum":["day","week","month","quarter","year","custom"]});
    let digest = json!({"type":"string","pattern":"^[a-f0-9]{64}$"});
    s["WellnessFacts"] = object(json!({"date_from":date,"date_until":date,"days":integer,
        "recorded_days":integer,"meal_days":integer,"water_days":integer,"sleep_days":integer,
        "meal_count":integer,"water_ml":integer,"water_count":integer,"breakfast":integer,"lunch":integer,
        "dinner":integer,"snack":integer,"kcal_count":integer,"kcal_low":kcal,"kcal_high":kcal,
        "sleep_minutes":integer,"night_minutes":integer,"nap_minutes":integer,
        "sleep_count":integer,"quality":mean}));
    s["WellnessSnapshot"] = object(
        json!({"current":reference("Facts"),"previous":reference("Facts"),
        "points":array("Facts"),"include_sleep":boolean,"sample_count":integer,"water_goal":integer}),
    );
    s["WellnessPreview"] = object(json!({"source_digest":digest,"facts":reference("Snapshot")}));
    s["WellnessReviewInput"] = json!({"type":"object","additionalProperties":false,
       "required":["client_id","period","date_from","date_until","include_sleep","language","source_digest","model_binding"],
       "properties":{"client_id":uuid,"period":period,"date_from":date,"date_until":date,"include_sleep":boolean,
        "language":{"type":"string","enum":["zh","en"]},"source_digest":digest,"model_binding":digest,
        "focus":{"type":"string","maxLength":600}}});
    s["WellnessReport"] = object(
        json!({"summary":string,"meals":string,"hydration":string,"sleep":string,
       "outlook":string,"actions":{"type":"array","items":string}}),
    );
    let metadata = json!({"id":id,"model":string,"period":period,"date_from":date,"date_until":date,
        "created_at":stamp,"include_sleep":boolean});
    s["WellnessReviewMeta"] = object(metadata.clone());
    s["WellnessReviewList"] = page("ReviewMeta");
    let mut detail = metadata;
    detail["facts"] = reference("Snapshot");
    detail["report"] = reference("Report");
    s["WellnessReview"] = object(detail);
    let cursor = vec![query("before_id", &id, false)];
    for (suffix, method, name, summary, body, response, mut params) in [
        (
            "sleep",
            "get",
            "sleep",
            "Read my sleep by wake date and list records for the last requested day",
            "",
            "SleepPage",
            vec![query("start", &date, true), query("end", &date, true)],
        ),
        (
            "sleep",
            "post",
            "create-sleep",
            "Record my sleep",
            "SleepNew",
            "Receipt",
            vec![],
        ),
        (
            "sleep/{id}",
            "put",
            "update-sleep",
            "Update my sleep if unchanged",
            "SleepEdit",
            "Receipt",
            vec![],
        ),
        (
            "sleep/{id}",
            "delete",
            "remove-sleep",
            "Delete my sleep if unchanged",
            "",
            "",
            vec![query("revision", &id, true)],
        ),
        (
            "reviews/preview",
            "get",
            "preview",
            "Preview my recorded totals and compare the preceding interval without a model call",
            "",
            "Preview",
            vec![
                query("date_from", &date, true),
                query("date_until", &date, true),
                query("include_sleep", &boolean, true),
            ],
        ),
        (
            "reviews",
            "get",
            "reviews",
            "List my private reviews",
            "",
            "ReviewList",
            cursor.clone(),
        ),
        (
            "reviews",
            "post",
            "generate-review",
            "Generate a private retrospective using my default model",
            "ReviewInput",
            "Id",
            vec![],
        ),
        (
            "reviews/{id}",
            "get",
            "review",
            "Read my saved review and figures",
            "",
            "Review",
            vec![],
        ),
        (
            "reviews/{id}",
            "delete",
            "remove-review",
            "Remove a saved review without deleting source entries",
            "",
            "",
            vec![],
        ),
        (
            "settings",
            "get",
            "settings",
            "Read my preferences and explicit journal grants",
            "",
            "Settings",
            vec![],
        ),
        (
            "settings",
            "put",
            "save",
            "Save private hydration and meal preferences",
            "Preferences",
            "Revision",
            vec![],
        ),
        (
            "people",
            "post",
            "lookup",
            "Look up one exact username for confirmation",
            "Lookup",
            "Person",
            vec![],
        ),
        (
            "shares/{id}",
            "put",
            "grant",
            "Share my entries with one account, optionally allowing model analysis",
            "Grant",
            "",
            vec![],
        ),
        (
            "shares/{id}",
            "delete",
            "revoke",
            "Revoke outgoing journal access",
            "",
            "",
            vec![],
        ),
        (
            "summary",
            "get",
            "summary",
            "Summarize my recorded days in an inclusive range of at most 400 days",
            "",
            "Summary",
            vec![query("start", &date, true), query("end", &date, true)],
        ),
        (
            "entries",
            "get",
            "entries",
            "List one of my days, the mutual circle, or a specific journal shared with me",
            "",
            "Feed",
            vec![
                query(
                    "scope",
                    &json!({"type":"string","enum":["mine","circle","shared"]}),
                    true,
                ),
                query("day", &date, false),
                query(
                    "entry_id",
                    &json!({"type":"integer","minimum":1,"format":"int64",
                    "description":"Locate one of my own entries on this day. Requires scope=mine and no cursor."}),
                    false,
                ),
                query(
                    "category",
                    &json!({"type":"string","enum":["food","water"]}),
                    false,
                ),
                query("owner_id", &id, false),
                query("before_time", &stamp, false),
                query("before_id", &id, false),
            ],
        ),
        (
            "entries",
            "post",
            "create",
            "Record a meal or water for my account",
            "New",
            "Receipt",
            vec![],
        ),
        (
            "entries/{id}",
            "put",
            "update",
            "Edit my entry if unchanged",
            "Edit",
            "Receipt",
            vec![],
        ),
        (
            "entries/{id}",
            "delete",
            "delete",
            "Remove my entry and associated comments and image",
            "",
            "",
            vec![query("revision", &id, true)],
        ),
        (
            "entries/{id}/photo",
            "get",
            "photo",
            "Read an authorized meal photograph",
            "",
            "blob",
            vec![query("photo_id", &uuid, false)],
        ),
        (
            "photo-uploads/{id}",
            "delete",
            "discard-photo",
            "Discard one of my own uncommitted meal photographs",
            "",
            "",
            vec![],
        ),
        (
            "entries/{id}/comments",
            "get",
            "comments",
            "Read visible comments on a meal or drink",
            "",
            "Comments",
            cursor.clone(),
        ),
        (
            "entries/{id}/comments",
            "post",
            "comment",
            "Comment on a visible entry",
            "Text",
            "Id",
            vec![],
        ),
        (
            "entries/{id}/analyze",
            "post",
            "analyze",
            "Post Arona's meal analysis using my own authorized default model",
            "Analyze",
            "Id",
            vec![],
        ),
        (
            "comments",
            "get",
            "history",
            "List comments initiated by me, hiding content after access is revoked",
            "",
            "History",
            cursor,
        ),
        (
            "comments/{id}",
            "delete",
            "remove-comment",
            "Delete a comment initiated by me",
            "",
            "",
            vec![],
        ),
    ] {
        if suffix.contains("{id}") {
            let key = if name == "discard-photo" { &uuid } else { &id };
            params.push(json!({"name":"id","in":"path","required":true,"schema":key}));
        }
        let mut op = json!({"operationId":format!("wellness-{name}"),"summary":summary,
            "tags":["wellness"],"security":[{"JWTKeyAuth":[]}],"parameters":params,
            "responses":{"default":{"description":"Error","content":{"application/problem+json":{
                "schema":{"$ref":"#/components/schemas/VikunjaErrorModel"}}}}}});
        if !body.is_empty() {
            op["requestBody"] =
                json!({"required":true,"content":{"application/json":{"schema":reference(body)}}});
        }
        let status = if response.is_empty() {
            "204"
        } else if matches!(
            name,
            "create" | "comment" | "analyze" | "create-sleep" | "generate-review"
        ) {
            "201"
        } else {
            "200"
        };
        op["responses"][status] = match response {
            "" => json!({"description":"No content"}),
            "blob" => {
                json!({"description":"Journal photo","content":{"image/*":{"schema":{"type":"string","format":"binary"}}}})
            }
            _ => {
                json!({"description":"OK","content":{"application/json":{"schema":reference(response)}}})
            }
        };
        if name == "analyze" {
            op["responses"]["202"] = json!({"description":"Analysis in progress, repeat the same request to follow",
                "content":{"application/json":{"schema":reference("AnalysisStatus")}}});
        }
        doc["paths"][format!("/wellness/{suffix}")][method] = op;
    }
    for (path, method, operation, label, input, status) in [
        (
            "/wellness/photo-uploads",
            "post",
            "wellness-upload-photo",
            "Stage one meal photo for up to 24 hours. Save the meal with the ordered photo_ids.",
            "",
            "201",
        ),
        (
            "/media/convert-photo",
            "post",
            "convert-camera-photo",
            "Convert a HEIC photograph to a JPEG without retaining it",
            "",
            "200",
        ),
        (
            "/wellness/photo-entries",
            "post",
            "wellness-create-photo",
            "Record my meal with a binary photograph",
            "New",
            "201",
        ),
        (
            "/wellness/photo-entries/{id}",
            "put",
            "wellness-update-photo",
            "Edit my meal and replace its photograph if unchanged",
            "Edit",
            "200",
        ),
    ] {
        let mut fields = json!({"file":{"type":"string","format":"binary","description":"One photo, up to 30 MiB."}});
        let mut params = vec![];
        if !input.is_empty() {
            fields["entry"] = json!({"type":"string","description":format!("Wellness{input} as JSON, excluding photo, photo_ids and clear_photo.")});
        }
        let convert = operation == "convert-camera-photo";
        if convert {
            params.push(query(
                "max_edge",
                &json!({"type":"integer","minimum":64,"maximum":4096,
                "description":"Maximum JPEG edge in pixels. Defaults to 4096, never upscales."}),
                false,
            ));
        }
        if path.contains("{id}") {
            params.push(json!({"name":"id","in":"path","required":true,"schema":id}));
        }
        let success = if convert {
            json!({"description":"Converted photo","content":{"image/jpeg":{"schema":{"type":"string","format":"binary"}}}})
        } else if input.is_empty() {
            json!({"description":"Staged photo","content":{"application/json":{"schema":reference("Upload")}}})
        } else {
            json!({"description":"OK","content":{"application/json":{"schema":reference("Receipt")}}})
        };
        doc["paths"][path][method] = json!({
            "operationId":operation,"summary":label,"security":[{"JWTKeyAuth":[]}],
            "tags":[if convert {"media"} else {"wellness"}],"parameters":params,
            "requestBody":{"required":true,"content":{"multipart/form-data":{"schema":object(fields)}}},
            "responses":{(status):success,"default":{"description":"Error","content":{"application/problem+json":{
                "schema":{"$ref":"#/components/schemas/VikunjaErrorModel"}}}}}
        });
    }
}
