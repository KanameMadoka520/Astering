use super::*;
#[test]
fn include_empty_is_shared_by_view_and_request_but_respects_a_strict_saved_search() {
    let before = Page::parse(Some("filter=due_date%20%3C%20now"), 50).unwrap();
    let view = json!({"filter_include_nulls":true});
    let flags = Nulls::resolve(&before, Some(&view), None).unwrap();
    assert!(flags.view && flags.request);
    let page = Page::parse(
        Some("filter=due_date%20%3C%20now&filter_include_nulls=true"),
        50,
    )
    .unwrap();
    let mut rule = Rule {
        filter: "priority > 1".into(),
        ..Rule::default()
    };
    let flags = Nulls::resolve(&page, None, Some(&mut rule)).unwrap();
    assert!(!flags.view && flags.request && !rule.filter_include_nulls);
    let flags = Nulls::resolve(&page, None, None).unwrap();
    assert!(flags.view && flags.request);
    let flags = Nulls::resolve(&before, Some(&view), Some(&mut rule)).unwrap();
    assert!(flags.view && flags.request && rule.filter_include_nulls);
}
#[test]
fn negative_ids_and_reserved_favorites() {
    for n in [1, 34, i64::MAX] {
        assert_eq!(from_project(ProjectId(virtual_id(n).unwrap())).unwrap(), n);
    }
    for n in [0, -1, 1] {
        assert!(from_project(ProjectId(n)).is_err())
    }
}
#[test]
fn owner_is_immutable_and_old_revision_is_rejected() {
    let doc = json!({"owner":{"id":4},"updated":"v2","filters":{"sort_by":["id"]}});
    assert!(
        patched(
            doc.clone(),
            json!([{"op":"replace","path":"/owner/id","value":2}])
        )
        .is_err()
    );
    assert!(matches!(
        patched(
            doc.clone(),
            json!([{"op":"test","path":"/updated","value":"v1"}])
        ),
        Err(Problem::Request(StatusCode::CONFLICT, ..))
    ));
    let item = patched(
        doc,
        json!([{"op":"add","path":"/filters/sort_by/-","value":"title"}]),
    )
    .unwrap();
    assert_eq!(item["filters"]["sort_by"], json!(["id", "title"]));
}

#[test]
fn unchanged_json_patch_does_not_replace_a_revision() {
    let doc = json!({"title":"月", "filters":{"s":"east"}});
    for ops in [
        json!([]),
        json!([{"op":"test","path":"/title","value":"月"}]),
        json!([{"op":"replace","path":"/filters/s","value":"east"}]),
        json!([{"op":"replace","path":"/title","value":"a"},{"op":"replace","path":"/title","value":"月"}]),
        json!({"filters":{"s":"east"}}),
    ] {
        assert!(matches!(
            patched(doc.clone(), ops),
            Err(Problem::Request(StatusCode::NOT_MODIFIED, ..))
        ));
    }
}

#[tokio::test]
async fn nonzero_rules_and_utf8_title_boundaries() {
    for filters in [
        json!({}),
        json!({"filter":"","order_by":null,"filter_include_nulls":false}),
        json!(["", null, null, "id = 3", false]),
        json!({"sort_by":[null]}),
    ] {
        assert!(matches!(
            Fields::parse(json!({"title":"A","filters":filters})).await,
            Err(Problem::Request(StatusCode::UNPROCESSABLE_ENTITY, 2002, _))
        ));
    }
    for filters in [
        json!({"sort_by":[]}),
        json!({"order_by":[]}),
        json!({"s":"words"}),
        json!({"filter_include_nulls":true}),
    ] {
        assert!(
            Fields::parse(json!({"title":"日".repeat(250),"filters":filters}))
                .await
                .is_ok()
        );
    }
    assert!(
        Fields::parse(json!({"title":"日".repeat(251),"filters":{"s":"A"}}))
            .await
            .is_err()
    );
    assert!(matches!(
        Fields::parse(json!({"title":"A","filters":{"filter":" "}})).await,
        Err(Problem::Request(StatusCode::BAD_REQUEST, 4024, _))
    ));
}

#[test]
fn request_order_uses_saved_tie_breaks() {
    let rule = Rule {
        sort_by: Some(vec!["priority".into(), "id".into()]),
        order_by: Some(vec!["desc".into(), "desc".into()]),
        ..Rule::default()
    };
    let mut page = Page::parse(Some("sort_by=title&order_by=asc"), 20).unwrap();
    rule.defaults(&mut page);
    assert_eq!(
        filter::sort(&page, false).unwrap(),
        "t.title ASC NULLS LAST,t.priority DESC NULLS LAST,t.id DESC NULLS LAST"
    );
}
