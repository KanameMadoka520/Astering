//! Use the same bounded lexer and date arithmetic as task filters, but a
//! separate whitelist. Opaque filter values only ever become SQL parameters.
use super::{Parser, Problem, Result};
use axum::http::StatusCode;

const FIELD: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    18003,
    "Filterable fields are user_id, task_id, project_id, start_time and end_time.",
);
const VALUE: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    18004,
    "Invalid value for this time entry filter.",
);
impl Parser<'_> {
    pub(super) fn time_condition(&mut self, field: &str, op: &str, value: &str) -> Result<()> {
        let col = match field {
            "user_id" => "entry.user_id",
            "task_id" => "entry.task_id",
            "project_id" | "project" => "entry.container_id",
            "start_time" => "entry.start_time",
            "end_time" => "entry.end_time",
            _ => return Err(FIELD),
        };
        let date = matches!(field, "start_time" | "end_time");
        self.output.push(col);
        if date && value == "null" {
            self.output.push(match op {
                "=" => " IS NULL",
                "!=" => " IS NOT NULL",
                _ => return Err(VALUE),
            });
            return Ok(());
        }
        let number = |s: &str| s.trim().parse::<i64>().map_err(|_| VALUE);
        match op {
            "in " | "not in " if !date => {
                let ids = value.split(',').map(number).collect::<Result<Vec<_>>>()?;
                if ids.len() > 256 {
                    return Err(VALUE);
                }
                self.output
                    .push(if op == "in " { " =ANY(" } else { " <>ALL(" })
                    .push_bind(ids)
                    .push(")");
            }
            "=" | "!=" | "<" | ">" | "<=" | ">=" => {
                self.output.push(op);
                if date {
                    self.timestamp(value).map_err(|_| VALUE)?;
                } else {
                    self.output.push_bind(number(value)?);
                }
            }
            _ => return Err(VALUE),
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::super::{Sql, add_time_entry};
    #[test]
    fn only_time_columns_and_bound_values() {
        let mut q = Sql::new("SELECT 1 WHERE true");
        add_time_entry(
            &mut q,
            "(project not in 37,42 && end_time = null) || (start_time > now-7d && user_id = 901)",
            "UTC",
        )
        .unwrap();
        assert!(q.sql().as_str().contains("entry.container_id <>ALL("));
        assert!(q.sql().as_str().contains("entry.end_time IS NULL"));
        for val in ["37", "42", "901", "7d"] {
            assert!(!q.sql().as_str().contains(val))
        }
        for expr in [
            "comment like secret",
            "user_id = 1 OR true",
            "start_time > null",
            "end_time in 4,5",
            "priority = 1",
        ] {
            assert!(add_time_entry(&mut Sql::new(""), expr, "UTC").is_err());
        }
    }
}
