//! Parse exactly one task. Distinguish an omitted field from a requested
//! clear; a partial DAV edit must not erase a reminder or a task's article.
use super::*;
use chrono::{Datelike, Days, Duration, NaiveDate, TimeZone};
use serde_json::{Value, json};
use std::collections::BTreeSet;

#[derive(Default)]
pub(super) struct Edit {
    pub fields: BTreeMap<&'static str, Value>,
    pub month_day: Option<u32>,
    pub labels: Option<BTreeSet<String>>,
    pub edges: BTreeSet<(&'static str, String)>,
}
#[derive(Default)]
struct Lines {
    fields: BTreeMap<String, Field>,
    alarms: Vec<Field>,
    categories: Vec<String>,
    links: Vec<Field>,
}
struct Field {
    value: String,
    params: BTreeMap<String, String>,
}
impl Field {
    fn param(&self, key: &str) -> &str {
        self.params.get(key).map_or("", String::as_str)
    }
    fn civil(&self) -> bool {
        self.param("VALUE").eq_ignore_ascii_case("DATE")
    }
    fn date(&self) -> Result<NaiveDate> {
        let day = NaiveDate::parse_from_str(&self.value, "%Y%m%d").map_err(|_| invalid())?;
        if self.value.len() != 8 || !self.civil() || !(1970..=9998).contains(&day.year()) {
            return Err(invalid());
        }
        Ok(day)
    }
    fn instant(&self, site: chrono_tz::Tz) -> Result<Option<DateTime<Utc>>> {
        if self.value.is_empty() {
            return Ok(None);
        }
        let raw = self.value.strip_suffix('Z').unwrap_or(&self.value);
        if raw.len() != 15 || self.civil() {
            return Err(invalid());
        }
        let local = NaiveDateTime::parse_from_str(raw, "%Y%m%dT%H%M%S").map_err(|_| invalid())?;
        if !(1..=9998).contains(&local.year()) {
            return Err(invalid());
        }
        let zone = self.param("TZID");
        let value = if self.value.ends_with('Z') {
            if !zone.is_empty() {
                return Err(invalid());
            }
            local.and_utc()
        } else {
            // .81 treats floating values as local to the service, independent
            // of both the account zone and the server process environment.
            let zone = if zone.is_empty() {
                site
            } else {
                zone.parse().map_err(|_| invalid())?
            };
            zone.from_local_datetime(&local)
                .earliest()
                .ok_or_else(invalid)?
                .to_utc()
        };
        Ok(Some(value))
    }
}
fn values(raw: &str, split: bool) -> Vec<String> {
    let mut list = Vec::new();
    let mut part = String::new();
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('n' | 'N') => part.push('\n'),
                Some(v @ ('\\' | ';' | ',')) => part.push(v),
                Some(v) => {
                    part.push('\\');
                    part.push(v)
                }
                None => part.push('\\'),
            },
            ',' if split => list.push(std::mem::take(&mut part)),
            v => part.push(v),
        }
    }
    list.push(part);
    list
}
pub(super) fn unescape(raw: &str) -> String {
    values(raw, false).pop().unwrap_or_default()
}
fn period(raw: &str) -> Result<i64> {
    let (neg, s) = if let Some(s) = raw.strip_prefix('-') {
        (true, s)
    } else {
        (false, raw.strip_prefix('+').unwrap_or(raw))
    };
    let mut rest = s.strip_prefix('P').ok_or_else(invalid)?;
    let mut time = false;
    let mut last = 0;
    let mut total = 0i64;
    while !rest.is_empty() {
        if !time && rest.starts_with('T') && rest.len() > 1 {
            time = true;
            rest = &rest[1..];
            continue;
        }
        let count = rest.bytes().take_while(u8::is_ascii_digit).count();
        let n = rest[..count].parse::<i64>().map_err(|_| invalid())?;
        let (rank, step) = match (time, rest.as_bytes().get(count)) {
            (false, Some(b'W')) if count + 1 == rest.len() => (1, 604800),
            (false, Some(b'D')) => (2, 86400),
            (true, Some(b'H')) => (3, 3600),
            (true, Some(b'M')) => (4, 60),
            (true, Some(b'S')) => (5, 1),
            _ => return Err(invalid()),
        };
        if rank <= last {
            return Err(invalid());
        }
        last = rank;
        total = n
            .checked_mul(step)
            .and_then(|v| total.checked_add(v))
            .filter(|n| *n <= 3000000 * 86400i64)
            .ok_or_else(invalid)?;
        rest = &rest[count + 1..];
    }
    if last == 0 {
        return Err(invalid());
    }
    Ok(if neg { -total } else { total })
}
// ALTREP and other quoted parameters can contain both separators. Treat
// their values as opaque metadata, never as the beginning of the article.
fn separator(delimiter: char) -> impl FnMut(char) -> bool {
    let mut quoted = false;
    move |ch| {
        if ch == '"' {
            quoted = !quoted;
        }
        !quoted && ch == delimiter
    }
}

fn parse_lines(raw: &str) -> Result<Lines> {
    if raw.contains('\0') {
        return Err(invalid());
    }
    let mut lines = Vec::<String>::new();
    for line in raw.lines() {
        if line.contains('\r') || lines.len() > 8192 {
            return Err(invalid());
        }
        if let Some(tail) = line.strip_prefix([' ', '\t']) {
            lines.last_mut().ok_or_else(invalid)?.push_str(tail)
        } else if !line.is_empty() {
            lines.push(line.into())
        }
    }
    let mut doc = Lines::default();
    let mut chain: Vec<String> = Vec::new();
    let mut seen = false;
    let mut complete = false;
    let mut trigger = false;
    for line in lines {
        if complete {
            return Err(invalid());
        }
        let (meta, v) = line.split_once(separator(':')).ok_or_else(invalid)?;
        if meta.len() > 4096 {
            return Err(invalid());
        }
        let mut keys = meta.split(separator(';'));
        let name = keys.next().ok_or_else(invalid)?.to_ascii_uppercase();
        let scope = chain.last().map(String::as_str);
        match name.as_str() {
            "BEGIN" => {
                let component = v.to_ascii_uppercase();
                match (scope, component.as_str()) {
                    (None, "VCALENDAR")
                    | (Some("VCALENDAR"), "VTIMEZONE")
                    | (Some("VTIMEZONE"), "DAYLIGHT" | "STANDARD") => {}
                    (Some("VCALENDAR"), "VTODO") if !seen => seen = true,
                    (Some("VTODO"), "VALARM") => trigger = false,
                    _ => return Err(invalid()),
                }
                chain.push(component);
                continue;
            }
            "END" => {
                if !scope.is_some_and(|s| s.eq_ignore_ascii_case(v))
                    || scope == Some("VALARM") && !trigger
                {
                    return Err(invalid());
                }
                chain.pop();
                complete = chain.is_empty();
                continue;
            }
            _ if scope.is_none() => return Err(invalid()),
            _ if !matches!(scope, Some("VTODO" | "VALARM")) => continue,
            "EXDATE" | "EXRULE" | "RDATE" | "RECURRENCE-ID" if scope == Some("VTODO") => {
                // Applying an exception to the one stored task would change the entire series.
                return Err(Problem::unsupported());
            }
            _ => {}
        }
        if !matches!(
            name.as_str(),
            "UID"
                | "SUMMARY"
                | "DESCRIPTION"
                | "STATUS"
                | "COMPLETED"
                | "PRIORITY"
                | "DTSTART"
                | "DTEND"
                | "DUE"
                | "X-VIKUNJA-DUE"
                | "DURATION"
                | "TRIGGER"
                | "CATEGORIES"
                | "RELATED-TO"
                | "COLOR"
                | "X-APPLE-CALENDAR-COLOR"
                | "X-FUNAMBOL-COLOR"
                | "X-OUTLOOK-COLOR"
                | "RRULE"
        ) {
            continue;
        }
        let mut field = Field {
            value: v.into(),
            params: BTreeMap::new(),
        };
        for param in keys {
            let (k, v) = param.split_once('=').ok_or_else(invalid)?;
            if field
                .params
                .insert(k.to_ascii_uppercase(), v.trim_matches('"').into())
                .is_some()
            {
                return Err(invalid());
            }
        }
        if scope == Some("VALARM") {
            if name == "TRIGGER" {
                if trigger || doc.alarms.len() >= 128 {
                    return Err(invalid());
                }
                doc.alarms.push(field);
                trigger = true;
            }
            continue;
        }
        match name.as_str() {
            "RELATED-TO" => doc.links.push(field),
            "CATEGORIES" => doc.categories.push(field.value),
            _ => {
                if doc.fields.insert(name, field).is_some() {
                    return Err(invalid());
                }
            }
        }
    }
    if !complete || !seen || doc.links.len() > 128 {
        return Err(invalid());
    }
    Ok(doc)
}

type Fields = BTreeMap<&'static str, Value>;
fn dates(input: &BTreeMap<String, Field>, fields: &mut Fields, site: chrono_tz::Tz) -> Result<()> {
    let start = input.get("DTSTART");
    let due = input.get("DUE");
    let end = input.get("DTEND");
    let duration = input.get("DURATION");
    if [start, due, end].into_iter().flatten().any(Field::civil) {
        let first = start.ok_or_else(invalid)?.date()?;
        if due.is_some() && end.is_some() {
            return Err(invalid());
        }
        let last = if let Some(last) = due.or(end) {
            if duration.is_some() {
                return Err(invalid());
            }
            last.date()?
        } else {
            let days = if let Some(f) = duration {
                if f.value.contains('T') {
                    return Err(invalid());
                }
                period(&f.value)? / 86400
            } else {
                1
            };
            if days <= 0 {
                return Err(invalid());
            }
            first
                .checked_add_days(Days::new(days as u64))
                .ok_or_else(invalid)?
        };
        if last <= first || last.year() > 9998 {
            return Err(invalid());
        }
        fields.extend([
            ("all_day", json!(true)),
            ("all_day_start", json!(first)),
            ("all_day_end", json!(last)),
            ("start_date", Value::Null),
            ("end_date", Value::Null),
        ]);
        if let Some(f) = input.get("X-VIKUNJA-DUE") {
            fields.insert("due_date", json!(f.instant(site)?));
        }
        return Ok(());
    }
    if start.is_some() || end.is_some() {
        fields.extend([
            ("all_day", json!(false)),
            ("all_day_start", json!("")),
            ("all_day_end", json!("")),
        ]);
    }
    for (field, key) in [(start, "start_date"), (due, "due_date"), (end, "end_date")] {
        if let Some(f) = field {
            fields.insert(key, json!(f.instant(site)?));
        }
    }
    if let Some(d) = duration {
        let seconds = period(&d.value)?;
        if seconds <= 0 || end.is_some() {
            return Err(invalid());
        }
        let begin = start
            .ok_or_else(invalid)?
            .instant(site)?
            .ok_or_else(invalid)?;
        let finish = begin
            .checked_add_signed(Duration::seconds(seconds))
            .filter(|t| t.year() <= 9998)
            .ok_or_else(invalid)?;
        fields.insert("end_date", json!(finish));
    }
    Ok(())
}
fn recurrence(raw: &str, fields: &mut Fields) -> Result<Option<u32>> {
    let mut interval = None;
    let mut unit = None;
    let mut month_day = None;
    for pair in raw.split(';') {
        let (k, v) = pair.split_once('=').ok_or_else(invalid)?;
        match k {
            "FREQ" if unit.is_none() => {
                unit = Some(
                    calendar::INTERVALS
                        .iter()
                        .find(|(key, _)| *key == v)
                        .ok_or_else(invalid)?
                        .1,
                )
            }
            "INTERVAL" if interval.is_none() => {
                interval = Some(
                    v.parse::<i64>()
                        .ok()
                        .filter(|v| *v > 0)
                        .ok_or_else(invalid)?,
                )
            }
            "BYMONTHDAY" if month_day.is_none() => {
                month_day = Some(
                    v.parse::<u32>()
                        .ok()
                        .filter(|v| (1..=31).contains(v))
                        .ok_or_else(Problem::unsupported)?,
                );
            }
            _ => return Err(Problem::unsupported()),
        }
    }
    let unit = unit.ok_or_else(invalid)?;
    let interval = interval.unwrap_or(1);
    if (unit == 0 && interval != 1) || (unit != 0 && month_day.is_some()) {
        return Err(Problem::unsupported());
    }
    fields.insert(
        "repeat_after",
        json!(unit.checked_mul(interval).ok_or_else(invalid)?),
    );
    fields.insert("repeat_mode", json!(i64::from(unit == 0)));
    Ok(month_day)
}
pub(super) fn edit(input: &[u8], uid: &str, site: chrono_tz::Tz) -> Result<Edit> {
    let doc = parse_lines(std::str::from_utf8(input).map_err(|_| invalid())?)?;
    let mut edit = Edit::default();
    let fields = &mut edit.fields;
    let f = &doc.fields;
    if f.get("UID").is_some_and(|v| unescape(&v.value) != uid) {
        return Err(Problem::conflict());
    }
    for (key, name) in [("SUMMARY", "title"), ("DESCRIPTION", "description")] {
        if let Some(t) = f.get(key) {
            // Unsupported binary or encoded content cannot replace a text
            // field safely. Reject the entire PUT before taking a write lock.
            for (param, supported) in [
                ("VALUE", "TEXT"),
                ("ENCODING", "8BIT"),
                ("CHARSET", "UTF-8"),
            ] {
                if t.params
                    .get(param)
                    .is_some_and(|v| !v.eq_ignore_ascii_case(supported))
                {
                    return Err(invalid());
                }
            }
            fields.insert(name, json!(unescape(&t.value)));
        }
    }
    if let Some(status) = f.get("STATUS") {
        fields.insert(
            "done",
            json!(status.value.eq_ignore_ascii_case("COMPLETED")),
        );
    } else if let Some(t) = f.get("COMPLETED") {
        fields.insert("done", json!(t.instant(site)?.is_some()));
    }
    if let Some(p) = f.get("PRIORITY") {
        let n = p.value.parse::<usize>().map_err(|_| invalid())?;
        fields.insert(
            "priority",
            json!([0, 5, 4, 3, 3, 2, 1, 1, 1, 1].get(n).ok_or_else(invalid)?),
        );
    }
    for key in [
        "COLOR",
        "X-APPLE-CALENDAR-COLOR",
        "X-OUTLOOK-COLOR",
        "X-FUNAMBOL-COLOR",
    ] {
        if let Some(color) = f.get(key) {
            let mut s = color.value.trim_start_matches('#');
            if s.len() == 8 && s.bytes().all(|c| c.is_ascii_hexdigit()) {
                s = &s[..6];
            }
            if crate::mutations::color_valid(s) {
                fields.insert("hex_color", json!(s));
                break;
            }
        }
    }
    dates(f, fields, site)?;
    if let Some(rule) = f.get("RRULE") {
        edit.month_day = recurrence(&rule.value, fields)?;
    }
    if !doc.categories.is_empty() {
        let mut names = BTreeSet::new();
        for row in doc.categories {
            if row.len() > 65536 {
                return Err(invalid());
            }
            for name in values(&row, true) {
                if !name.trim().is_empty() {
                    names.insert(name.trim().to_owned());
                }
                if names.len() > 128 {
                    return Err(invalid());
                }
            }
        }
        edit.labels = Some(names);
    }
    for link in doc.links {
        let kind = match link.param("RELTYPE") {
            "" | "PARENT" => "parenttask",
            "CHILD" => "subtask",
            _ => continue,
        };
        if !link.value.is_empty() {
            edit.edges.insert((kind, unescape(&link.value)));
        }
    }
    if !doc.alarms.is_empty() {
        let mut alarms = Vec::new();
        for a in doc.alarms {
            let alarm = if a.param("VALUE") == "DATE-TIME" {
                json!({"reminder":a.instant(site)?.ok_or_else(invalid)?})
            } else {
                let anchor = if a.param("RELATED") == "END" {
                    if fields.get("due_date").is_some_and(|v| !v.is_null())
                        || !fields.contains_key("end_date")
                    {
                        "due_date"
                    } else {
                        "end_date"
                    }
                } else {
                    "start_date"
                };
                json!({"relative_period":period(&a.value)?,"relative_to":anchor})
            };
            alarms.push(alarm)
        }
        fields.insert("reminders", Value::Array(alarms));
    }
    Ok(edit)
}
