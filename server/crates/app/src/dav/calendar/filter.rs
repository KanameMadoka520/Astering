//! Evaluate the client's VTODO predicates on authorized data only. Calendar
//! text must match the exported Markdown, not the underlying editor HTML.
use super::*;
use chrono::Months;
use roxmltree::Node;

#[derive(Clone, Default)]
pub(in crate::dav) struct Filter {
    uid: Vec<Predicate>,
    props: Vec<(String, Predicate)>,
    window: Option<Window>,
}

#[derive(Clone)]
enum Predicate {
    Present(bool),
    Contains {
        needle: String,
        negate: bool,
        mode: Case,
    },
}

#[derive(Clone, Copy)]
enum Case {
    Exact,
    Ascii,
    Unicode,
}
impl Case {
    fn fold(self, s: &str) -> String {
        match self {
            Self::Exact => s.into(),
            Self::Ascii => s.to_ascii_lowercase(),
            Self::Unicode => s.to_lowercase(),
        }
    }
}

impl Predicate {
    fn read(element: Node<'_, '_>, ns: &str) -> Result<Self> {
        let mut children = element.children().filter(|n| n.is_element());
        let Some(test) = children.next() else {
            return Ok(Self::Present(true));
        };
        if children.next().is_some() || test.children().any(|e| e.is_element()) {
            return Err(Problem::unsupported());
        }
        if test.has_tag_name((ns, "is-not-defined")) {
            return Ok(Self::Present(false));
        }
        if !test.has_tag_name((ns, "text-match")) {
            return Err(Problem::unsupported());
        }
        let mode = match test.attribute("collation") {
            None | Some("i;ascii-casemap") => Case::Ascii,
            Some("i;octet") => Case::Exact,
            Some("i;unicode-casemap") => Case::Unicode,
            _ => return Err(Problem::unsupported()),
        };
        let negate = match test.attribute("negate-condition") {
            None | Some("no") => false,
            Some("yes") => true,
            _ => return Err(invalid()),
        };
        let text = test.text().unwrap_or_default();
        if text.len() > 1024 {
            return Err(limit());
        }
        Ok(Self::Contains {
            needle: mode.fold(text),
            negate,
            mode,
        })
    }

    fn accepts(&self, value: Option<&str>) -> bool {
        match self {
            Self::Present(exists) => *exists == value.is_some(),
            Self::Contains {
                needle,
                negate,
                mode,
            } => value.is_some_and(|s| mode.fold(s).contains(needle) != *negate),
        }
    }
}

impl Filter {
    pub(in crate::dav) fn read(filter: Node<'_, '_>, ns: &str) -> Result<Self> {
        let mut result = Self::default();
        for element in filter.descendants().filter(|n| n.is_element()) {
            if element.has_tag_name((ns, "prop-filter")) {
                if result.uid.len() + result.props.len() >= 8 {
                    return Err(limit());
                }
                let name = element
                    .attribute("name")
                    .ok_or_else(invalid)?
                    .to_ascii_uppercase();
                if name.is_empty() || name.len() > 128 {
                    return Err(invalid());
                }
                let test = Predicate::read(element, ns)?;
                if name == "UID" {
                    result.uid.push(test);
                } else {
                    result.props.push((name, test));
                }
            } else if element.has_tag_name((ns, "time-range")) {
                if result.window.is_some()
                    || element.parent_element().and_then(|n| n.attribute("name")) != Some("VTODO")
                {
                    return Err(Problem::unsupported());
                }
                result.window = Some(Window::read(element)?);
            }
        }
        Ok(result)
    }

    pub(in crate::dav) fn matches_uid(&self, uid: &str) -> bool {
        self.uid.iter().all(|test| test.accepts(Some(uid)))
    }

    pub(in crate::dav) fn needs_doc(&self) -> bool {
        self.window.is_some() || !self.props.is_empty()
    }

    pub(super) fn matches_text(&self, body: &str) -> bool {
        self.props.iter().all(|(name, test)| {
            let raw = body
                .lines()
                .take_while(|line| *line != "BEGIN:VALARM")
                .find_map(|line| {
                    let (key, value) = line.split_once(':')?;
                    (key.split(';').next() == Some(name.as_str())).then_some(value)
                });
            test.accepts(raw.map(parse::unescape).as_deref())
        })
    }

    pub(super) fn matches_dates(&self, task: &Todo) -> Result<bool> {
        let Some(window) = self.window else {
            return Ok(true);
        };
        let (start, end, anchor) = if task.all_day {
            let civil = |value: &str| {
                value
                    .parse::<NaiveDate>()
                    .ok()
                    .and_then(|d| d.and_hms_opt(0, 0, 0))
                    .ok_or_else(invalid)
            };
            let start = civil(&task.all_day_start)?;
            (start, civil(&task.all_day_end)?, start)
        } else {
            let due = instant(task.due_date);
            let Some(start) = instant(task.start_date).or(due).or(instant(task.end_date)) else {
                // A task without a schedule exists from creation through completion.
                return Ok(seconds(task.created) < window.end
                    && (task.done != Some(true)
                        || instant(task.done_at).is_none_or(|t| seconds(t) >= window.start)));
            };
            let end = due.or(instant(task.end_date)).unwrap_or(start);
            (start, end, due.unwrap_or(start))
        };
        Ok(window.overlaps(
            start,
            end,
            anchor,
            task.repeat_mode == 1,
            task.repeat_after.unwrap_or(0),
        ))
    }
}

fn seconds(time: Time) -> i64 {
    time.and_utc().timestamp()
}

#[derive(Clone, Copy)]
struct Window {
    start: i64,
    end: i64,
}

impl Window {
    fn read(element: Node<'_, '_>) -> Result<Self> {
        let parse = |s: &str| {
            if s.len() != 16 {
                return Err(invalid());
            }
            Time::parse_from_str(s, "%Y%m%dT%H%M%SZ")
                .map(seconds)
                .map_err(|_| invalid())
        };
        let start = element.attribute("start").map(parse).transpose()?;
        let end = element.attribute("end").map(parse).transpose()?;
        if start.is_none() && end.is_none() || start.zip(end).is_some_and(|(a, b)| b <= a) {
            return Err(invalid());
        }
        Ok(Self {
            start: start.unwrap_or_else(|| seconds(Time::MIN)),
            end: end.unwrap_or_else(|| seconds(Time::MAX)),
        })
    }

    fn overlaps(self, start: Time, end: Time, anchor: Time, monthly: bool, period: i64) -> bool {
        let first = seconds(start);
        let last = seconds(end).max(first + 1);
        if first >= self.end {
            return false;
        }
        if last > self.start {
            return true;
        }
        // Jump directly to a possible overlap. A secondly series can span
        // billions of instances, none of which should be materialized.
        if !monthly {
            return period > 0 && (self.start - last) / period < (self.end - first - 1) / period;
        }
        let threshold = seconds(anchor) + self.start - last;
        let Some(lower) = DateTime::<Utc>::from_timestamp(threshold, 0) else {
            return false;
        };
        let offset =
            (lower.year() - anchor.year()) * 12 + lower.month() as i32 - anchor.month() as i32;
        // A missing month day skips the occurrence instead of clamping it.
        (offset..=offset + 2).any(|n| {
            anchor
                .checked_add_months(Months::new(n as u32))
                .is_some_and(|next| {
                    next.day() == anchor.day()
                        && seconds(next) > threshold
                        && seconds(next) - seconds(anchor) < self.end - first
                })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn at(s: &str) -> Time {
        s.parse::<NaiveDate>()
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap()
    }
    fn span(start: &str, end: &str) -> Window {
        Window {
            start: seconds(at(start)),
            end: seconds(at(end)),
        }
    }

    #[test]
    fn exclusive_end_and_distant_instances() {
        let first = at("2028-01-31");
        let last = at("2028-02-02");
        let monthly = |w: Window| w.overlaps(first, last, first, true, 0);
        assert!(monthly(span("2028-02-01", "2028-02-02")));
        assert!(!monthly(span("2028-02-02", "2028-03-31")));
        assert!(monthly(span("2028-04-01", "2028-04-02")));
        let weekly = |w: Window| w.overlaps(first, last, first, false, 604800);
        assert!(!weekly(span("2028-02-02", "2028-02-07")));
        assert!(weekly(span("2028-02-07", "2028-02-08")));
        assert!(span("9998-12-01", "9998-12-02").overlaps(first, first, first, false, 1));
    }

    #[test]
    fn folded_text_negation_and_alarm_scope() {
        let xml = r#"<filter xmlns="cal"><comp-filter name="VTODO">
          <prop-filter name="UID"><text-match collation="i;octet">ABC</text-match></prop-filter>
          <prop-filter name="SUMMARY"><text-match>A, b</text-match></prop-filter>
          <prop-filter name="DESCRIPTION"><is-not-defined/></prop-filter>
          <prop-filter name="STATUS"><text-match negate-condition="yes">completed</text-match></prop-filter>
          </comp-filter></filter>"#;
        let document = roxmltree::Document::parse(xml).unwrap();
        let filter = Filter::read(document.root_element(), "cal").unwrap();
        assert!(filter.matches_uid("ABC"));
        assert!(!filter.matches_uid("abc"));
        let body =
            "SUMMARY:a\\, B\nSTATUS:NEEDS-ACTION\nBEGIN:VALARM\nDESCRIPTION:private\nEND:VALARM\n";
        assert!(filter.matches_text(body));
        assert!(!filter.matches_text(&body.replace("NEEDS-ACTION", "COMPLETED")));
        assert!(!filter.matches_text(&format!("DESCRIPTION:item\n{body}")));
    }
}
