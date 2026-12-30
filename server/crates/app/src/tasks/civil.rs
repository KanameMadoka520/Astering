use chrono::{DateTime, Duration, NaiveDateTime, Offset, TimeZone};
use chrono_tz::Tz;

/// Resolve a civil time with the same two offset probes as .81's time.Date.
/// Choosing the earliest occurrence for every fold (or always rounding a gap
/// forward) changes saved schedules on one side of the prime meridian.
/// Callers pass validated civil years in the application's 1..=9999 range.
pub(crate) fn wall_time(zone: Tz, wall: NaiveDateTime) -> DateTime<Tz> {
    let offset = |instant| {
        Duration::seconds(i64::from(
            zone.offset_from_utc_datetime(&instant)
                .fix()
                .local_minus_utc(),
        ))
    };
    let guess = wall - offset(wall);
    zone.from_utc_datetime(&(wall - offset(guess)))
}
