use super::{ERROR, StatusCode, Value, json};

pub(super) fn describe(doc: &mut Value) -> Result<(), StatusCode> {
    let schemas = &mut doc["components"]["schemas"];
    let ids = json!({
        "type":"array","maxItems":100,
        "items":{"type":"integer","format":"int64","minimum":1}
    });
    schemas["CompassAudience"] = json!({
        "type":"object","additionalProperties":false,
        "required":["member_ids","team_ids"],
        "properties":{
            "member_ids":ids,
            "team_ids":ids
        }
    });
    let audience = json!({
        "description":"Omit on an update to preserve the audience. Null restores whole-space access. An object restricts the entry and its history to the author and selected current space members, including members of selected groups who also belong to the space team. Two empty arrays mean author-only. Changing the audience requires a user session and an author or space administrator who can already see the entry.",
        "anyOf":[{"$ref":"#/components/schemas/CompassAudience"},{"type":"null"}]
    });
    let mut pagination = schemas["PaginatedCompassEntryBody"].clone();
    if !pagination["properties"].is_object()
        || !schemas["CompassEntryBody"]["properties"].is_object()
    {
        return Err(ERROR);
    }
    schemas["CompassEntryBody"]["properties"]["audience"] = audience.clone();
    schemas["CompassEntryBody"]["properties"]["can_manage_audience"] = json!({
        "type":"boolean","readOnly":true,
        "description":"The current viewer can change this team entry's audience."
    });
    schemas["CompassEntryBody"]["properties"]["restricted"] = json!({
        "type":"boolean","readOnly":true,
        "description":"This entry has a selected audience. Recipient IDs are omitted from responses to viewers who cannot manage the audience."
    });
    pagination["properties"]["$schema"]["examples"] =
        json!(["/api/v2/schemas/PaginatedCompassAudienceOption.json"]);
    pagination["properties"]["items"] =
        json!({"type":"array","items":{"$ref":"#/components/schemas/CompassAudienceOption"}});
    schemas["PaginatedCompassAudienceOption"] = pagination;
    schemas["CompassAudienceOption"] = json!({
        "type":"object","additionalProperties":false,"required":["id","name"],
        "properties":{
            "id":{"type":"integer","format":"int64"},
            "name":{"type":"string"},
            "username":{"type":"string"}
        }
    });
    let paths = &mut doc["paths"];
    for media in [
        "application/merge-patch+json",
        "application/merge-patch+shorthand",
    ] {
        let properties = &mut paths["/compass/entries/{entry}"]["patch"]["requestBody"]["content"]
            [media]["schema"]["properties"];
        if !properties.is_object() {
            return Err(ERROR);
        }
        properties["audience"] = audience.clone();
    }
    paths["/compass/spaces/{space}/audience-options"] = json!({"get":{
        "operationId":"compass-spaces-audience-options",
        "summary":"List recipients for an entry audience",
        "description":"Requires a user session and current membership in the space team. Members are active users of that team. Groups are other teams the caller belongs to that overlap with the space team.",
        "security":[{"JWTKeyAuth":[]}],
        "tags":["compass"],
        "parameters":[
            {"name":"space","in":"path","required":true,"schema":{"type":"integer","format":"int64","minimum":1}},
            {"name":"kind","in":"query","schema":{"type":"string","enum":["members","groups"],"default":"members"}},
            {"name":"q","in":"query","schema":{"type":"string","maxLength":200}},
            {"name":"ids","in":"query","description":"Optional comma-separated selection of up to 100 IDs.","schema":{"type":"string","maxLength":2000}},
            {"name":"page","in":"query","schema":{"type":"integer","format":"int64","minimum":1}},
            {"name":"per_page","in":"query","schema":{"type":"integer","format":"int64","minimum":1}}
        ],
        "responses":{
            "200":{"description":"OK","content":{"application/json":{"schema":{"$ref":"#/components/schemas/PaginatedCompassAudienceOption"}}}},
            "default":{"description":"Error","content":{"application/problem+json":{"schema":{"$ref":"#/components/schemas/VikunjaErrorModel"}}}}
        }
    }});
    Ok(())
}
