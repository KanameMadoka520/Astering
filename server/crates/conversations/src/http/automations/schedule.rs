//! Civil scheduling in the owner's IANA zone. Intervals use elapsed UTC,
//! wall clocks skip missing dates and select one occurrence of a folded hour.
use chrono::{DateTime, Datelike, Days, Duration, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Once,
    Daily,
    Weekdays,
    Weekly,
    Monthly,
    Yearly,
    Interval,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Schedule {
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    time: String,
    #[serde(
        default,
        deserialize_with = "astering_agent_runtime::list",
        skip_serializing_if = "Vec::is_empty"
    )]
    weekdays: Vec<u8>,
    #[serde(default, skip_serializing_if = "zero")]
    day: u32,
    #[serde(default, skip_serializing_if = "zero")]
    month: u32,
    #[serde(default, skip_serializing_if = "zero")]
    interval_minutes: u32,
}

fn zero(n: &u32) -> bool {
    *n == 0
}

impl Schedule {
    pub(super) fn valid_shape(&self, explicit_time: bool) -> bool {
        (!explicit_time
            || matches!(
                self.time.as_bytes(),
                [b'0'..=b'2', b'0'..=b'9', b':', b'0'..=b'5', b'0'..=b'9']
            ))
            && self.day <= 31
            && self.month <= 12
            && self.interval_minutes <= 525600
            && self.weekdays.len() <= 7
            && self
                .weekdays
                .iter()
                .enumerate()
                .all(|(i, n)| !self.weekdays[..i].contains(n))
    }

    /// Outer None is an invalid rule; inner None is a valid, elapsed one-shot.
    pub fn next(&self, zone: &str, after: DateTime<Utc>) -> Option<Option<DateTime<Utc>>> {
        use Kind::*;
        let zone = zone.parse::<Tz>().ok()?;
        let ordinary = self.day == 0 && self.month == 0 && self.weekdays.is_empty();
        if self.kind == Once {
            // Go's RFC3339 parser rejects chrono's lowercase and space aliases.
            if self.at.as_bytes().get(10) != Some(&b'T') || self.at.ends_with('z') {
                return None;
            }
            let at = self
                .at
                .parse::<DateTime<chrono::FixedOffset>>()
                .ok()?
                .to_utc();
            if !ordinary
                || self.interval_minutes != 0
                || !self.time.is_empty()
                || at.year() < 1
                || at.year() > 9999
                || at.timestamp() == -62135596800
            {
                return None;
            }
            return Some((at > after).then_some(at));
        }
        if !self.at.is_empty() {
            return None;
        }
        if self.kind == Interval {
            if !(1..=525600).contains(&self.interval_minutes) || !ordinary || !self.time.is_empty()
            {
                return None;
            }
            return Some(Some(after.checked_add_signed(Duration::minutes(
                self.interval_minutes.into(),
            ))?));
        }
        let wall = NaiveTime::parse_from_str(&self.time, "%H:%M").ok()?;
        if self.interval_minutes != 0 || wall.format("%H:%M").to_string() != self.time {
            return None;
        }
        let mut mask = 0u8;
        for &day in &self.weekdays {
            if day > 6 || mask & (1 << day) != 0 {
                return None;
            }
            mask |= 1 << day;
        }
        let valid = match self.kind {
            Daily | Weekdays => ordinary,
            Weekly => self.month == 0 && self.day == 0 && mask != 0,
            Monthly => (1..=31).contains(&self.day) && self.month == 0 && mask == 0,
            Yearly => mask == 0 && NaiveDate::from_ymd_opt(2024, self.month, self.day).is_some(),
            _ => false,
        };
        if !valid {
            return None;
        }
        let base = after.with_timezone(&zone).date_naive();
        // Eight years include a skipped leap day at a century boundary.
        for offset in 0..(366 * 8) {
            let date = base.checked_add_days(Days::new(offset))?;
            let dow = date.weekday().num_days_from_sunday();
            let matches = match self.kind {
                Weekdays => (1..=5).contains(&dow),
                Weekly => mask & (1 << dow) != 0,
                Monthly => date.day() == self.day,
                Yearly => date.month() == self.month && date.day() == self.day,
                _ => true,
            };
            if matches
                && let Some(local) = zone.from_local_datetime(&date.and_time(wall)).earliest()
                && local.to_utc() > after
            {
                return Some(Some(local.to_utc()));
            }
        }
        None
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    fn next(rule: Value, z: &str, utc: &str) -> String {
        let rule: Schedule = serde_json::from_value(rule).unwrap();
        rule.next(z, utc.parse().unwrap())
            .unwrap()
            .map_or_else(String::new, |d| d.format("%FT%TZ").to_string())
    }
    #[test]
    fn exact_slot_calendar_and_monotonic_intervals() {
        assert_eq!(
            next(
                json!({"kind":"weekdays","time":"09:10"}),
                "Asia/Shanghai",
                "2026-12-25T01:10:00Z"
            ),
            "2026-12-28T01:10:00Z"
        );
        assert_eq!(
            next(
                json!({"kind":"weekly","time":"00:00","weekdays":[0,3]}),
                "Asia/Shanghai",
                "2026-12-25T01:10:00Z"
            ),
            "2026-12-26T16:00:00Z"
        );
        assert_eq!(
            next(
                json!({"kind":"monthly","day":31,"time":"10:00"}),
                "UTC",
                "2027-01-31T10:00:00Z"
            ),
            "2027-03-31T10:00:00Z"
        );
        assert_eq!(
            next(
                json!({"kind":"yearly","day":29,"month":2,"time":"10:00"}),
                "UTC",
                "2096-02-29T10:00:00Z"
            ),
            "2104-02-29T10:00:00Z"
        );
        assert_eq!(
            next(
                json!({"kind":"interval","interval_minutes":90}),
                "Pacific/Apia",
                "2011-12-30T09:00:00Z"
            ),
            "2011-12-30T10:30:00Z"
        );
    }
    #[test]
    fn dst_gap_fold_and_explicit_second_occurrence() {
        let z = "America/New_York";
        assert_eq!(
            next(
                json!({"kind":"daily","time":"02:05"}),
                z,
                "2026-03-08T05:10:00Z"
            ),
            "2026-03-09T06:05:00Z"
        );
        let at = "2026-11-01T05:30:00Z";
        assert_eq!(
            next(json!({"kind":"daily","time":"01:30"}), z, at),
            "2026-11-02T06:30:00Z"
        );
        let once = json!({"kind":"once","at":"2026-11-01T01:30:00-05:00"});
        assert_eq!(next(once.clone(), z, at), "2026-11-01T06:30:00Z");
        assert_eq!(next(once, z, "2026-11-01T06:30:00Z"), "");
    }
    #[test]
    fn deny_mixed_recurrence() {
        for value in [
            json!({"kind":"weekly","time":"07:00","weekdays":[0,0]}),
            json!({"kind":"weekly","time":"07:00","weekdays":[7]}),
            json!({"kind":"interval","interval_minutes":60,"day":3}),
            json!({"kind":"daily","time":"7:00"}),
            json!({"kind":"yearly","month":2,"day":30,"time":"12:30"}),
            json!({"kind":"once","at":"2020-02-12T03:00:00"}),
        ] {
            let s: Schedule = serde_json::from_value(value).unwrap();
            assert!(s.next("UTC", Utc::now()).is_none());
        }
    }
}
