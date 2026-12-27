use super::output::Channel;
use axum::{
    extract::MatchedPath,
    http::{Method, StatusCode},
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use std::{io::Write, time::Duration};
use tracing::{
    Level, Metadata,
    field::{Field, Visit},
};

pub(super) struct Line {
    at: DateTime<Utc>,
    severity: &'static str,
    component: &'static str,
    event: &'static str,
    details: Details,
}
enum Details {
    Http {
        method: &'static str,
        route: Option<MatchedPath>,
        status: u16,
        micros: u64,
    },
    Internal {
        module: &'static str,
        line: u32,
        activity: Numbers,
    },
}

#[derive(Default, Serialize)]
pub(super) struct Numbers {
    #[serde(skip_serializing_if = "Option::is_none")]
    elapsed_us: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rows_affected: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rows_returned: Option<u64>,
}
impl Visit for Numbers {
    // Do not call Display or Debug. sqlx::query includes a full SQL statement;
    // driver messages and application errors can include credentials or data.
    fn record_debug(&mut self, _: &Field, _: &dyn std::fmt::Debug) {}
    fn record_u64(&mut self, field: &Field, value: u64) {
        match field.name() {
            "rows_affected" => self.rows_affected = Some(value),
            "rows_returned" => self.rows_returned = Some(value),
            _ => {}
        }
    }
    fn record_f64(&mut self, field: &Field, value: f64) {
        if field.name() == "elapsed_secs" && value.is_finite() && value >= 0.0 {
            self.elapsed_us = Some((value * 1_000_000.) as u64);
        }
    }
}

pub(super) fn method_name(m: &Method) -> &'static str {
    const KNOWN: &[&str] = &[
        "GET",
        "POST",
        "HEAD",
        "PUT",
        "PATCH",
        "DELETE",
        "OPTIONS",
        "REPORT",
        "PROPFIND",
        "PROPPATCH",
        "MKCALENDAR",
        "MKCOL",
        "MOVE",
        "COPY",
        "LOCK",
        "UNLOCK",
    ];
    KNOWN
        .iter()
        .copied()
        .find(|&v| v == m.as_str())
        .unwrap_or("OTHER")
}

#[derive(Serialize)]
struct Wire<'a> {
    time: DateTime<Utc>,
    level: &'static str,
    component: &'static str,
    msg: &'static str,
    #[serde(flatten)]
    details: Fields<'a>,
}
#[derive(Serialize)]
#[serde(untagged)]
enum Fields<'a> {
    Http {
        method: &'static str,
        route: &'a str,
        status: u16,
        elapsed_us: u64,
    },
    Internal {
        module: &'static str,
        line: u32,
        #[serde(flatten)]
        activity: &'a Numbers,
    },
}

impl Line {
    pub(super) fn http(
        method: &Method,
        route: Option<MatchedPath>,
        status: StatusCode,
        duration: Duration,
    ) -> Self {
        Self {
            at: Utc::now(),
            severity: Self::http_level(status).as_str(),
            component: Channel::Http.name(),
            event: "Request completed",
            details: Details::Http {
                method: method_name(method),
                route,
                status: status.as_u16(),
                micros: duration.as_micros() as u64,
            },
        }
    }
    pub(super) fn http_level(status: StatusCode) -> Level {
        if status.is_server_error() {
            Level::ERROR
        } else if status.is_client_error() {
            Level::WARN
        } else {
            Level::INFO
        }
    }
    pub(super) fn internal(ch: Channel, meta: &Metadata<'static>, activity: Numbers) -> Self {
        let event = if matches!(ch, Channel::Database) {
            "Database statement"
        } else if meta.name().starts_with("event ") {
            // The default name contains a build path. Keep module and line
            // separately so an operator can look up the event in a release.
            "Application event"
        } else {
            meta.name()
        };
        Self {
            at: Utc::now(),
            severity: meta.level().as_str(),
            component: ch.name(),
            event,
            details: Details::Internal {
                module: meta.module_path().unwrap_or("app"),
                line: meta.line().unwrap_or(0),
                activity,
            },
        }
    }
    pub(super) fn render(&self, line: &mut Vec<u8>, json: bool) -> std::io::Result<()> {
        if json {
            let details = match &self.details {
                Details::Http {
                    method,
                    route,
                    status,
                    micros,
                } => Fields::Http {
                    method,
                    route: route.as_ref().map_or("unmatched", MatchedPath::as_str),
                    status: *status,
                    elapsed_us: *micros,
                },
                Details::Internal {
                    module,
                    line,
                    activity,
                } => Fields::Internal {
                    module,
                    line: *line,
                    activity,
                },
            };
            serde_json::to_writer(
                &mut *line,
                &Wire {
                    time: self.at,
                    level: self.severity,
                    component: self.component,
                    msg: self.event,
                    details,
                },
            )?;
        } else {
            write!(
                line,
                "time={} level={} component={} msg={:?}",
                self.at.format("%Y-%m-%dT%H:%M:%S%.3fZ"),
                self.severity,
                self.component,
                self.event
            )?;
            match &self.details {
                Details::Http {
                    method,
                    route,
                    status,
                    micros,
                } => write!(
                    line,
                    " method={method} route={:?} status={status} elapsed_us={micros}",
                    route.as_ref().map_or("unmatched", MatchedPath::as_str)
                )?,
                Details::Internal {
                    module,
                    line: n,
                    activity,
                } => {
                    write!(line, " module={module} line={n}")?;
                    if let Some(us) = activity.elapsed_us {
                        write!(line, " elapsed_us={us}")?
                    }
                    if let Some(rows) = activity.rows_affected {
                        write!(line, " rows_affected={rows}")?
                    }
                    if let Some(rows) = activity.rows_returned {
                        write!(line, " rows_returned={rows}")?
                    }
                }
            }
        }
        line.push(b'\n');
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arbitrary_method_never_appears_in_output() {
        let log = Line::http(
            &Method::from_bytes(b"SECRET").unwrap(),
            None,
            StatusCode::NOT_FOUND,
            Duration::from_secs(2),
        );
        for json in [true, false] {
            let mut line = vec![];
            log.render(&mut line, json).unwrap();
            let text = std::str::from_utf8(&line).unwrap();
            assert!(text.contains("OTHER") && !text.contains("SECRET"));
            assert!(text.contains("2000000"));
        }
    }
}
