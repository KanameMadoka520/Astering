//! Decode once, then stream a bounded CSV reader. The header is consumed
//! separately. skip_rows always refers to data records, including quoted ones.
use super::sources::{Label, Project, Task};
use crate::{Problem, Result, object::Object};
use axum::http::StatusCode;
use chrono::{DateTime, NaiveDate, NaiveDateTime, TimeZone, Utc};
use chrono_tz::Tz;
use csv::{ReaderBuilder, StringRecord};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashSet},
};

const BAD: Problem = Problem::Request(StatusCode::BAD_REQUEST, 14003, "Invalid CSV file.");
const CONFIG: Problem =
    Problem::Request(StatusCode::BAD_REQUEST, 14016, "Invalid CSV configuration.");
const EMPTY: Problem =
    Problem::Request(StatusCode::BAD_REQUEST, 14012, "The import file is empty.");
const LIMIT: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14006,
    "Too many CSV rows, fields or labels.",
);
const FIELDS: &[(&str, &str)] = &[
    (
        "title",
        "title|name|task|subject|summary|标题|名称|任务|任务名称|主题",
    ),
    (
        "description",
        "description|content|notes|details|body|text|描述|内容|备注|正文",
    ),
    (
        "due_date",
        "due|due_date|duedate|deadline|due date|截止|截止日期|到期时间|截止时间",
    ),
    (
        "start_date",
        "start|start_date|startdate|begin|start date|开始|开始日期|开始时间",
    ),
    (
        "end_date",
        "end|end_date|enddate|finish|end date|结束|结束日期|结束时间",
    ),
    (
        "done",
        "done|completed|complete|finished|status|is_done|状态|完成|是否完成",
    ),
    ("priority", "priority|importance|urgent|prio|优先级|重要性"),
    (
        "labels",
        "labels|tags|categories|category|label|tag|标签|类别|分类",
    ),
    (
        "project",
        "project|list|folder|group|project_name|list_name|项目|列表|分组|项目名称",
    ),
    (
        "reminder",
        "reminder|remind|alert|notification|提醒|提醒时间",
    ),
];
const DATES: &[(&str, &str)] = &[
    ("2006-01-02", "%Y-%m-%d"),
    ("2006-01-02T15:04:05", "%Y-%m-%dT%H:%M:%S%.f"),
    ("2006-01-02T15:04:05Z07:00", "%+"),
    ("2006-01-02T15:04:05-0700", "%Y-%m-%dT%H:%M:%S%.f%z"),
    ("02/01/2006", "%d/%m/%Y"),
    ("01/02/2006", "%m/%d/%Y"),
    ("02-01-2006", "%d-%m-%Y"),
    ("01-02-2006", "%m-%d-%Y"),
    ("Jan 2, 2006", "%b %e, %Y"),
    ("2 Jan 2006", "%e %b %Y"),
    ("02/01/2006 15:04", "%d/%m/%Y %H:%M"),
    ("01/02/2006 15:04", "%m/%d/%Y %H:%M"),
    ("2006-01-02 15:04:05", "%Y-%m-%d %H:%M:%S%.f"),
    ("2006/01/02", "%Y/%m/%d"),
    ("02.01.2006", "%d.%m.%Y"),
    ("02.01.2006 15:04", "%d.%m.%Y %H:%M"),
    ("2006-01-02 15:04", "%Y-%m-%d %H:%M"),
    ("Mon, 02 Jan 2006 15:04:05 -0700", "%a, %d %b %Y %T %z"),
    ("02 Jan 06 15:04 -0700", "%d %b %y %H:%M %z"),
    ("Mon Jan _2 15:04:05 2006", "%a %b %e %T %Y"),
    ("Mon Jan _2 15:04:05 MST 2006", "%a %b %e %T %Z %Y"),
    ("Monday, 02-Jan-06 15:04:05 MST", "%A, %d-%b-%y %T %Z"),
    ("Mon, 02 Jan 2006 15:04:05 MST", "%a, %d %b %Y %T %Z"),
    ("02 Jan 06 15:04 MST", "%d %b %y %H:%M %Z"),
];

#[derive(Deserialize)]
struct Mapping {
    column_index: usize,
    attribute: String,
}
#[derive(Deserialize)]
pub(super) struct Config {
    #[serde(default)]
    delimiter: String,
    #[serde(default)]
    quote_char: String,
    #[serde(default)]
    date_format: String,
    #[serde(default)]
    skip_rows: usize,
    #[serde(deserialize_with = "crate::object::array")]
    mapping: Vec<Mapping>,
}
impl Config {
    pub(super) fn parse(text: &str) -> Result<Self> {
        let Object(mut c): Object<Config> = serde_json::from_str(text).map_err(|_| CONFIG)?;
        if c.delimiter.is_empty() {
            c.delimiter = ",".into()
        }
        if c.quote_char.is_empty() {
            c.quote_char = "\"".into()
        }
        let mut used = HashSet::new();
        if !matches!(c.delimiter.as_str(), "," | ";" | "\t" | "|")
            || !matches!(c.quote_char.as_str(), "\"" | "'")
            || c.mapping.is_empty()
            || c.mapping.len() > 512
            || c.date_format.len() > 100
            || c.mapping.iter().any(|m| {
                m.column_index >= 512
                    || !used.insert(m.column_index)
                    || m.attribute != "ignore" && !FIELDS.iter().any(|f| f.0 == m.attribute)
            })
        {
            return Err(CONFIG);
        }
        Ok(c)
    }
}
fn decode(data: &[u8]) -> Result<Cow<'_, str>> {
    if data.starts_with(&[255, 254]) || data.starts_with(&[254, 255]) {
        if !data.len().is_multiple_of(2) {
            return Err(BAD);
        }
        let units = data[2..].as_chunks::<2>().0.iter().map(|p| {
            if data[0] == 255 {
                u16::from_le_bytes(*p)
            } else {
                u16::from_be_bytes(*p)
            }
        });
        return char::decode_utf16(units)
            .collect::<std::result::Result<String, _>>()
            .map(Cow::Owned)
            .map_err(|_| BAD);
    }
    let text = std::str::from_utf8(data).map_err(|_| BAD)?;
    Ok(Cow::Borrowed(text.trim_start_matches('\u{feff}')))
}
fn parse_date(value: &str, layout: &str, tz: Tz) -> Option<DateTime<Utc>> {
    let local = if layout.contains("%z") || layout == "%+" {
        return DateTime::parse_from_str(value, layout)
            .ok()
            .map(|d| d.to_utc());
    } else if layout.contains("%H") || layout.contains("%T") {
        NaiveDateTime::parse_from_str(value, layout).ok()?
    } else {
        NaiveDate::parse_from_str(value, layout)
            .ok()?
            .and_hms_opt(0, 0, 0)?
    };
    tz.from_local_datetime(&local)
        .earliest()
        .map(|d| d.to_utc())
}
fn date(value: &str, format: &str, tz: Tz) -> Option<DateTime<Utc>> {
    if value.is_empty() || value.len() > 128 {
        return None;
    }
    let first = DATES.iter().find(|f| f.0 == format);
    first
        .into_iter()
        .chain(DATES)
        .find_map(|f| parse_date(value, f.1, tz))
}

fn read(
    rows: usize,
    data: &str,
    delimiter: u8,
    quote: u8,
    mut row: impl FnMut(&StringRecord, usize) -> Result<()>,
) -> Result<usize> {
    if data.contains('\0') {
        return Err(BAD);
    }
    // Bound single-record allocations even for a file made entirely of delimiters.
    let mut fields = 0;
    for b in data.bytes() {
        if b == b'\n' || b == b'\r' {
            fields = 0
        } else if b == delimiter {
            fields += 1;
            if fields > 4096 {
                return Err(LIMIT);
            }
        }
    }
    let mut reader = ReaderBuilder::new()
        .delimiter(delimiter)
        .quote(quote)
        .flexible(true)
        .has_headers(false)
        .from_reader(data.as_bytes());
    let mut record = StringRecord::new();
    let mut i = 0;
    while reader.read_record(&mut record).map_err(|_| BAD)? {
        if i > rows || record.len() > 512 || record.as_slice().len() > 256 * 1024 {
            return Err(LIMIT);
        }
        row(&record, i)?;
        i += 1;
    }
    i.checked_sub(1).ok_or(EMPTY)
}
pub(super) fn detect(data: &[u8], rows: usize) -> Result<Value> {
    let data = decode(data)?;
    let line = data.lines().find(|s| !s.trim().is_empty()).ok_or(EMPTY)?;
    let quote = if line.trim_start().starts_with('\'') && line.trim_end().ends_with('\'') {
        b'\''
    } else {
        b'"'
    };
    let mut delimiter = b',';
    let mut best = 0;
    for &d in b",;\t|" {
        let n = line.bytes().filter(|b| *b == d).count();
        if n > best {
            best = n;
            delimiter = d
        }
    }
    let mut columns = vec![];
    let mut preview = vec![];
    let mut mapping = vec![];
    let mut dates = Vec::new();
    let mut scores = [0usize; DATES.len()];
    read(rows, &data, delimiter, quote, |r, i| {
        if i == 0 {
            let mut used = HashSet::new();
            for (j, k) in r.iter().enumerate() {
                let key = k.trim().to_lowercase();
                let a = FIELDS
                    .iter()
                    .find(|f| f.1.split('|').any(|w| key == w))
                    .map(|f| f.0)
                    .filter(|a| *a == "labels" || used.insert(*a))
                    .unwrap_or("ignore");
                if a.ends_with("_date") {
                    dates.push(j)
                }
                columns.push(k.trim().to_owned());
                mapping.push(json!({"column_index":j,"column_name":k.trim(),"attribute":a}));
            }
        } else {
            if i <= 5 {
                preview.push(r.iter().map(str::to_owned).collect::<Vec<_>>())
            }
            if i <= 10 {
                for v in dates
                    .iter()
                    .filter_map(|j| r.get(*j))
                    .filter(|s| s.len() <= 128)
                {
                    for (j, f) in DATES.iter().enumerate() {
                        scores[j] +=
                            usize::from(parse_date(v.trim(), f.1, chrono_tz::UTC).is_some())
                    }
                }
            }
        }
        Ok(())
    })?;
    let best = scores.iter().max().unwrap();
    let layout = DATES[scores.iter().position(|v| v == best).unwrap()].0;
    Ok(
        json!({"columns":columns,"delimiter":char::from(delimiter),"quote_char":char::from(quote),"date_format":layout,"suggested_mapping":mapping,"preview_rows":preview}),
    )
}
fn priority(v: &str) -> i64 {
    if let Ok(n) = v.parse::<i64>() {
        return n.clamp(0, 5);
    }
    let v = v.to_lowercase();
    for (key, n) in [
        ("urgent", 5),
        ("highest", 5),
        ("紧急", 5),
        ("最高", 5),
        ("high", 4),
        ("高", 4),
        ("normal", 3),
        ("medium", 3),
        ("中", 3),
        ("最低", 1),
        ("lowest", 1),
        ("low", 2),
        ("低", 2),
    ] {
        if v.contains(key) {
            return n;
        }
    }
    0
}

fn convert(r: &StringRecord, c: &Config, id: i64, tz: Option<Tz>) -> Result<(String, Task, Value)> {
    let mut task = Task {
        id,
        ..Task::default()
    };
    let mut project = String::new();
    let mut preview = json!({});
    for m in &c.mapping {
        let v = r.get(m.column_index).unwrap_or_default().trim();
        if v.is_empty() {
            continue;
        }
        match m.attribute.as_str() {
            "title" => task.title = v.into(),
            "description" => task.description = v.into(),
            "done" => {
                task.done = matches!(
                    v.to_lowercase().as_str(),
                    "true" | "yes" | "1" | "done" | "completed" | "是" | "已完成" | "完成"
                )
            }
            "priority" => task.priority = priority(v),
            "project" => project = v.into(),
            "labels" => {
                for label in v
                    .split([',', '，'])
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if task.labels.len() >= 256 {
                        return Err(LIMIT);
                    }
                    task.labels.push(Label {
                        title: label.into(),
                        ..Default::default()
                    })
                }
            }
            "due_date" | "start_date" | "end_date" | "reminder" => {
                if let Some(tz) = tz {
                    let dt = date(v, &c.date_format, tz);
                    match m.attribute.as_str() {
                        "due_date" => task.due = dt,
                        "start_date" => task.start = dt,
                        "end_date" => task.end = dt,
                        _ => task.reminder_at = dt,
                    }
                } else if m.attribute != "reminder" {
                    preview[&m.attribute] = v.into()
                }
            }
            _ => {}
        }
    }
    if tz.is_none() {
        preview["title"] = json!(task.title);
        preview["description"] = json!(task.description);
        preview["done"] = json!(task.done);
        preview["priority"] = json!(task.priority);
        if !task.labels.is_empty() {
            preview["labels"] = json!(task.labels.iter().map(|l| &l.title).collect::<Vec<_>>())
        }
        if !project.is_empty() {
            preview["project"] = json!(project)
        }
    }
    if task.title.is_empty() {
        task.title = "Untitled Task".into()
    }
    if task.done {
        task.done_at = Some(Utc::now())
    }
    Ok((project, task, preview))
}
pub(super) fn preview(data: &[u8], c: &Config, rows: usize) -> Result<Value> {
    let mut tasks = vec![];
    let data = decode(data)?;
    let total = read(
        rows,
        &data,
        c.delimiter.as_bytes()[0],
        c.quote_char.as_bytes()[0],
        |r, i| {
            if i > c.skip_rows && tasks.len() < 5 {
                tasks.push(convert(r, c, i as i64, None)?.2)
            }
            Ok(())
        },
    )?;
    Ok(json!({"tasks":tasks,"total_rows":total.saturating_sub(c.skip_rows)}))
}
pub(super) fn projects(data: &[u8], c: &Config, tz: Tz, rows: usize) -> Result<Vec<Project>> {
    let data = decode(data)?;
    let mut groups = BTreeMap::<String, Vec<Task>>::new();
    let mut labels = 0;
    read(
        rows,
        &data,
        c.delimiter.as_bytes()[0],
        c.quote_char.as_bytes()[0],
        |r, i| {
            if i > c.skip_rows {
                let (name, t, _) = convert(r, c, i as i64, Some(tz))?;
                labels += t.labels.len();
                if labels > 100_000 {
                    return Err(LIMIT);
                }
                groups
                    .entry(if name.is_empty() {
                        "Tasks".into()
                    } else {
                        name
                    })
                    .or_default()
                    .push(t)
            }
            Ok(())
        },
    )?;
    if groups.is_empty() {
        return Err(EMPTY);
    }
    let mut root = Project {
        id: 1,
        title: "Imported from CSV".into(),
        ..Default::default()
    };
    if groups.len() == 1 {
        root.tasks = groups.pop_first().unwrap().1
    }
    let mut all = vec![root];
    all.extend(
        groups
            .into_iter()
            .enumerate()
            .map(|(i, (title, tasks))| Project {
                id: i as i64 + 2,
                parent: Some(1),
                title,
                tasks,
                ..Default::default()
            }),
    );
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn detect(data: &[u8]) -> Result<Value> {
        super::detect(data, 100_000)
    }
    fn preview(data: &[u8], c: &Config) -> Result<Value> {
        super::preview(data, c, 100_000)
    }
    fn projects(data: &[u8], c: &Config, tz: Tz) -> Result<Vec<Project>> {
        super::projects(data, c, tz, 100_000)
    }
    fn mapping(data: &[u8]) -> Config {
        let mut v = detect(data).unwrap();
        v["mapping"] = v["suggested_mapping"].take();
        Config::parse(&v.to_string()).unwrap()
    }
    #[test]
    fn unicode_and_multiline_dates() {
        let raw = "标题;项目;备注;优先级;标签;截止日期;提醒时间;完成\r\n测试;火车;\"两行;\n这是一行\";紧急;甲，乙;31/12/2026;2026-12-30 20:30;已完成\r\nTwo;World;test;low;;15/04/2027;;no";
        let bytes = "\u{feff}"
            .encode_utf16()
            .chain(raw.encode_utf16())
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>();
        let c = mapping(&bytes);
        assert_eq!(c.delimiter, ";");
        assert_eq!(c.date_format, "02/01/2006");
        let v = preview(&bytes, &c).unwrap();
        assert_eq!(v["total_rows"], 2);
        assert_eq!(v["tasks"][0]["labels"], json!(["甲", "乙"]));
        assert_eq!(v["tasks"][0]["description"], "两行;\n这是一行");
        let result = projects(&bytes, &c, chrono_tz::Asia::Shanghai).unwrap();
        assert_eq!(result.len(), 3);
        let t = &result.iter().find(|p| p.title == "火车").unwrap().tasks[0];
        assert!(t.done);
        assert_eq!(t.priority, 5);
        assert_eq!(t.due.unwrap().to_rfc3339(), "2026-12-30T16:00:00+00:00");
        assert_eq!(
            t.reminder_at.unwrap().to_rfc3339(),
            "2026-12-30T12:30:00+00:00"
        );
    }
    #[test]
    fn bounded_rows_and_mapping() {
        let data = b"Name\tNotes\r\na\tfirst\r\nb\tsecond\n";
        let mut c = mapping(data);
        c.skip_rows = 1;
        assert_eq!(preview(data, &c).unwrap()["total_rows"], 1);
        assert_eq!(
            projects(data, &c, chrono_tz::UTC).unwrap()[0].tasks[0].title,
            "b"
        );
        assert!(Config::parse(r#"{"mapping":[{"column_index":0,"attribute":"title"},{"column_index":0,"attribute":"description"}]}"#).is_err());
        assert!(detect(b"").is_err());
        assert!(detect(b"\xff\xfe\x13").is_err());
        assert!(detect(&[b','; 8192]).is_err());
        assert!(detect(format!("Title\n{}", "a\n".repeat(100001)).as_bytes()).is_err());
    }
    #[test]
    fn config_and_each_mapping_require_field_names() {
        assert!(
            Config::parse(r#"[";","", "",0,[{"column_index":0,"attribute":"title"}]]"#).is_err()
        );
        assert!(Config::parse(r#"{"mapping":[[0,"title"]]}"#).is_err());
        assert!(
            Config::parse(
                r#"{"mapping":[{"column_index":0,"column_name":"名称","attribute":"title"}]}"#
            )
            .is_ok()
        );
    }
    #[test]
    fn date_order_and_offset() {
        assert_eq!(
            date("02/04/2026", "01/02/2006", chrono_tz::UTC)
                .unwrap()
                .to_rfc3339(),
            "2026-02-04T00:00:00+00:00"
        );
        assert_eq!(
            date("2026-12-26T14:00:00+08:00", "", chrono_tz::UTC)
                .unwrap()
                .to_rfc3339(),
            "2026-12-26T06:00:00+00:00"
        );
    }
}
