//! Calendar-only Basic credentials. The transport does not mint sessions,
//! accept cookie credentials, or forward user-controlled paths to a client.
use crate::{
    Application, Problem, Result,
    access::{Access, ProjectId, TaskId},
};
use astering_identity::CalendarUser;
use axum::{
    Router,
    body::to_bytes,
    extract::{ConnectInfo, OriginalUri, Request, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::any,
};
use chrono::{DateTime, NaiveDateTime, Utc};
use percent_encoding::{AsciiSet, CONTROLS, percent_decode_str, utf8_percent_encode};
use sqlx::PgConnection;
use std::{
    collections::BTreeMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
};

mod agenda;
mod calendar;
mod edits;
mod parse;
mod xml;

const PROPERTIES: usize = 512 * 1024;
const MAX_INPUT: usize = 4 * 1024 * 1024;
const MAX_OUTPUT: usize = 32 * 1024 * 1024;
const MAX_MEMBERS: usize = 50_000;

pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .route("/dav", any(handle))
        .route("/dav/", any(handle))
        .route("/dav/{*path}", any(handle))
        .route("/.well-known/caldav", any(handle))
        .route("/.well-known/caldav/", any(handle))
}

fn status(code: StatusCode) -> Problem {
    Problem::Request(code, 0, "The calendar request could not be completed.")
}
fn missing() -> Problem {
    status(StatusCode::NOT_FOUND)
}
fn invalid() -> Problem {
    status(StatusCode::BAD_REQUEST)
}
fn limit() -> Problem {
    status(StatusCode::INSUFFICIENT_STORAGE)
}

#[derive(Debug, PartialEq, Eq)]
enum Target {
    Principal,
    Home,
    Calendars,
    Project(i64),
    Object(i64, String),
}
const SEGMENT: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'#')
    .add(b'%')
    .add(b'&')
    .add(b'/')
    .add(b'<')
    .add(b'>')
    .add(b'?')
    .add(b'[')
    .add(b'\\')
    .add(b']')
    .add(96)
    .add(b'{')
    .add(b'}')
    .add(b'|')
    .add(b'^');
fn encode(v: &str) -> String {
    utf8_percent_encode(v, SEGMENT).to_string()
}
fn decode(v: &str) -> Result<String> {
    if v.is_empty()
        || v.len() > 3072
        || v.as_bytes().iter().enumerate().any(|(i, b)| {
            *b == b'%'
                && !v
                    .as_bytes()
                    .get(i + 1..i + 3)
                    .is_some_and(|s| s.iter().all(u8::is_ascii_hexdigit))
        })
    {
        return Err(missing());
    }
    let raw = percent_decode_str(v).decode_utf8().map_err(|_| missing())?;
    if raw.len() > 1024 || raw.contains(char::is_control) {
        return Err(missing());
    }
    Ok(raw.into_owned())
}
impl Target {
    fn parse(path: &str, name: &str) -> Result<Self> {
        let fields = path
            .strip_suffix('/')
            .unwrap_or(path)
            .split('/')
            .collect::<Vec<_>>();
        let project = |s: &str| {
            s.parse::<i64>()
                .ok()
                .filter(|v| *v != 0 && *v != i64::MIN && v.to_string() == s)
                .ok_or_else(missing)
        };
        match fields.as_slice() {
            ["", "dav"] => Ok(Self::Principal),
            ["", ".well-known", "caldav"] | ["", "dav", "principals"] => Ok(Self::Home),
            ["", "dav", "principals", n] if decode(n)? == name => Ok(Self::Home),
            ["", "dav", "projects"] => Ok(Self::Calendars),
            ["", "dav", "projects", p] => Ok(Self::Project(project(p)?)),
            ["", "dav", "projects", p, file] if !path.ends_with('/') => Ok(Self::Object(
                project(p)?,
                decode(file.strip_suffix(".ics").ok_or_else(missing)?)?,
            )),
            _ => Err(missing()),
        }
    }
    fn project(&self) -> Option<i64> {
        match self {
            Self::Project(id) | Self::Object(id, _) => Some(*id),
            _ => None,
        }
    }
}

async fn handle(
    State(app): State<Application>,
    OriginalUri(uri): OriginalUri,
    req: Request,
) -> Response {
    let mut response = match dispatch(&app, uri.path(), req).await {
        Ok(response) => response,
        Err(e) => e.into_response().status().into_response(),
    };
    if response.status() == StatusCode::UNAUTHORIZED {
        response.headers_mut().insert(
            header::WWW_AUTHENTICATE,
            axum::http::HeaderValue::from_static("Basic realm=\"Restricted\", charset=\"UTF-8\""),
        );
    }
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("private, no-store"),
    );
    response
}

async fn dispatch(app: &Application, path: &str, req: Request) -> Result<Response> {
    let (parts, body) = req.into_parts();
    let peer = parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|x| x.0.ip())
        .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    let user = app.0.auth.calendar_user(&parts.headers, peer).await?;
    let target = Target::parse(path, user.username())?;
    let method = parts.method.as_str();
    if matches!(method, "PUT" | "DELETE") {
        let Target::Object(pid, uid) = target else {
            return Err(status(StatusCode::METHOD_NOT_ALLOWED));
        };
        if pid < 1 {
            return Err(Problem::denied());
        }
        let input = if method == "PUT" {
            Some(
                to_bytes(body, MAX_INPUT)
                    .await
                    .map_err(|_| status(StatusCode::PAYLOAD_TOO_LARGE))?,
            )
        } else {
            None
        };
        return edits::store(
            app,
            &user,
            ProjectId(pid),
            uid,
            &parts.headers,
            input.as_deref(),
        )
        .await;
    }
    let data = to_bytes(body, PROPERTIES)
        .await
        .map_err(|_| status(StatusCode::PAYLOAD_TOO_LARGE))?;
    let depth = parts
        .headers
        .get("depth")
        .map(|h| h.as_bytes())
        .unwrap_or(b"1");
    if !matches!(depth, b"0" | b"1" | b"infinity") {
        return Err(invalid());
    }
    let (mut tx, acl) = app.snapshot(&user).await?;
    let projects = agenda::collections(&mut tx, &acl, &user, &target, depth != b"0").await?;
    let project = target.project().and_then(|id| projects.get(&id));
    let response = match method {
        "OPTIONS" => {
            let methods = if project.is_none_or(|p| p.writable) {
                "GET, HEAD, PUT, DELETE, OPTIONS, PROPFIND, REPORT, PROPPATCH"
            } else {
                "GET, HEAD, OPTIONS, PROPFIND, REPORT, PROPPATCH"
            };
            ([("dav", "1, 3, calendar-access"), ("allow", methods)], "").into_response()
        }
        "GET" | "HEAD" => {
            agenda::download(
                &mut tx,
                &acl,
                &user,
                &target,
                project.ok_or_else(missing)?,
                &parts.headers,
                &app.0.timezone,
            )
            .await?
        }
        "REPORT" | "PROPFIND" | "PROPPATCH" => {
            let query = xml::Query::read(method, &data, depth != b"0")?;
            query
                .execute(&mut tx, &acl, &user, &target, projects, &app.0.timezone)
                .await?
        }
        _ => return Err(status(StatusCode::METHOD_NOT_ALLOWED)),
    };
    tx.commit().await?;
    Ok(response)
}

fn condition(headers: &HeaderMap, expected: Option<&str>, read: bool) -> Result<bool> {
    for (field, yes) in [(header::IF_MATCH, true), (header::IF_NONE_MATCH, false)] {
        let mut values = headers.get_all(field).iter().peekable();
        if values.peek().is_none() {
            continue;
        }
        let mut matched = false;
        for value in values {
            for member in value
                .to_str()
                .map_err(|_| invalid())?
                .split(',')
                .map(str::trim)
            {
                let tag = if yes {
                    member
                } else {
                    member.trim_start_matches("W/")
                };
                matched |= expected.is_some_and(|resource| tag == "*" || tag == resource)
            }
        }
        if matched != yes {
            if read && !yes {
                return Ok(false);
            }
            return Err(status(StatusCode::PRECONDITION_FAILED));
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests;
