//! Parse the bounded .81 grammar once. Keep the original value offsets so
//! importing a view never rewrites identifiers inside a quoted title.
use super::{Problem, Result};

pub(super) type Group<'s> = Vec<(Join, Term<'s>)>;
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Join {
    First,
    And,
    Or,
}
pub(super) enum Term<'s> {
    Nested(Group<'s>),
    Test(Condition<'s>),
}
pub(super) struct Condition<'s> {
    pub name: &'s str,
    pub op: &'static str,
    pub value: String,
    pub from_end: (usize, usize),
    pub bounds: Vec<(&'static str, String)>,
}
struct Grammar<'s> {
    text: &'s str,
    count: usize,
}

/// A computed column adds its own criteria to the outer query. Never give
/// each expansion another complete allowance for expressions or parameters.
#[derive(Default)]
pub(super) struct Budget {
    bytes: usize,
    count: usize,
}
impl Budget {
    pub fn lane(&mut self, term: &str) -> Result<()> {
        self.bytes += term.len();
        self.count += 1;
        if self.bytes > 16384 || self.count > 128 || term.contains('\0') {
            return Err(Problem::invalid());
        }
        Ok(())
    }

    pub fn parse<'s>(&mut self, text: &'s str) -> Result<Group<'s>> {
        self.bytes += text.len();
        if self.bytes > 16384 || text.contains('\0') {
            return Err(Problem::invalid());
        }
        let mut parser = Grammar {
            text,
            count: self.count,
        };
        let expr = parser.group(0)?;
        if !parser.text.trim().is_empty() {
            return Err(Problem::invalid());
        }
        self.count = parser.count;
        Ok(expr)
    }
}

pub(super) const RANGE: [&str; 4] = ["<=", ">=", "<", ">"];
impl<'s> Grammar<'s> {
    fn take(&mut self, token: &str) -> bool {
        self.text = self.text.trim_start();
        if let Some(after) = self.text.strip_prefix(token) {
            self.text = after;
            true
        } else {
            false
        }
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
        // Keep separator whitespace outside the numeric span replaced by
        // import_ids so reopening an imported rule preserves its spacing.
        self.text = &self.text[value.len()..];
        Ok(value.to_string())
    }
    fn next_reminder_bound(&mut self) -> Option<&'static str> {
        let clause = self
            .text
            .trim_start()
            .strip_prefix("&&")?
            .trim_start()
            .strip_prefix("reminders")?
            .trim_start();
        let op = RANGE.into_iter().find(|op| clause.starts_with(op))?;
        self.text = &clause[op.len()..];
        Some(op)
    }

    fn group(&mut self, depth: usize) -> Result<Group<'s>> {
        if depth > 16 {
            return Err(Problem::invalid());
        }
        let mut group = Vec::new();
        let mut join = Join::First;
        loop {
            let term = if self.take("(") {
                let child = self.group(depth + 1)?;
                if !self.take(")") {
                    return Err(Problem::invalid());
                }
                Term::Nested(child)
            } else {
                Term::Test(self.condition()?)
            };
            group.push((join, term));
            join = if self.take("&&") {
                Join::And
            } else if self.take("||") {
                Join::Or
            } else {
                break;
            };
        }
        Ok(group)
    }
    fn count(&mut self) -> Result<()> {
        self.count += 1;
        if self.count > 128 {
            return Err(Problem::invalid());
        }
        Ok(())
    }
    fn condition(&mut self) -> Result<Condition<'s>> {
        self.count()?;
        let n = self
            .text
            .bytes()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == b'_')
            .count();
        let name = &self.text[..n];
        self.text = &self.text[n..];
        let token = [
            "not in ", "in ", "!=", "<=", ">=", "=", "<", ">", "like ", "?!=", "?=", "~",
        ]
        .into_iter()
        .find(|t| self.take(t))
        .ok_or_else(Problem::invalid)?;
        let op = match token {
            "?!=" => "not in ",
            "?=" => "in ",
            "~" => "like ",
            _ => token,
        };
        self.text = self.text.trim_start();
        let start = self.text.len();
        let value = self.value()?;

        let from_end = (start, self.text.len());
        let mut bounds = Vec::new();
        // Adjacent, AND-joined reminder bounds must match the same row.
        if name == "reminders" && RANGE.contains(&op) {
            while let Some(bound) = self.next_reminder_bound() {
                self.count()?;
                bounds.push((bound, self.value()?));
            }
        }
        Ok(Condition {
            name,
            op,
            from_end,
            value,
            bounds,
        })
    }
}
