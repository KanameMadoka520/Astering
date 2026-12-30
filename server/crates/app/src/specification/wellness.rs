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
    let s = &mut doc["components"]["schemas"];
    let integer = json!({"type":"integer","format":"int64"});
    let id = json!({"type":"integer","format":"int64","minimum":1});
    let string = json!({"type":"string"});
    let boolean = json!({"type":"boolean"});
    let date = json!({"type":"string","format":"date"});
    let stamp = json!({"type":"string","format":"date-time"});
    let uuid = json!({"type":"string","format":"uuid"});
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
    s["WellnessModel"] = object(json!({"model":string,"supports_image":boolean}));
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
        "logged_at":stamp,"local_day":date,"revision":integer,"has_photo":boolean,"can_analyze":boolean,
        "comments":array("Comment"),"more_comments":boolean}),
    );
    s["WellnessFeed"] = page("Entry");
    for (name, key, shape) in [
        ("WellnessNew", "client_id", &uuid),
        ("WellnessEdit", "revision", &integer),
    ] {
        let mut schema = json!({"type":"object","additionalProperties":false,
            "required":["kind","local_time",key],"properties":{
                "kind":kind,"local_time":{"type":"string","description":"Account wall time, YYYY-MM-DDTHH:mm."},
                "description":{"type":"string","maxLength":2000},"water_ml":integer,"kcal":kcal,
                "photo":{"type":"string","description":"Base64 encoded JPEG, PNG, GIF or WebP, up to 2 MiB."},
                "clear_photo":boolean}});
        schema["properties"][key] = shape.clone();
        s[name] = schema;
    }
    s["WellnessText"] = object(
        json!({"client_id":uuid,"revision":integer,"body":{"type":"string","maxLength":1000}}),
    );
    s["WellnessAnalyze"] = object(
        json!({"client_id":uuid,"revision":integer,"language":{"type":"string","enum":["zh","en"]}}),
    );
    s["WellnessId"] = object(json!({"id":id}));
    let cursor = vec![query("before_id", &id, false)];
    for (suffix, method, name, summary, body, response, mut params) in [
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
            params.push(json!({"name":"id","in":"path","required":true,"schema":id}));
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
        } else if name == "create" || name == "comment" || name == "analyze" {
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
        doc["paths"][format!("/wellness/{suffix}")][method] = op;
    }
}
