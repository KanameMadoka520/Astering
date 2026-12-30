use super::{CANONICAL, REDOC, SCALAR, SWAGGER, Value, dialect30, json, localize, native};

#[test]
fn sdk_catalog() {
    let source: Value = serde_json::from_str(CANONICAL).unwrap();
    let catalog = native::catalog(CANONICAL).unwrap();
    let run = &catalog["components"]["schemas"]["Automation-runRequest"];
    assert_eq!(run["properties"]["plan_revision"]["minimum"], 1);
    assert!(run["required"].is_null());
    let mut count = 0;
    for (path, methods) in source["paths"].as_object().unwrap() {
        for (verb, op) in methods.as_object().unwrap() {
            assert_eq!(
                catalog["paths"][path][verb]["operationId"],
                op["operationId"]
            );
            count += 1;
        }
    }
    assert_eq!(count, 369);
    let test_mail = &catalog["paths"]["/system/mail-settings/test"]["post"];
    assert_eq!(test_mail["operationId"], "system-test-mail");
    assert_eq!(test_mail["security"], json!([{"JWTKeyAuth":[]}]));
    assert!(test_mail["responses"]["204"].is_object());
    let audience = &catalog["paths"]["/compass/spaces/{space}/audience-options"]["get"];
    assert_eq!(audience["operationId"], "compass-spaces-audience-options");
    assert_eq!(audience["security"], json!([{"JWTKeyAuth":[]}]));
    for path in [
        "/ai/automations",
        "/projects/{project}/tasks",
        "/projects/{project}/tasks/bulk",
        "/notes",
        "/compass/spaces/{space}/entries",
    ] {
        let operation = &catalog["paths"][path]["post"];
        assert_eq!(
            operation["x-astering-receipt-path"],
            format!("{path}/with-receipt")
        );
        assert!(
            operation["parameters"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p["name"] == "Idempotency-Key"
                    && p["in"] == "header"
                    && p["required"] == false)
        );
    }
    assert_eq!(catalog["servers"], json!([{"url":"/api/v2"}]));
    assert_eq!(
        catalog["info"]["license"]["name"],
        env!("CARGO_PKG_LICENSE")
    );
    let fields = &catalog["components"]["schemas"];
    let backups = &fields["Connection"]["properties"]["fallback_keys"];
    assert_eq!(backups["maxItems"], 7);
    assert_eq!(backups["items"]["properties"]["api_key"]["writeOnly"], true);
    let check = &fields["Task-routine-check-inRequest"];
    assert_eq!(check["required"], json!(["date", "completed"]));
    assert_eq!(check["properties"]["expected_current_amount"]["minimum"], 0);
    assert_eq!(
        check["properties"]["expected_completed_at"]["format"],
        "date-time"
    );
    assert_eq!(
        fields["VikunjaInfos"]["properties"]["enabled_pro_features"]["maxItems"],
        0
    );
    assert_eq!(
        fields["Overview"]["properties"]["astering_modules"],
        fields["VikunjaInfos"]["properties"]["astering_modules"]
    );
    assert_eq!(
        fields["AdminOwnerPatchBody"]["required"],
        json!(["owner_id"])
    );
    assert_eq!(
        fields["AdminUser"]["properties"]["is_protected"]["readOnly"],
        true
    );
    assert!(fields["User"]["properties"].get("is_protected").is_none());
    // Export only on explicit request from the local SDK check. No credential,
    // database, deployment URL, optional provider or network access is needed.
    if std::env::var("ASTERING_TEST_PRINT_OPENAPI").as_deref() == Ok("1") {
        println!("ASTERING_OPENAPI={catalog}");
    }
}

#[test]
fn docs_preserve_wire_names_and_remove_obsolete_product_claims() {
    for source in [CANONICAL, SWAGGER] {
        let doc = native::catalog(source).unwrap();
        let text = doc.to_string();
        for phrase in [
            "licensed ",
            "license availability",
            "admin_panel",
            "user_invites",
            "vikunja.io/",
        ] {
            assert!(!text.contains(phrase), "{phrase}");
        }
        assert!(text.contains("AGPL-3.0-or-later"));
        assert!(text.contains("VikunjaInfos"));
        assert!(text.contains("expected_owner_id"));
        assert!(text.contains("owner_default"));
        assert!(text.contains("owner_protected"));
        assert!(text.contains("is_protected"));
        assert!(text.contains("astering_modules"));
        let response = &doc["paths"]["/admin/overview"]["get"]["responses"]["200"];
        let example = if source == CANONICAL {
            &response["content"]["application/json"]["example"]
        } else {
            &response["examples"]["application/json"]
        };
        assert!(example.get("license").is_none());
        assert!(example["astering_modules"].is_array());
    }
    assert!(SCALAR.contains("/api/v2/openapi.json"));
    assert!(REDOC.contains("/api/v1/docs.json"));
    for html in [REDOC, SCALAR] {
        assert!(html.contains("img-src 'self' data:"));
        assert!(!html.contains("https://"));
    }
}

#[test]
fn conditional_grant_edits_have_an_opt_in_read_and_two_guarded_writes() {
    let doc = native::catalog(CANONICAL).unwrap();
    for (name, schema) in [
        ("user", "UserWithPermission"),
        ("team", "TeamWithPermission"),
    ] {
        let tag = &doc["components"]["schemas"][schema]["properties"]["grant_revision"];
        assert_eq!(tag["readOnly"], true);
        let path = format!("/projects/{{project}}/{name}s");
        let list = &doc["paths"][&path]["get"];
        assert!(
            list["parameters"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["name"] == "expand" && v["schema"]["enum"][0] == "grant_revision")
        );
        let item = &doc["paths"][format!("{path}/{{{name}}}")];
        for verb in ["put", "delete"] {
            let op = &item[verb];
            assert!(op["responses"]["412"].is_object());
            assert!(
                op["parameters"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|v| v["name"] == "If-Match"
                        && v["in"] == "header"
                        && v["required"] == false)
            );
        }
    }
}

#[test]
fn time_conditions_and_published_references_match_both_dialects() {
    let mut doc = native::catalog(CANONICAL).unwrap();
    let item = &doc["paths"]["/time-entries/{id}"];
    for op in item.as_object().unwrap().values() {
        let headers: Vec<_> = op["parameters"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|v| v["in"] == "header")
            .map(|v| &v["name"])
            .collect();
        assert_eq!(headers, vec!["If-Match", "If-None-Match"]);
        assert!(op["responses"]["412"].is_object());
    }
    assert!(item["get"]["responses"]["304"].is_object());
    let mut schema = doc["components"]["schemas"]["Project"].clone();
    localize(&mut schema);
    assert_eq!(
        schema["properties"]["owner"]["$ref"],
        "/api/v2/schemas/User.json"
    );
    dialect30(&mut doc);
    assert_eq!(doc["openapi"], "3.0.3");
    assert_eq!(
        doc["components"]["schemas"]["TimeEntry"]["properties"]["end_time"]["nullable"],
        true
    );
    assert!(doc["paths"]["/time-entries"]["post"]["responses"]["412"].is_object());
}
