// .81 recurrence rules. Fixed intervals use UTC, monthly times use the site
// clock and all-day labels use calendar arithmetic on the actor's civil day.
use super::{Schedule, civil, instant};
use crate::{Problem, Result};
use chrono::{DateTime, Datelike, Duration, Months, NaiveDate, Utc};
use chrono_tz::Tz;

type Time = DateTime<Utc>;
fn shift(date: Time, by: Duration) -> Result<Time> {
    date.checked_add_signed(by)
        .filter(|v| (1..=9999).contains(&v.year()))
        .ok_or_else(Problem::invalid)
}
fn interval(date: Time, now: Time, seconds: i64) -> Result<Time> {
    let delta = now - date;
    let steps = delta.num_seconds().max(0) / seconds + 1;
    let span = Duration::seconds(steps * seconds);
    if delta.num_nanoseconds().is_none() || span.num_nanoseconds().is_none() {
        return shift(now, Duration::seconds(seconds));
    }
    shift(date, span)
}
fn month(date: Time, site: Tz) -> Result<Time> {
    let wall = date
        .with_timezone(&site)
        .naive_local()
        .checked_add_months(Months::new(1))
        .filter(|d| (1..=9999).contains(&d.year()))
        .ok_or_else(Problem::invalid)?;
    let next = crate::tasks::civil::wall_time(site, wall).to_utc();
    (1..=9999)
        .contains(&next.year())
        .then_some(next)
        .ok_or_else(Problem::invalid)
}

impl Schedule {
    pub(in crate::mutations) fn advance(
        &mut self,
        now: Time,
        today: NaiveDate,
        site: Tz,
        seconds: i64,
        mode: i64,
    ) -> Result<()> {
        self.validate(seconds, mode)?;
        if mode != 1 && seconds <= 0 {
            return Err(Problem::invalid());
        }
        let days = seconds / 86400;
        if self.all_day {
            let from = civil(&self.all_day_start)?;
            let length = civil(&self.all_day_end)? - from;
            let next = match mode {
                1 => from.checked_add_months(Months::new(1)),
                2 => today.checked_add_signed(Duration::days(days)),
                _ => {
                    let steps = (today - from).num_days().max(0) / days + 1;
                    from.checked_add_signed(Duration::days(steps * days))
                }
            }
            .ok_or_else(Problem::invalid)?;
            self.all_day_start = next.to_string();
            self.all_day_end = next
                .checked_add_signed(length)
                .ok_or_else(Problem::invalid)?
                .to_string();
        }
        let present = |v: &Time| instant(Some(*v)).is_some();
        let start = self.start_date.filter(present);
        let end = self.end_date.filter(present);
        let due = self.due_date.filter(present);
        let target = shift(now, Duration::seconds(seconds))?;
        let anchor = due.or(start).or(end);
        let advance = |t: Time| match mode {
            1 => month(t, site),
            2 => shift(t, target - anchor.ok_or_else(Problem::invalid)?),
            _ => interval(t, now, seconds),
        };
        self.due_date = due.map(advance).transpose()?;
        self.start_date = start.map(advance).transpose()?;
        self.end_date = match (mode, start, end, self.start_date) {
            (1, Some(a), Some(b), Some(next)) => Some(shift(next, b - a)?),
            _ => end.map(advance).transpose()?,
        };
        let earliest = self
            .reminders
            .iter()
            .flatten()
            .filter_map(|r| r.reminder.filter(present))
            .min();
        for r in self.reminders.iter_mut().flatten() {
            if !r.relative_to.is_empty() {
                continue;
            } // save recomputes from the new dates
            if let Some(at) = r.reminder.filter(present) {
                r.reminder = Some(match mode {
                    1 => month(at, site)?,
                    2 => shift(at, target - earliest.ok_or_else(Problem::invalid)?)?,
                    _ => interval(at, now, seconds)?,
                });
            }
        }
        self.validate(seconds, mode)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn at(s: &str) -> Time {
        s.parse().unwrap()
    }
    #[test]
    fn constant_time_catchup_and_future() {
        let now = at("2026-03-08T01:30:00Z");
        assert_eq!(interval(now, now, 10).unwrap(), now + Duration::seconds(10));
        assert_eq!(
            interval(now + Duration::seconds(1), now, 10).unwrap(),
            now + Duration::seconds(11)
        );
        assert_eq!(
            interval(at("0002-01-01T00:00:00Z"), now, 1).unwrap(),
            now + Duration::seconds(1)
        );
        assert_eq!(
            interval(now - Duration::seconds(80), now, 9).unwrap(),
            now + Duration::seconds(1)
        );
    }
    #[test]
    fn month_clamps_and_preserves_duration() {
        let start = at("2024-01-31T23:00:00Z");
        let mut s = Schedule {
            start_date: Some(start),
            end_date: Some(start + Duration::hours(3)),
            ..Default::default()
        };
        s.advance(start, start.date_naive(), Tz::UTC, 0, 1).unwrap();
        assert_eq!(s.start_date, Some(at("2024-02-29T23:00:00Z")));
        assert_eq!(s.end_date, Some(at("2024-03-01T02:00:00Z")));
    }
    #[test]
    fn month_uses_site_calendar_including_gaps_and_folds() {
        use chrono_tz::{America::New_York, Asia::Shanghai, Europe::Berlin};
        for (zone, before, expected) in [
            (Shanghai, "2027-01-30T16:30:00Z", "2027-02-27T16:30:00Z"),
            (New_York, "2027-02-28T14:00:00Z", "2027-03-28T13:00:00Z"),
            (New_York, "2027-02-14T07:30:00Z", "2027-03-14T06:30:00Z"),
            (New_York, "2027-10-07T05:30:00Z", "2027-11-07T05:30:00Z"),
            (Berlin, "2027-02-28T01:30:00Z", "2027-03-28T01:30:00Z"),
            (Berlin, "2026-09-25T00:30:00Z", "2026-10-25T01:30:00Z"),
        ] {
            assert_eq!(month(at(before), zone).unwrap(), at(expected), "{zone}");
        }
        assert!(month(at("9999-12-01T00:00:00Z"), Tz::UTC).is_err());
        assert!(month(at("9999-11-30T16:00:00Z"), Shanghai).is_err());
    }
    #[test]
    fn month_preserves_elapsed_span_but_resolves_each_due_and_reminder() {
        let start = at("2027-02-14T06:30:00Z");
        let mut schedule = Schedule {
            start_date: Some(start),
            end_date: Some(start + Duration::hours(2)),
            due_date: Some(at("2027-02-14T10:00:00Z")),
            reminders: Some(vec![super::super::Reminder {
                reminder: Some(at("2027-02-14T09:30:00Z")),
                ..Default::default()
            }]),
            ..Default::default()
        };
        schedule
            .advance(
                start,
                start.date_naive(),
                chrono_tz::America::New_York,
                0,
                1,
            )
            .unwrap();
        assert_eq!(schedule.start_date, Some(at("2027-03-14T06:30:00Z")));
        assert_eq!(schedule.end_date, Some(at("2027-03-14T08:30:00Z")));
        assert_eq!(schedule.due_date, Some(at("2027-03-14T09:00:00Z")));
        assert_eq!(
            schedule.reminders.unwrap()[0].reminder,
            Some(at("2027-03-14T08:30:00Z"))
        );
    }
    #[test]
    fn actor_civil_day_and_invalid_intervals() {
        let now = at("2026-03-08T01:30:00Z");
        let mut s = Schedule {
            all_day: true,
            all_day_start: "2026-03-06".into(),
            all_day_end: "2026-03-08".into(),
            ..Default::default()
        };
        let today = civil("2026-03-07").unwrap();
        for (n, m) in [(0, 0), (1, 0), (-86400, 0), (86400, 3), (315360001, 1)] {
            assert!(s.advance(now, today, Tz::UTC, n, m).is_err());
        }
        s.advance(now, today, Tz::UTC, 86400, 0).unwrap();
        assert_eq!(
            (&s.all_day_start[..], &s.all_day_end[..]),
            ("2026-03-08", "2026-03-10")
        );
    }
}
