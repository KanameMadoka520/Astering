//! .81 task searches include rich descriptions, and the first #number also
//! matches the project's task index. Always group this OR inside the ACL.
use super::Sql;

fn index(term: &str) -> Option<i64> {
    let digits = term
        .split('#')
        .skip(1)
        .find(|s| s.starts_with(|c: char| c.is_ascii_digit()))?;
    let len = digits.bytes().take_while(u8::is_ascii_digit).count();
    let value = digits[..len].parse::<i64>().unwrap_or(i64::MAX);
    (value > 0).then_some(value)
}

pub(crate) fn search(query: &mut Sql, text: &str) {
    let term = text.trim();
    if term.is_empty() {
        return;
    }
    // Preserve PostgreSQL ILIKE wildcard semantics, with no interpolation
    // of search text or index into the SQL statement.
    let pattern = format!("%{term}%");
    query
        .push(" AND (t.title ILIKE ")
        .push_bind(pattern.clone())
        .push(" OR t.description ILIKE ")
        .push_bind(pattern);
    if let Some(number) = index(term) {
        query.push(" OR t.index=").push_bind(number);
    }
    query.push(")");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_ascii_index_and_overflow_match_legacy_search() {
        assert_eq!(index("任务 #not-a-number then #0017和#23"), Some(17));
        assert_eq!(index("#２０"), None);
        assert_eq!(index("0 #0 #42"), None);
        assert_eq!(index("#00000000000000000000000000000003"), Some(3));
        assert_eq!(index("#99999999999999999999999999"), Some(i64::MAX));
    }

    #[test]
    fn alternatives_are_grouped_and_bound() {
        let mut query = Sql::new("scope");
        search(&mut query, "  ");
        assert_eq!(query.sql(), "scope");
        search(&mut query, "#123");
        assert_eq!(
            query.sql(),
            "scope AND (t.title ILIKE $1 OR t.description ILIKE $2 OR t.index=$3)"
        );
    }
}
