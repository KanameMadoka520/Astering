//! Civil schedule identity must remain byte-compatible with stored .81 keys.
//! The quota is part of the key, enabling or pausing is not.
use super::*;
use chrono::{
    DateTime, Datelike, Duration, Months, NaiveDate, Offset, SecondsFormat, TimeZone, Utc,
};
use chrono_tz::Tz;
use sha2::{Digest, Sha256};

pub(super) const MAX: i64 = 9_007_199_254_740_991;

#[derive(Default, Debug, Clone, Deserialize, serde::Serialize, sqlx::FromRow)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Settings {
    pub enabled: bool,
    pub paused: bool,
    pub timezone: String,
    pub period: String,
    pub reset_hour: i32,
    pub reset_minute: i32,
    pub week_start: i32,
    pub month_day: i32,
    pub target: i64,
    pub unit: String,
    pub revision: i64,
}

pub(super) struct Window {
    pub start: DateTime<Tz>,
    pub end: DateTime<Tz>,
}
impl Window {
    pub fn date(&self) -> NaiveDate {
        self.start.date_naive()
    }
    pub fn start_text(&self) -> String {
        self.start.to_rfc3339_opts(SecondsFormat::Secs, true)
    }
    pub fn end_text(&self) -> String {
        self.end.to_rfc3339_opts(SecondsFormat::Secs, true)
    }
    pub fn valid_offset(&self, seconds: i64) -> bool {
        (-(self.end - self.start).num_seconds()..=0).contains(&seconds)
    }
}

fn quote(s: &str) -> String {
    use std::fmt::Write;
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            '\x07' => out.push_str("\\a"),
            '\x08' => out.push_str("\\b"),
            '\x0b' => out.push_str("\\v"),
            '\x0c' => out.push_str("\\f"),
            c if c.is_ascii_control() => {
                let _ = write!(out, "\\x{:02x}", c as u32);
            }
            // .81 uses Go %q. Rust's debug escape also escapes combining
            // marks when displayed alone, but Go keeps those marks and
            // grapheme extenders that are letters (e.g. halfwidth kana).
            c if !c.is_ascii()
                && c.escape_debug().len() > 1
                && !unicode_normalization::char::is_combining_mark(c)
                && !c.is_alphabetic() =>
            {
                if (c as u32) <= 0xffff {
                    let _ = write!(out, "\\u{:04x}", c as u32);
                } else {
                    let _ = write!(out, "\\U{:08x}", c as u32);
                }
            }
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

impl Settings {
    pub(super) fn fill_defaults(&mut self) {
        if self.period.is_empty() {
            self.period = "daily".into()
        }
        if self.month_day == 0 {
            self.month_day = 1
        }
        if self.target == 0 {
            self.target = 1
        }
    }

    pub fn normalize(&mut self) -> Result<Tz> {
        self.fill_defaults();
        if !matches!(self.period.as_str(), "daily" | "weekly" | "monthly")
            || !(0..24).contains(&self.reset_hour)
            || !(0..60).contains(&self.reset_minute)
            || !(0..7).contains(&self.week_start)
            || !(1..=31).contains(&self.month_day)
            || !(1..=MAX).contains(&self.target)
            || self.unit.chars().count() > 40
            || self.unit.contains('\0')
            || self.timezone.len() > 100
            || self.revision < 0
        {
            return Err(Problem::invalid());
        }
        self.timezone.parse().map_err(|_| Problem::invalid())
    }
    pub fn legacy(&self) -> bool {
        self.period == "daily"
            && self.reset_hour == 0
            && self.reset_minute == 0
            && self.target == 1
            && self.unit.is_empty()
    }
    pub fn key(&self) -> String {
        let week = if self.period == "weekly" {
            self.week_start
        } else {
            0
        };
        let month = if self.period == "monthly" {
            self.month_day
        } else {
            1
        };
        let identity = format!(
            "{}|{}|{}:{}|{}|{}|{}|{}",
            self.period,
            quote(&self.timezone),
            self.reset_hour,
            self.reset_minute,
            week,
            month,
            self.target,
            quote(&self.unit)
        );
        format!("{:x}", Sha256::digest(identity.as_bytes()))
    }
    pub fn anchor(&self, tz: Tz, date: NaiveDate) -> DateTime<Tz> {
        let wall = date
            .and_hms_opt(self.reset_hour as u32, self.reset_minute as u32, 0)
            .expect("validated local reset");
        // Match time.Date's two offset probes at a repeated time, including
        // zones east and west of UTC. Shift forward through the spring gap.
        let offset = |d| {
            Duration::seconds(i64::from(
                tz.offset_from_utc_datetime(&d).fix().local_minus_utc(),
            ))
        };
        let guess = wall - offset(wall);
        let mut at = tz.from_utc_datetime(&(wall - offset(guess)));
        if at.naive_local() < wall {
            at += wall - at.naive_local()
        }
        at
    }
    fn month(&self, tz: Tz, first: NaiveDate) -> DateTime<Tz> {
        let last = (first + Months::new(1) - Duration::days(1)).day();
        self.anchor(tz, first.with_day(last.min(self.month_day as u32)).unwrap())
    }
    pub fn window(&self, tz: Tz, now: DateTime<Utc>) -> Window {
        let local = now.with_timezone(&tz).date_naive();
        if self.period == "monthly" {
            let mut first = local.with_day(1).unwrap();
            if self.month(tz, first) > now {
                first = first - Months::new(1)
            }
            return Window {
                start: self.month(tz, first),
                end: self.month(tz, first + Months::new(1)),
            };
        }
        let weekly = self.period == "weekly";
        let days = if weekly {
            (i64::from(local.weekday().num_days_from_sunday()) - i64::from(self.week_start))
                .rem_euclid(7)
        } else {
            0
        };
        let step = Duration::days(if weekly { 7 } else { 1 });
        let mut start = self.anchor(tz, local - Duration::days(days));
        if start > now {
            start = self.anchor(tz, local - Duration::days(days) - step)
        }
        Window {
            start,
            end: self.anchor(tz, start.date_naive() + step),
        }
    }
    pub fn validate_offsets(&self, tz: Tz, offsets: &[i64], now: DateTime<Utc>) -> Result<()> {
        if offsets.is_empty() {
            return Ok(());
        }
        let mut shortest = 86400
            * match self.period.as_str() {
                "weekly" => 7,
                "monthly" => 28,
                _ => 1,
            };
        let mut cursor = now;
        let end = now + Months::new(96);
        while cursor < end {
            let range = self.window(tz, cursor);
            let next = range.end.with_timezone(&Utc);
            if next <= cursor {
                return Err(Problem::invalid());
            }
            shortest = shortest.min((range.end - range.start).num_seconds());
            cursor = next;
        }
        if offsets
            .iter()
            .any(|offset| !(-shortest..=0).contains(offset))
        {
            return Err(Problem::Request(
                StatusCode::UNPROCESSABLE_ENTITY,
                20004,
                "A reminder falls outside the routine's shortest period. Use a time at or before the period end that fits every period, or remove the reminder before changing the schedule.",
            ));
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_unit_quoting_keeps_combining_marks_and_escapes_invisible_symbols() {
        assert_eq!(quote("a\u{300}⭐\u{fe0f}"), "\"a\u{300}⭐\u{fe0f}\"");
        assert_eq!(
            quote("\u{e000}\u{61c}\u{e0061}"),
            r#""\ue000\u061c\U000e0061""#
        );
        assert_eq!(quote("a'b\u{a0}\u{1b}"), r#""a'b\u00a0\x1b""#);
    }

    #[test]
    fn legacy_defaults_do_not_repair_or_evaluate_invalid_shared_zones() {
        for zone in ["Local", "Europe/Uzhhorod", "Europe/Zaporizhzhia", ""] {
            let mut cfg = Settings {
                timezone: zone.into(),
                revision: 3,
                ..Default::default()
            };
            cfg.fill_defaults();
            assert_eq!(cfg.period, "daily");
            assert_eq!((cfg.target, cfg.month_day), (1, 1));
            assert!(cfg.normalize().is_err());
            assert_eq!(cfg.timezone, zone);
            assert_eq!(cfg.revision, 3);
        }
    }

    #[test]
    fn legacy_identity_and_local_midnight() {
        let mut cfg = Settings {
            timezone: "Asia/Shanghai".into(),
            ..Default::default()
        };
        let tz = cfg.normalize().unwrap();
        assert_eq!(
            cfg.key(),
            "52ee5521e462aaaeb3744563e7847f1b1e70a3e98f835ac743941e5a71d71fb7"
        );
        let w = cfg.window(tz, "2026-12-26T19:50:08Z".parse().unwrap());
        assert_eq!(w.start_text(), "2026-12-27T00:00:00+08:00");
        assert_eq!(w.end_text(), "2026-12-28T00:00:00+08:00");
    }
    #[test]
    fn anchors_and_short_month() {
        let mut cfg = Settings {
            timezone: "America/New_York".into(),
            reset_hour: 2,
            reset_minute: 30,
            ..Default::default()
        };
        let tz = cfg.normalize().unwrap();
        let now = "2026-03-08T07:40:00Z".parse().unwrap();
        let w = cfg.window(tz, now);
        assert_eq!(w.start_text(), "2026-03-08T03:30:00-04:00");
        assert_eq!((w.end - w.start).num_hours(), 23);
        assert!(cfg.validate_offsets(tz, &[-86400], now).is_err());
        cfg.period = "monthly".into();
        cfg.month_day = 31;
        let w = cfg.window(tz, "2028-03-02T00:00:00Z".parse().unwrap());
        assert_eq!(w.date().to_string(), "2028-02-29");
        assert_eq!(w.end.day(), 31);
        cfg.period = "weekly".into();
        cfg.week_start = 1;
        assert_eq!(cfg.window(tz, now).date().to_string(), "2026-03-02");
    }
}
