#![allow(clippy::field_reassign_with_default)]
use super::*;
use remote::{Report, decode, message};
#[test]
fn test_push_targets_exactly_one_observed_settings_revision() {
    let mut headers = HeaderMap::new();
    assert!(check_destination(&headers, 17).is_ok());
    headers.insert(header::IF_MATCH, "\"17\"".parse().unwrap());
    assert!(check_destination(&headers, 17).is_ok());
    assert!(check_destination(&headers, 18).is_err());
    headers.append(header::IF_MATCH, "\"17\"".parse().unwrap());
    assert!(check_destination(&headers, 17).is_err());
    for tag in ["", "*", "17", "\"017\"", "W/\"17\"", "\"16\", \"17\""] {
        headers.insert(header::IF_MATCH, tag.parse().unwrap());
        assert!(check_destination(&headers, 17).is_err());
    }
}
#[test]
fn destination_and_redaction() {
    let mut old = Settings::default();
    old.device_key = "synthetic-private".into();
    old.enabled = true;
    let mut next = Settings::default();
    next.enabled = true;
    assert!(!next.validate(&old).unwrap());
    assert_eq!(next.device_key, old.device_key);
    let r = Record {
        settings: next,
        ..Default::default()
    };
    let data = r.public();
    assert_eq!(data["settings"]["has_key"], true);
    assert!(!data.to_string().contains("synthetic-private"));
    assert!(data["settings"].get("device_key").is_none());
    for uri in [
        "http://some.test",
        "https://key@some.test",
        "https://some.test/push",
        "https://some.test/../foo",
        "https://some.test/%2e%2e/foo",
        "https://some.test/#secret",
        "https://some.test/?secret",
        "https://some.test/%70ush",
    ] {
        let mut s = Settings::default();
        s.server_url = uri.to_owned();
        assert!(s.endpoint().is_err(), "{uri}")
    }
    let mut other = Settings::default();
    other.server_url = "https://another.test".into();
    other.enabled = true;
    assert!(other.validate(&old).is_err());
    other.enabled = false;
    assert!(other.validate(&old).unwrap());
    assert!(other.device_key.is_empty());
}
#[test]
fn legacy_key_bearing_base_urls_remain_repairable_without_echo() {
    let mut record = Record::default();
    record.settings.device_key = "private-key".into();
    record.settings.enabled = true;
    for suffix in [
        "private-key",
        "route/%70rivate-key/b",
        "route%2Fprivate-key",
    ] {
        record.settings.server_url = format!("https://example.test/{suffix}");
        assert!(record.settings.endpoint().is_err());
        let public = record.public();
        assert_eq!(public["endpoint"], "");
        assert_eq!(public["settings"]["server_url"], "");
        assert_eq!(public["settings"]["has_key"], true);
        assert!(!public.to_string().contains("private-key"));
        let mut input = record.settings.clone();
        input.device_key.clear();
        input.enabled = false;
        assert!(input.validate(&record.settings).is_err());
    }
    let mut fixed = record.settings.clone();
    fixed.server_url = "https://example.test/route/private-key-prefix".into();
    fixed.device_key = "fresh".into();
    assert!(fixed.validate(&record.settings).unwrap());
}

#[test]
fn scope_and_preview() {
    let mut settings = Settings::default();
    let test = message("https://my.test/", &settings, None);
    assert!(!test.to_string().contains("device_key"));
    let data = json!({"kind":"reminder","title":"private","message":"secret","automation_id":uuid::Uuid::new_v4()});
    assert!(remote::reminder("ai.automation", &data));
    assert!(!remote::reminder("ai.automation", &json!({"kind":"agent"})));
    for mode in [false, true] {
        settings.preview = mode;
        let body = message("https://my.test", &settings, Some(("ai.automation", &data)));
        assert_eq!(body["body"].as_str().unwrap().contains("secret"), mode);
        let data = json!({"task":{"id":12,"title":"密".repeat(900)}});
        let body = message(
            "https://my.test/",
            &settings,
            Some(("task.reminder", &data)),
        );
        assert_eq!(body["url"], "https://my.test/tasks/12");
        assert_eq!(
            body["body"].as_str().unwrap().matches('密').count(),
            if mode { 240 } else { 0 }
        )
    }
}
#[test]
fn receipts_do_not_echo_the_provider() {
    assert_eq!(
        decode(302, b"secret"),
        Report::Failure("HTTP_302".into(), false)
    );
    assert_eq!(
        decode(200, br#"{"code":429,"error":"secret"}"#),
        Report::Failure("BARK_429".into(), true)
    );
    assert_eq!(decode(200, br#"{"code":200}"#), Report::Accepted);
    assert_eq!(
        decode(200, &vec![0; 65537]),
        Report::Failure("INVALID_RESPONSE".into(), true)
    );
}
#[tokio::test]
async fn nonpublic_destinations_never_receive_an_http_call() {
    let mut s = Settings::default();
    s.server_url = "https://127.0.0.1:1".into();
    assert_eq!(
        remote::send(&s, json!({})).await,
        Report::Failure("NETWORK_ERROR".into(), true)
    );
}

#[test]
fn deletion_preview_links_to_the_current_project_only() {
    let mut settings = Settings::default();
    let data = json!({
        "task":{"id":12,"title":"Deleted title","project_id":7,"description":"private"},
        "comment":{"comment":"private"},"doer":{"email":"private"}
    });
    for preview in [true, false] {
        settings.preview = preview;
        let body = message("https://my.test/", &settings, Some(("task.deleted", &data)));
        assert_eq!(body["url"], "https://my.test/projects/7");
        assert_eq!(
            body["body"].as_str().unwrap().contains("Deleted title"),
            preview
        );
        assert!(!body.to_string().contains("private"));
    }
    let old = json!({"task":{"id":12,"title":"Removed"}});
    assert_eq!(
        message("https://my.test/", &settings, Some(("task.deleted", &old)))["url"],
        "https://my.test/"
    );
}
