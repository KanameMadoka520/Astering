use super::*;
use serde_json::json;

#[test]
fn same_second_validators_do_not_authorize_later_edits() {
    let now = chrono::DateTime::from_timestamp(1_790_000_000, 0)
        .unwrap()
        .naive_utc();
    let a = agenda::tag(17, now);
    let b = agenda::tag(17, now + chrono::Duration::microseconds(1));
    assert_ne!(a, b);
    for (held, current) in [("\"17-1790000000\"", &a), (a.as_str(), &b)] {
        let mut h = HeaderMap::new();
        h.insert(header::IF_MATCH, held.parse().unwrap());
        assert!(condition(&h, Some(current), false).is_err());
        h.clear();
        h.insert(header::IF_NONE_MATCH, held.parse().unwrap());
        assert!(condition(&h, Some(current), true).unwrap());
    }
}
fn task(body: &str) -> Result<parse::Edit> {
    parse::edit(
        format!(
            "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:item\r\n{body}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n"
        )
        .as_bytes(),
        "item",
        chrono_tz::UTC,
    )
}
#[test]
fn segment_roundtrip_and_weak_comparison() {
    for uid in ["item", "one/two", "a&b+% x", "<xml>", "%2F", "Aster 星"] {
        let path = format!("/dav/projects/1/{}.ics", encode(uid));
        assert_eq!(
            Target::parse(&path, "x").unwrap(),
            Target::Object(1, uid.into())
        );
    }
    for path in [
        "/dav/projects/-0/x.ics",
        "/dav/projects/1/%00.ics",
        "/dav/projects/1/a/x.ics",
        "/dav/projects/1/malformed%2.ics",
        "/dav/principals/b/",
    ] {
        assert!(Target::parse(path, "a").is_err());
    }
    let mut headers = HeaderMap::new();
    headers.insert(header::IF_MATCH, "W/\"held\"".parse().unwrap());
    assert!(condition(&headers, Some("\"held\""), false).is_err());
    headers.insert(header::IF_MATCH, "\"a\", \"held\"".parse().unwrap());
    assert!(condition(&headers, Some("\"held\""), false).is_ok());
    headers.insert(header::IF_NONE_MATCH, "W/\"held\"".parse().unwrap());
    assert!(!condition(&headers, Some("\"held\""), true).unwrap());
    assert!(condition(&headers, Some("\"held\""), false).is_err());
}
#[test]
fn date_period_and_alarm_precedence() {
    let t=task("SUMMARY:甲\\,乙\r\n DTSTART\r\nDTSTART;VALUE=DATE:20240229\r\nDURATION:P2W\r\nX-VIKUNJA-DUE:20240301T080000Z\r\nRRULE:FREQ=MONTHLY;BYMONTHDAY=29\r\nCATEGORIES:x\\,y,z").unwrap();
    assert_eq!(t.fields["title"], json!("甲,乙DTSTART"));
    assert_eq!(t.fields["all_day_end"], json!("2024-03-14"));
    assert_eq!(t.fields["repeat_mode"], json!(1));
    assert_eq!(t.fields["due_date"], json!("2024-03-01T08:00:00Z"));
    assert_eq!(t.labels.unwrap().len(), 2);
    let t=task("DTSTART;TZID=Asia/Shanghai:20261227T113000\r\nDURATION:PT2H30M\r\nBEGIN:VALARM\r\nTRIGGER;RELATED=END:-PT5M\r\nEND:VALARM\r\nCOMPLETED:20261227T180000Z\r\nSTATUS:NEEDS-ACTION").unwrap();
    assert_eq!(t.fields["end_date"], json!("2026-12-27T06:00:00Z"));
    assert_eq!(t.fields["done"], json!(false));
    assert_eq!(
        t.fields["reminders"][0],
        json!({"relative_to":"end_date","relative_period":-300})
    );
}
#[test]
fn floating_dates_follow_the_service_calendar() {
    let task = |body: &str| {
        parse::edit(
            format!("BEGIN:VCALENDAR\nBEGIN:VTODO\n{body}\nEND:VTODO\nEND:VCALENDAR\n").as_bytes(),
            "floating",
            chrono_tz::Europe::Berlin,
        )
    };
    let t = task("DTSTART:20280606T081500\nDUE:20280606T091500Z\nBEGIN:VALARM\nTRIGGER;VALUE=DATE-TIME:20280606T080000\nEND:VALARM").unwrap();
    assert_eq!(t.fields["start_date"], json!("2028-06-06T06:15:00Z"));
    assert_eq!(t.fields["due_date"], json!("2028-06-06T09:15:00Z"));
    assert_eq!(
        t.fields["reminders"][0]["reminder"],
        json!("2028-06-06T06:00:00Z")
    );
    let t = task("DTSTART:20280106T081500\nDURATION:PT1H").unwrap();
    assert_eq!(t.fields["end_date"], json!("2028-01-06T08:15:00Z"));
    assert!(task("DTSTART:20280326T021500").is_err());
    assert_eq!(
        task("DTSTART:20281029T021500").unwrap().fields["start_date"],
        json!("2028-10-29T00:15:00Z")
    );
    assert_eq!(
        task("DTSTART;TZID=Asia/Shanghai:20280606T081500")
            .unwrap()
            .fields["start_date"],
        json!("2028-06-06T00:15:00Z")
    );
}
#[test]
fn event_and_journal_probes_accept_ranges_without_vtodo_validation() {
    for kind in ["VEVENT", "VJOURNAL"] {
        let query = format!(
            r#"<calendar-query xmlns="urn:ietf:params:xml:ns:caldav">
            <filter><comp-filter name="VCALENDAR"><comp-filter name="{kind}">
            <time-range start="20280605T000000Z" end="20280607T000000Z"/>
            </comp-filter></comp-filter></filter></calendar-query>"#
        );
        assert!(xml::Query::read("REPORT", query.as_bytes(), true).is_ok());
    }
}
#[test]
fn reject_ambiguous_documents_and_entity_expansion() {
    for payload in [
        "UID:other",
        "END:VTODO\r\nBEGIN:VTODO",
        "DTSTART;VALUE=DATE:20240201\r\nDURATION:PT24H",
        "DTSTART;VALUE=DATE:20240301\r\nDUE;VALUE=DATE:20240229",
        "DTSTART;TZID=Invalid/None:20260101T040000",
        "RRULE:FREQ=SECONDLY;INTERVAL=9223372036854775808",
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=1;BYMONTHDAY=2",
        "RRULE:FREQ=WEEKLY;INTERVAL=2;INTERVAL=1",
        "RRULE:FREQ=DAILY\r\nEXDATE:20260601T000000Z",
        "RECURRENCE-ID:20260601T000000Z",
        "RDATE:20260601T000000Z",
        "DTSTART:20260101T123000Z\r\nDURATION:P999999999999D",
        "DTSTART:bad",
        "BEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM",
    ] {
        assert!(task(payload).is_err(), "{payload}");
    }
    assert!(
        xml::Query::read(
            "PROPFIND",
            br#"<!DOCTYPE p [<!ENTITY local "test">]><propfind xmlns="DAV:">&local;</propfind>"#,
            false
        )
        .is_err()
    );
    assert!(xml::Query::read("REPORT", br#"<calendar-query xmlns="urn:ietf:params:xml:ns:caldav"><filter><comp-filter name="VTODO"><time-range start="20260102T000000Z" end="20260101T000000Z"/></comp-filter></filter></calendar-query>"#, true).is_err());
    assert!(xml::Query::read("REPORT",br#"<D:sync-collection xmlns:D="DAV:"><D:sync-token/><D:sync-token/></D:sync-collection>"#,false).is_err());
}
#[test]
fn folded_utf8_and_article_formatting() {
    let title = "星群🌟".repeat(90);
    let item = format!("BEGIN:VTODO\nSUMMARY:{title}\nEND:VTODO\n");
    let body = calendar::wrap(None, std::iter::once(item.as_str())).unwrap();
    assert!(body.lines().all(|l| l.len() <= 75));
    assert_eq!(
        parse::edit(body.as_bytes(), "a", chrono_tz::UTC)
            .unwrap()
            .fields["title"],
        json!(title)
    );
    assert_eq!(
        astering_richtext::markdown("<p>Test <strong>你好</strong> &amp; text</p><p>More</p>")
            .unwrap(),
        "Test **你好** & text\n\nMore"
    );
}

#[test]
fn article_text_is_separate_from_parameters_and_alarm() {
    let t = task(concat!(
        "DESCRIPTION;ALTREP=\"cid:part;value=x\";VALUE=TEXT;charset=utf-8:",
        "甲\\,乙\\;丙\\n\\\\n \"x:y\"\r\n\t星\r\n",
        "BEGIN:VALARM\r\nTRIGGER:-PT5M\r\nDESCRIPTION:Alarm only\r\nEND:VALARM"
    ))
    .unwrap();
    assert_eq!(t.fields["description"], json!("甲,乙;丙\n\\n \"x:y\"星"));
    assert_eq!(
        task("DESCRIPTION:").unwrap().fields["description"],
        json!("")
    );
    assert!(
        !task("SUMMARY:test")
            .unwrap()
            .fields
            .contains_key("description")
    );
    for params in [
        "ENCODING=BASE64",
        "VALUE=BINARY",
        "CHARSET=GBK",
        "ALTREP=\"cid:open",
    ] {
        assert!(task(&format!("DESCRIPTION;{params}:body")).is_err());
    }
}
