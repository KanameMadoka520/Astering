//! .81 filter expressions. SQL fragments originate only in the field/operator
//! tables here. Even values in saved project views are treated as user input.
use super::{Page, Problem, Result};
use chrono::{DateTime, NaiveDate, NaiveDateTime};
use sqlx::{Postgres, QueryBuilder};

mod relative;
mod search;
pub(crate) use search::search;
mod time;

type Sql = QueryBuilder<Postgres>;

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Int,
    Float,
    Bool,
    Text,
    Date,
}
fn column(field: &str) -> Result<(&'static str, Kind)> {
    use Kind::*;
    Ok(match field {
        "id" => ("t.id", Int),
        "project" | "project_id" => ("t.project_id", Int),
        "index" => ("t.index", Int),
        "priority" => ("t.priority", Int),
        "repeat_after" => ("t.repeat_after", Int),
        "created_by_id" => ("t.created_by_id", Int),
        "percent_done" => ("t.percent_done", Float),
        "done" => ("t.done", Bool),
        "all_day" => ("t.all_day", Bool),
        "title" => ("t.title", Text),
        "description" => ("t.description", Text),
        "hex_color" => ("t.hex_color", Text),
        "uid" => ("t.uid", Text),
        "all_day_start" => ("t.all_day_start", Text),
        "all_day_end" => ("t.all_day_end", Text),
        "created" => ("t.created", Date),
        "updated" => ("t.updated", Date),
        "start_date" => ("t.start_date", Date),
        "end_date" => ("t.end_date", Date),
        "due_date" => ("t.due_date", Date),
        "done_at" => ("t.done_at", Date),
        _ => return Err(Problem::invalid()),
    })
}

pub(crate) fn sort(page: &Page, view: bool) -> Result<String> {
    let values = |key: &str| {
        page.params
            .get(key)
            .into_iter()
            .flatten()
            .flat_map(|x| x.split(','))
            .map(str::trim)
            .collect::<Vec<_>>()
    };
    let mut keys = values("sort_by");
    let dirs = values("order_by");
    if keys.is_empty() {
        keys.push(if view { "position" } else { "id" })
    }
    if dirs.len() > keys.len() || keys.len() > 16 {
        return Err(Problem::invalid());
    }
    let mut order = Vec::new();
    for (i, key) in keys.iter().enumerate() {
        let direction = match dirs.get(i).copied().unwrap_or("asc") {
            "asc" => " ASC NULLS LAST",
            "desc" => " DESC NULLS LAST",
            _ => return Err(Problem::invalid()),
        };
        let field = match *key {
            // .81 accepts this sort even on ordinary PostgreSQL. Only a
            // scoring backend can apply it. Preserve all other sort indices.
            "relevance" => continue,
            "position" if view => "pos.position",
            _ => column(key)?.0,
        };
        order.push(format!("{field}{direction}"));
    }
    if !keys.contains(&"id") {
        order.push("t.id".into())
    }
    Ok(order.join(","))
}

struct ImportedId {
    field: String,
    from_end: (usize, usize),
    value: String,
}

struct Parser<'a> {
    text: &'a str,
    output: &'a mut Sql,
    nulls: bool,
    view: Option<i64>,
    zone: &'a str,
    count: usize,
    references: Option<Vec<ImportedId>>,
    time_entries: bool,
}
impl Parser<'_> {
    fn take(&mut self, token: &str) -> bool {
        self.text = self.text.trim_start();
        if let Some(after) = self.text.strip_prefix(token) {
            self.text = after;
            true
        } else {
            false
        }
    }
    fn group(&mut self, depth: usize) -> Result<()> {
        if depth > 16 {
            return Err(Problem::invalid());
        }
        self.output.push("(");
        loop {
            if self.take("(") {
                self.group(depth + 1)?;
                if !self.take(")") {
                    return Err(Problem::invalid());
                }
            } else {
                self.count += 1;
                if self.count > 128 {
                    return Err(Problem::invalid());
                }
                self.condition()?;
            }
            if self.take("&&") {
                self.output.push(" AND ");
            } else if self.take("||") {
                self.output.push(" OR ");
            } else {
                break;
            }
        }
        self.output.push(")");
        Ok(())
    }
    fn value(&mut self) -> Result<String> {
        self.text = self.text.trim_start();
        if let Some(c @ ('\'' | '"')) = self.text.chars().next() {
            let mut quoted = String::new();
            let mut chars = self.text[1..].chars();
            while let Some(ch) = chars.next() {
                if ch == c {
                    self.text = chars.as_str();
                    return Ok(quoted);
                }
                if ch == '\\' {
                    quoted.push(chars.next().ok_or_else(Problem::invalid)?)
                } else {
                    quoted.push(ch)
                }
            }
            return Err(Problem::invalid());
        }
        let end = self
            .text
            .find([')', '&', '|', '('])
            .unwrap_or(self.text.len());
        let value = self.text[..end].trim();
        if value.is_empty() {
            return Err(Problem::invalid());
        }
        self.text = &self.text[end..];
        Ok(value.to_string())
    }
    fn condition(&mut self) -> Result<()> {
        let n = self
            .text
            .bytes()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == b'_')
            .count();
        let name = &self.text[..n];
        self.text = &self.text[n..];
        let op = ["not in ", "in ", "!=", "<=", ">=", "=", "<", ">", "like "]
            .into_iter()
            .find(|t| self.take(t))
            .ok_or_else(Problem::invalid)?;
        self.text = self.text.trim_start();
        let start = self.text.len();
        let value = self.value()?;
        if self.time_entries {
            return self.time_condition(name, op, &value);
        }
        if let Some(keys) = self.references.as_mut()
            && matches!(
                name,
                "id" | "project" | "project_id" | "labels" | "bucket_id"
            )
            && matches!(op, "=" | "!=" | "in " | "not in ")
        {
            keys.push(ImportedId {
                field: name.to_owned(),
                from_end: (start, self.text.len()),
                value: value.clone(),
            });
        }
        if name == "labels" || name == "assignees" {
            if !matches!(op, "=" | "!=" | "in " | "not in ") {
                return Err(Problem::invalid());
            }
            // The default .81 "My Open Tasks" filter stores a username.
            // Resolve it only through the current task's assignments.
            if name == "assignees" && value.split(',').any(|v| v.trim().parse::<i64>().is_err()) {
                let usernames = value
                    .split(',')
                    .map(|s| s.trim().to_owned())
                    .collect::<Vec<_>>();
                if usernames.len() > 256
                    || usernames.iter().any(|s| s.is_empty() || s.len() > 255)
                    || (usernames.len() != 1 && matches!(op, "=" | "!="))
                {
                    return Err(Problem::invalid());
                }
                self.output.push("(");
                if matches!(op, "!=" | "not in ") {
                    self.output.push("NOT ");
                }
                self.output.push("EXISTS (SELECT 1 FROM task_assignees a JOIN users au ON au.id=a.user_id WHERE a.task_id=t.id AND au.username=ANY(").push_bind(usernames).push("))");
                if self.nulls {
                    self.output.push(
                        " OR NOT EXISTS(SELECT 1 FROM task_assignees a WHERE a.task_id=t.id)",
                    );
                }
                self.output.push(")");
                return Ok(());
            }
            let ids = value
                .split(',')
                .map(|s| number(s.trim()))
                .collect::<Result<Vec<_>>>()?;
            if ids.len() > 256
                || ids.iter().any(|id| *id < 1)
                || (ids.len() != 1 && matches!(op, "=" | "!="))
            {
                return Err(Problem::invalid());
            }
            let (table, column) = if name == "labels" {
                ("label_tasks", "label_id")
            } else {
                ("task_assignees", "user_id")
            };
            self.output.push("(");
            if matches!(op, "!=" | "not in ") {
                self.output.push("NOT ");
            }
            self.output
                .push("EXISTS (SELECT 1 FROM ")
                .push(table)
                .push(" r WHERE r.task_id=t.id AND r.")
                .push(column)
                .push("=ANY(")
                .push_bind(ids)
                .push("))");
            if self.nulls {
                self.output
                    .push(" OR NOT EXISTS (SELECT 1 FROM ")
                    .push(table)
                    .push(" r WHERE r.task_id=t.id)");
            }
            self.output.push(")");
            return Ok(());
        }
        if matches!(op, "in " | "not in ") {
            let (field, kind) = column(name)?;
            if kind != Kind::Int {
                return Err(Problem::invalid());
            }
            let ids = value
                .split(',')
                .map(|s| number(s.trim()))
                .collect::<Result<Vec<_>>>()?;
            if ids.len() > 256 {
                return Err(Problem::invalid());
            }
            self.output
                .push("(")
                .push(field)
                .push(if op == "in " { "=ANY(" } else { "<>ALL(" })
                .push_bind(ids)
                .push(")");
            if self.nulls {
                self.output
                    .push(" OR ")
                    .push(field)
                    .push(" IS NULL OR ")
                    .push(field)
                    .push("=0");
            }
            self.output.push(")");
            return Ok(());
        }
        if name == "bucket_id" {
            let v = self.view.ok_or_else(Problem::invalid)?;
            if !matches!(op, "=" | "!=") {
                return Err(Problem::invalid());
            }
            if op == "!=" {
                self.output.push("NOT ");
            }
            self.output.push("EXISTS (SELECT 1 FROM task_buckets tb WHERE tb.task_id=t.id AND tb.project_view_id=")
                .push_bind(v).push(" AND tb.bucket_id=").push_bind(number(&value)?).push(")");
            return Ok(());
        }
        let (field, kind) = column(name)?;
        if kind == Kind::Date && value == "null" {
            let comparison = match op {
                "=" => " IS NULL)",
                "!=" => " IS NOT NULL)",
                _ => return Err(Problem::invalid()),
            };
            // Historical task rows may still represent an absent date with the Go zero time.
            self.output
                .push("(NULLIF(")
                .push(field)
                .push(", TIMESTAMP '0001-01-01')")
                .push(comparison);
            return Ok(());
        }
        self.output.push("(").push(field);
        if op == "like " {
            if kind != Kind::Text {
                return Err(Problem::invalid());
            }
            self.output.push(" LIKE ").push_bind(format!("%{value}%"));
        } else {
            self.output.push(op);
            match kind {
                Kind::Int => {
                    self.output.push_bind(number(&value)?);
                }
                Kind::Bool => {
                    self.output.push_bind(match value.as_str() {
                        "true" | "1" => true,
                        "false" | "0" => false,
                        _ => return Err(Problem::invalid()),
                    });
                }
                Kind::Float => {
                    self.output.push_bind(
                        value
                            .parse::<f64>()
                            .ok()
                            .filter(|v| v.is_finite())
                            .ok_or_else(Problem::invalid)?,
                    );
                }
                Kind::Text => {
                    self.output.push_bind(value);
                }
                Kind::Date => self.timestamp(&value)?,
            }
        }
        if self.nulls {
            self.output.push(" OR ").push(field).push(" IS NULL");
            if kind == Kind::Int {
                self.output.push(" OR ").push(field).push("=0");
            }
        }
        self.output.push(")");
        Ok(())
    }
    fn timestamp(&mut self, value: &str) -> Result<()> {
        if let Some(text) = value.strip_prefix("now") {
            return relative::write(self.output, text, self.zone);
        }
        if let Ok(date) = DateTime::parse_from_rfc3339(value) {
            self.output.push_bind(date.naive_utc());
            return Ok(());
        }
        let date = NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .map(|d| d.and_time(chrono::NaiveTime::MIN))
            .or_else(|_| NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S"))
            .or_else(|_| NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M"))
            .map_err(|_| Problem::invalid())?;
        self.output
            .push("((")
            .push_bind(date)
            .push(" AT TIME ZONE ")
            .push_bind(self.zone.to_owned())
            .push(") AT TIME ZONE 'UTC')");
        Ok(())
    }
}
fn number(s: &str) -> Result<i64> {
    s.parse().map_err(|_| Problem::invalid())
}
pub(crate) fn add(
    q: &mut Sql,
    text: &str,
    nulls: bool,
    view: Option<i64>,
    zone: &str,
) -> Result<()> {
    expression(q, text, nulls, view, zone, false)
}
pub(crate) fn add_time_entry(q: &mut Sql, text: &str, zone: &str) -> Result<()> {
    expression(q, text, false, None, zone, true)
}
fn expression(
    q: &mut Sql,
    text: &str,
    nulls: bool,
    view: Option<i64>,
    zone: &str,
    time_entries: bool,
) -> Result<()> {
    if text.trim().is_empty() {
        return Ok(());
    }
    if text.len() > 16384 || text.contains('\0') {
        return Err(Problem::invalid());
    }
    q.push(" AND ");
    let mut parser = Parser {
        text,
        output: q,
        nulls,
        view,
        zone,
        count: 0,
        references: None,
        time_entries,
    };
    parser.group(0)?;
    if !parser.text.trim().is_empty() {
        return Err(Problem::invalid());
    }
    Ok(())
}

/// Remap only numeric identifiers parsed by the real grammar. A search
/// expression inside an escaped quoted title must remain byte-for-byte intact.
pub(crate) fn import_ids(text: &str, resolve: impl Fn(&str, i64) -> i64) -> Result<String> {
    if text.trim().is_empty() {
        return Ok(text.into());
    }
    if text.len() > 16384 || text.contains('\0') {
        return Err(Problem::invalid());
    }
    let mut query = Sql::new("SELECT 1 WHERE true");
    let mut parser = Parser {
        text,
        output: &mut query,
        nulls: false,
        view: Some(1),
        zone: "UTC",
        count: 0,
        references: Some(Vec::new()),
        time_entries: false,
    };
    parser.group(0)?;
    if !parser.text.trim().is_empty() {
        return Err(Problem::invalid());
    }
    let mut result = text.to_owned();
    for key in parser.references.unwrap_or_default().into_iter().rev() {
        let ids = key
            .value
            .split(',')
            .map(|s| number(s.trim()).map(|n| resolve(&key.field, n).to_string()))
            .collect::<Result<Vec<_>>>()?;
        let (start, end) = key.from_end;
        result.replace_range(text.len() - start..text.len() - end, &ids.join(","));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_and_parameterized() {
        let mut q = Sql::new("SELECT 1 WHERE true");
        add(&mut q,"((start_date >= '2026-10-01' && end_date <= '2026-10-31') || title like '设计 && 回顾') && done = false",true,None,"UTC").unwrap();
        assert!(!q.sql().as_str().contains("设计"));
        assert!(!q.sql().as_str().contains("2026"));
        assert!(q.sql().as_str().contains("t.end_date IS NULL"));
        for bad in [
            "priority > two",
            "(",
            ")",
            "done = true &&",
            "title = 'abc",
            "start_date = 2026-02-29",
            "bucket_id = 5",
            "unsupported = 1",
            "done == true",
            "(done = true) x",
        ] {
            assert!(
                add(&mut Sql::new(""), bad, false, None, "UTC").is_err(),
                "{bad}"
            );
        }
        let deep = format!("{}done = true{}", "(".repeat(19), ")".repeat(19));
        assert!(add(&mut q, &deep, false, None, "UTC").is_err());
    }
    #[test]
    fn date_null_checks_keep_absence_separate_from_window() {
        let mut query = Sql::new("SELECT 1 WHERE true");
        add(
            &mut query,
            "((start_date >= '2030-01-07' && start_date < '2030-01-29') || (all_day = false && start_date = null && end_date = null && due_date = null)) && done_at != null",
            false,
            None,
            "Asia/Shanghai",
        )
        .unwrap();
        let sql = query.sql();
        let sql = sql.as_str();
        for field in ["start_date", "end_date", "due_date"] {
            assert!(sql.contains(&format!(
                "NULLIF(t.{field}, TIMESTAMP '0001-01-01') IS NULL"
            )));
        }
        assert!(sql.contains("NULLIF(t.done_at, TIMESTAMP '0001-01-01') IS NOT NULL"));
        assert!(!sql.contains("2030-01-07"));
        assert!(!sql.contains("Asia/Shanghai"));
        assert!(!sql.contains("t.start_date IS NULL"));
        let mut explicit = Sql::new("SELECT 1 WHERE true");
        add(&mut explicit, "due_date != null", true, None, "UTC").unwrap();
        assert!(!explicit.sql().as_str().contains(" OR "));
        for invalid in [
            "due_date < null",
            "due_date like null",
            "done = null",
            "priority = null",
        ] {
            assert!(add(&mut Sql::new(""), invalid, false, None, "UTC").is_err());
        }
    }

    #[test]
    fn ordinary_postgres_skips_score_without_shifting_sort_direction() {
        let page = Page::parse(
            Some(
                "sort_by=done&sort_by=relevance&sort_by=id&order_by=asc&order_by=asc&order_by=desc",
            ),
            50,
        )
        .unwrap();
        assert_eq!(
            sort(&page, false).unwrap(),
            "t.done ASC NULLS LAST,t.id DESC NULLS LAST"
        );
        let page = Page::parse(Some("sort_by=relevance"), 50).unwrap();
        assert_eq!(sort(&page, false).unwrap(), "t.id");
        let page = Page::parse(Some("sort_by=relevance&order_by=sideways"), 50).unwrap();
        assert!(sort(&page, false).is_err());
        assert!(column("relevance").is_err());
    }
    #[test]
    fn total_order() {
        let p=Page::parse(Some("sort_by=start_date&sort_by=done&sort_by=id&order_by=asc&order_by=asc&order_by=desc"),50).unwrap();
        assert_eq!(
            sort(&p, true).unwrap(),
            "t.start_date ASC NULLS LAST,t.done ASC NULLS LAST,t.id DESC NULLS LAST"
        )
    }
}
