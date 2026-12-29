//! Keep calendar arithmetic in the user's civil time and within the same
//! transaction timestamp for count, page and virtual-board queries.
use super::{Problem, Result, Sql};

enum Step {
    Floor(&'static str),
    Shift(i32, &'static str),
}
fn parse(mut text: &str) -> Result<Vec<Step>> {
    let mut steps = Vec::new();
    while !text.is_empty() {
        if steps.len() >= 16 {
            return Err(Problem::invalid());
        }
        let op = text.as_bytes()[0];
        if !matches!(op, b'/' | b'+' | b'-') {
            return Err(Problem::invalid());
        }
        text = &text[1..];
        let count = text.bytes().take_while(u8::is_ascii_digit).count();
        let n = if count == 0 {
            1
        } else {
            text[..count]
                .parse::<i32>()
                .map_err(|_| Problem::invalid())?
        };
        text = &text[count..];
        let (unit, max) = match text.as_bytes().first() {
            Some(b'y') => ("year", 400),
            Some(b'M') => ("month", 4800),
            Some(b'w') => ("week", 21000),
            Some(b'd') => ("day", 150000),
            Some(b'h' | b'H') => ("hour", 3500000),
            Some(b'm') => ("minute", 210000000),
            Some(b's') => ("second", 1000000000),
            _ => return Err(Problem::invalid()),
        };
        text = &text[1..];
        if n > max || op == b'/' && n != 1 {
            return Err(Problem::invalid());
        }
        steps.push(if op == b'/' {
            Step::Floor(unit)
        } else {
            Step::Shift(if op == b'-' { -n } else { n }, unit)
        });
    }
    Ok(steps)
}
pub(super) fn write(query: &mut Sql, text: &str, zone: &str) -> Result<()> {
    let steps = parse(text)?;
    query.push("(((");
    for step in steps.iter().rev() {
        match step {
            Step::Floor(unit) => {
                query.push("date_trunc('").push(*unit).push("',");
            }
            Step::Shift(..) => {
                query.push("(");
            }
        }
    }
    query
        .push("transaction_timestamp() AT TIME ZONE ")
        .push_bind(zone.to_owned());
    for step in steps {
        match step {
            Step::Floor(_) => {
                query.push(")");
            }
            Step::Shift(n, unit) => {
                query
                    .push(" + ")
                    .push_bind(n)
                    .push(" * INTERVAL '1 ")
                    .push(unit)
                    .push("')");
            }
        }
    }
    query
        .push(") AT TIME ZONE ")
        .push_bind(zone.to_owned())
        .push(") AT TIME ZONE 'UTC')");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_operations_can_form_a_relative_time() {
        for value in ["", "/d+1d", "/w-1w", "+7d", "/M+1M", "/y-1d", "-60m/h"] {
            let mut query = Sql::new("SELECT ");
            write(&mut query, value, "Asia/Shanghai").unwrap();
            assert!(query.sql().as_str().contains("transaction_timestamp()"));
            assert!(!query.sql().as_str().contains("Asia/Shanghai"));
        }
        for value in [
            "-",
            "/",
            "/2M",
            "/日",
            " d",
            "+1d;",
            "-99999999999y",
            "/d///",
        ] {
            assert!(parse(value).is_err());
        }
    }
}
