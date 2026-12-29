//! .81 reminder ranges use one row for adjacent bounds. A task with
//! reminders on either side of the window must not match the window.
use super::{Problem, Result, Writer, number, search};

use super::grammar::RANGE;
impl Writer<'_> {
    pub(super) fn bucket(&mut self, op: &str, value: &str) -> Result<()> {
        let view = self.view.ok_or_else(Problem::invalid)?;
        let mut ids = value
            .split(',')
            .map(|s| number(s.trim()))
            .collect::<Result<Vec<_>>>()?;
        if !matches!(op, "=" | "!=" | "in " | "not in ")
            || ids.len() > 256
            || (ids.len() != 1 && matches!(op, "=" | "!="))
        {
            return Err(Problem::invalid());
        }
        let negative = matches!(op, "!=" | "not in ");
        // A computed lane is a zero-based rule, never an id from another
        // board. Expand only this predicate, never text inside other values.
        // Inside the rule itself bucket_id refers to stored placement, as in
        // the board projection. Taking columns here prevents recursive rules.
        if let Some(columns) = self.columns.take() {
            if columns.len() > 50 {
                return Err(Problem::invalid());
            }
            ids.sort_unstable();
            ids.dedup();
            let nulls = self.nulls;
            self.output
                .push(if negative { "NOT (FALSE" } else { "(FALSE" });
            for index in ids {
                let Some(column) = usize::try_from(index).ok().and_then(|i| columns.get(i)) else {
                    continue;
                };
                let rule = &column["filter"];
                if !rule.is_object() {
                    return Err(Problem::invalid());
                }
                self.nulls = nulls || rule["filter_include_nulls"] == true;
                let term = rule["s"].as_str().unwrap_or_default();
                let text = rule["filter"].as_str().unwrap_or_default();
                self.budget.lane(term)?;
                self.output.push(" OR (TRUE");
                search(self.output, term);
                if !text.trim().is_empty() {
                    let group = self.budget.parse(text)?;
                    self.output.push(" AND ");
                    self.group(group)?;
                }
                self.output.push(")");
            }
            self.output.push(")");
            self.columns = Some(columns);
            self.nulls = nulls;
            return Ok(());
        }
        // A missing physical placement is not a match for != either. With
        // include-empty, also keep absent and unassigned rows for THIS view.
        const PLACEMENT: &str =
            "EXISTS (SELECT 1 FROM task_buckets tb WHERE tb.task_id=t.id AND tb.project_view_id=";
        self.output
            .push("(")
            .push(PLACEMENT)
            .push_bind(view)
            .push(" AND (tb.bucket_id")
            .push(if negative { "<>ALL(" } else { "=ANY(" })
            .push_bind(ids)
            .push(")");
        if self.nulls {
            self.output
                .push(" OR tb.bucket_id IS NULL OR tb.bucket_id=0");
        }
        self.output.push("))");
        if self.nulls {
            self.output
                .push(" OR NOT ")
                .push(PLACEMENT)
                .push_bind(view)
                .push(")");
        }
        self.output.push(")");
        Ok(())
    }

    pub(super) fn reminders(
        &mut self,
        op: &str,
        value: &str,
        bounds: Vec<(&'static str, String)>,
    ) -> Result<()> {
        self.output.push("(");
        if matches!(op, "!=" | "not in ") {
            self.output.push("NOT ");
        }
        self.output
            .push("EXISTS (SELECT 1 FROM task_reminders rem WHERE rem.task_id=t.id AND ");
        match op {
            "=" | "!=" => {
                self.output.push("rem.reminder=");
                self.timestamp(value)?;
            }
            "in " | "not in " => {
                self.output.push("rem.reminder IN (");
                for (i, element) in value.split(',').enumerate() {
                    if i >= 256 {
                        return Err(Problem::invalid());
                    }
                    if i > 0 {
                        self.output.push(",");
                    }
                    self.timestamp(element.trim())?;
                }
                self.output.push(")");
            }
            _ if RANGE.contains(&op) => {
                self.output.push("rem.reminder").push(op);
                self.timestamp(value)?;
                for (bound, right) in bounds {
                    self.output.push(" AND rem.reminder").push(bound);
                    self.timestamp(&right)?;
                }
            }
            _ => return Err(Problem::invalid()),
        }
        self.output.push(")");
        if self.nulls {
            self.output
                .push(" OR NOT EXISTS (SELECT 1 FROM task_reminders r WHERE r.task_id=t.id)");
        }
        self.output.push(")");
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::tasks::filter::{Sql, add};

    #[test]
    fn only_join_neighboring_and_ranges() {
        let mut query = Sql::new("SELECT 1 WHERE true");
        add(&mut query,"(reminders >= '2027-02-01' && reminders < now+1d) || reminders < 2026-02-09 && done = false",
            false, None,"UTC").unwrap();
        assert_eq!(
            query
                .sql()
                .as_str()
                .matches("FROM task_reminders rem")
                .count(),
            2
        );
        assert!(query.sql().as_str().contains(" AND rem.reminder<"));
        assert!(!query.sql().as_str().contains("2027-02-01"));
        let mut query = Sql::new("SELECT 1 WHERE true");
        add(
            &mut query,
            "reminders = '2027-02-01' && reminders != '2027-02-03'",
            true,
            None,
            "UTC",
        )
        .unwrap();
        assert_eq!(
            query
                .sql()
                .as_str()
                .matches("FROM task_reminders rem")
                .count(),
            2
        );
        assert_eq!(query.sql().as_str().matches("OR NOT EXISTS").count(), 2);
        for bad in [
            "reminders > nonsense",
            "reminders >= now && reminders < ",
            "reminders like tomorrow",
        ] {
            assert!(add(&mut Sql::new(""), bad, false, None, "UTC").is_err());
        }
        let excess = vec!["reminders >= now"; 129].join(" && ");
        assert!(add(&mut Sql::new(""), &excess, false, None, "UTC").is_err());
    }

    #[test]
    fn creators_do_not_require_assignments_and_unmapped_labels_do_not_match() {
        let mut query = Sql::new("SELECT 1 WHERE true");
        add(
            &mut query,
            "created_by in 'alice, , bob,' && created_by != '201' && labels in 0,7",
            false,
            None,
            "UTC",
        )
        .unwrap();
        assert_eq!(
            query
                .sql()
                .as_str()
                .matches("au.id=t.created_by_id")
                .count(),
            2
        );
        assert!(!query.sql().as_str().contains("alice"));
        assert!(!query.sql().as_str().contains("task_assignees"));
        for op in ["=", "!=", "in", "not in"] {
            let rule = format!("labels {op} 0");
            add(&mut Sql::new(""), &rule, false, None, "UTC").unwrap();
        }
        for bad in ["labels = -1", "assignees = 0", "created_by = ''"] {
            assert!(add(&mut Sql::new(""), bad, false, None, "UTC").is_err());
        }
    }
}
