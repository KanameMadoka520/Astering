//! Bounded namespace-aware DAV XML. Neither hrefs nor entity references are
//! dereferenced. Property names are only taken from parsed element names.
use super::{
    agenda::{Collection, Member, Selection},
    calendar::filter::Filter,
    *,
};
use std::{collections::BTreeSet, fmt::Write};

const D: &str = "DAV:";
const C: &str = "urn:ietf:params:xml:ns:caldav";
const CS: &str = "http://calendarserver.org/ns/";
const APPLE: &str = "http://apple.com/ns/ical/";
const TYPES: &str = "application/xml; charset=utf-8";
const DEFAULTS: &[(&str, &str)] = &[
    (D, "displayname"),
    (D, "resourcetype"),
    (D, "current-user-principal"),
    (D, "getetag"),
    (D, "getlastmodified"),
    (D, "getcontenttype"),
    (C, "calendar-home-set"),
    (C, "supported-calendar-component-set"),
    (D, "sync-token"),
    (CS, "getctag"),
];
#[derive(PartialEq)]
enum Operation {
    Find,
    Patch,
    Query,
    Get,
    Sync,
}
pub(super) struct Query {
    kind: Operation,
    props: Vec<(String, String)>,
    names: bool,
    children: bool,
    token: Option<String>,
    hrefs: Vec<String>,
    skip: bool,
    filter: Option<Filter>,
}

fn xml(status: StatusCode, text: String) -> Response {
    (status, [(header::CONTENT_TYPE, TYPES)], text).into_response()
}
fn text(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control() || matches!(c, '\t' | '\n' | '\r'))
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\r', "&#13;")
}
fn invalid_token() -> Response {
    xml(
        StatusCode::FORBIDDEN,
        r#"<D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>"#.into(),
    )
}
fn since(token: &str, pid: i64) -> Option<NaiveDateTime> {
    let s = token.trim_matches('"');
    let (p, v) = s
        .strip_prefix("data:,")
        .unwrap_or(s)
        .trim_matches('"')
        .rsplit_once('-')?;
    if pid <= 0 || p.parse::<i64>().ok()? != pid {
        return None;
    }
    let when = DateTime::<Utc>::from_timestamp(v.parse().ok()?, 0)?;
    let now = Utc::now();
    if when < now - chrono::Duration::days(30) || when > now + chrono::Duration::minutes(1) {
        return None;
    }
    Some(when.naive_utc())
}

impl Query {
    pub fn read(method: &str, data: &[u8], children: bool) -> Result<Self> {
        let mut query = Self {
            kind: Operation::Find,
            props: Vec::new(),
            names: false,
            children,
            token: None,
            hrefs: vec![],
            skip: false,
            filter: None,
        };
        let raw = std::str::from_utf8(data).map_err(|_| invalid())?.trim();
        if raw.is_empty() && method == "PROPFIND" {
            query.defaults();
            return Ok(query);
        }
        let doc = roxmltree::Document::parse_with_options(
            raw,
            roxmltree::ParsingOptions {
                allow_dtd: false,
                nodes_limit: 8192,
                ..Default::default()
            },
        )
        .map_err(|_| invalid())?;
        let root = doc.root_element();
        query.kind = match (method, root.tag_name().namespace(), root.tag_name().name()) {
            ("PROPFIND", Some(D), "propfind") => Operation::Find,
            ("PROPPATCH", Some(D), "propertyupdate") => Operation::Patch,
            ("REPORT", Some(C), "calendar-query") => Operation::Query,
            ("REPORT", Some(C), "calendar-multiget") => Operation::Get,
            ("REPORT", Some(D), "sync-collection") => Operation::Sync,
            _ => return Err(invalid()),
        };
        for el in root.children().filter(|n| n.is_element()) {
            if el.has_tag_name((D, "propname")) || el.has_tag_name((D, "allprop")) {
                query.names = el.has_tag_name((D, "propname"));
                query.defaults();
            } else if el.has_tag_name((D, "href")) {
                query
                    .hrefs
                    .push(el.text().ok_or_else(invalid)?.trim().to_owned());
            } else if el.has_tag_name((D, "sync-token")) {
                if query.token.is_some() {
                    return Err(invalid());
                }
                query.token = Some(el.text().unwrap_or_default().trim().to_owned());
            } else if el.has_tag_name((D, "sync-level")) && el.text() != Some("1") {
                return Err(invalid());
            } else if el.has_tag_name((C, "filter")) && query.kind == Operation::Query {
                if query.filter.is_some() {
                    return Err(invalid());
                }
                query.skip = el.descendants().any(|e| {
                    e.has_tag_name((C, "comp-filter"))
                        && matches!(e.attribute("name"), Some("VEVENT" | "VJOURNAL"))
                });
                // Event clients often probe every collection with a date
                // range. This task-only collection has no matching events.
                query.filter = Some(if query.skip {
                    Filter::default()
                } else {
                    Filter::read(el, C)?
                });
            }
        }
        for prop in root.descendants().filter(|n| n.has_tag_name((D, "prop"))) {
            for el in prop.children().filter(|n| n.is_element()) {
                let name = el.tag_name().name();
                let ns = el.tag_name().namespace().unwrap_or_default();
                if name.len() > 128 || ns.len() > 256 || query.props.len() >= 64 {
                    return Err(invalid());
                }
                let pair = (ns.to_owned(), name.to_owned());
                if !query.props.contains(&pair) {
                    query.props.push(pair)
                }
            }
        }
        if query.kind == Operation::Sync && !query.wants(D, "getetag") {
            query.props.push((D.into(), "getetag".into()))
        }
        if query.props.is_empty() {
            match query.kind {
                Operation::Query | Operation::Get => query.props.push((D.into(), "getetag".into())),
                Operation::Patch => return Err(invalid()),
                _ => query.defaults(),
            }
        }
        Ok(query)
    }
    fn defaults(&mut self) {
        self.props = DEFAULTS
            .iter()
            .map(|(ns, key)| (ns.to_string(), key.to_string()))
            .collect();
    }
    fn wants(&self, ns: &str, name: &str) -> bool {
        self.props.iter().any(|(a, b)| a == ns && b == name)
    }
    pub async fn execute(
        &self,
        db: &mut PgConnection,
        acl: &Access,
        user: &CalendarUser,
        target: &Target,
        projects: BTreeMap<i64, Collection>,
        zone: &str,
    ) -> Result<Response> {
        let mut out = String::from(
            r#"<?xml version="1.0" encoding="UTF-8"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:A="http://apple.com/ns/ical/">"#,
        );
        let who = format!("/dav/principals/{}/", encode(user.username()));
        let mut page = Page {
            who: &who,
            query: self,
            out: &mut out,
        };
        if let Some(pid) = target.project() {
            let project = projects.get(&pid).ok_or_else(missing)?;
            let requested = match target {
                Target::Object(_, uid) => Some(uid),
                _ => None,
            };
            if requested.is_some() && !matches!(self.kind, Operation::Find | Operation::Patch) {
                return Err(invalid());
            }
            if requested.is_none() && matches!(self.kind, Operation::Find | Operation::Patch) {
                page.render(&project.href(), Some(project), None, None)?;
            }
            if requested.is_some()
                || self.kind != Operation::Patch && (self.kind != Operation::Find || self.children)
            {
                let after = match self
                    .token
                    .as_deref()
                    .filter(|s| !s.is_empty() && self.kind == Operation::Sync)
                {
                    Some(token) => match since(token, pid) {
                        Some(t) => Some(t),
                        None => return Ok(invalid_token()),
                    },
                    None => None,
                };
                let mut keys = BTreeSet::new();
                if self.kind == Operation::Get {
                    for href in &self.hrefs {
                        if let Ok(Target::Object(p, uid)) = Target::parse(href, user.username())
                            && p == pid
                        {
                            keys.insert(uid);
                        }
                    }
                }
                let filter = if let Some(uid) = requested {
                    Some(vec![uid.clone()])
                } else if self.kind == Operation::Get {
                    Some(keys.iter().cloned().collect())
                } else {
                    None
                };
                let selected = Selection {
                    acl,
                    user,
                    calendar: project,
                    zone,
                };
                let mut members = if self.skip {
                    vec![]
                } else {
                    selected.members(db, filter, after).await?
                };
                if requested.is_some() && members.is_empty() {
                    return Err(missing());
                }
                if let Some(filter) = &self.filter {
                    members.retain(|member| filter.matches_uid(&member.uid));
                }
                let with_data = !self.names
                    && self.kind != Operation::Patch
                    && (self.wants(C, "calendar-data") || self.wants(D, "getcontentlength"));
                let needs_docs = with_data || self.filter.as_ref().is_some_and(Filter::needs_doc);
                let docs = if needs_docs {
                    calendar::contents(db, acl, &members, self.filter.as_ref()).await?
                } else {
                    BTreeMap::new()
                };
                for member in &members {
                    keys.remove(&member.uid);
                    let path = member.href(pid);
                    if member.deleted {
                        page.absent(&path)?;
                        continue;
                    }
                    if needs_docs && !docs.contains_key(&member.id) {
                        continue;
                    }
                    let doc = if with_data && let Some(body) = docs.get(&member.id) {
                        Some(calendar::wrap(None, std::iter::once(body.as_str()))?)
                    } else {
                        None
                    };
                    page.render(&path, Some(project), Some(member), doc.as_deref())?;
                }
                for uid in keys {
                    page.absent(&format!("{}/{}.ics", project.href(), encode(&uid)))?
                }
            }
            if self.kind == Operation::Sync {
                let _ = write!(
                    out,
                    "<D:sync-token>{}</D:sync-token>",
                    text(&project.sync())
                );
            }
        } else if !matches!(self.kind, Operation::Find | Operation::Patch) {
            return Err(invalid());
        } else if *target == Target::Calendars && self.children && self.kind == Operation::Find {
            for p in projects.values() {
                page.render(&p.href(), Some(p), None, None)?;
            }
        } else {
            page.render(
                if *target == Target::Principal {
                    "/dav"
                } else {
                    "/dav/projects"
                },
                None,
                None,
                None,
            )?;
        }
        out.push_str("</D:multistatus>");
        Ok(xml(StatusCode::MULTI_STATUS, out))
    }
}
struct Page<'a> {
    who: &'a str,
    query: &'a Query,
    out: &'a mut String,
}
impl Page<'_> {
    fn absent(&mut self, path: &str) -> Result<()> {
        let _ = write!(
            self.out,
            "<D:response><D:href>{}</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>",
            text(path)
        );
        self.budget()
    }
    fn budget(&self) -> Result<()> {
        if self.out.len() > MAX_OUTPUT {
            return Err(limit());
        }
        Ok(())
    }
    fn render(
        &mut self,
        raw: &str,
        p: Option<&Collection>,
        m: Option<&Member>,
        doc: Option<&str>,
    ) -> Result<()> {
        let mut found = String::new();
        let mut absent = String::new();
        let path = text(raw);
        let is_object = m.is_some();
        let is_calendar = p.is_some() && !is_object;
        let mut modified = p.map(|x| x.modified);
        let mut tag = p.map(Collection::tag);
        if let Some(t) = m {
            modified = Some(t.modified);
            tag = Some(t.tag())
        }
        let href = |value: &str| format!("<D:href>{value}</D:href>");
        for (ns, key) in &self.query.props {
            let prefix = match ns.as_str() {
                D => "D",
                C => "C",
                CS => "CS",
                APPLE => "A",
                _ => {
                    let _ = write!(absent, "<{key} xmlns=\"{}\"/>", text(ns));
                    continue;
                }
            };
            let name = format!("{prefix}:{key}");
            let value = if self.query.kind == Operation::Patch {
                None
            } else {
                match name.as_str(){
                "D:displayname"=>Some(if let Some(t)=m{text(&t.uid)}else if let Some(p)=p{text(&p.title)}else{path.rsplit('/').next().unwrap_or_default().to_owned()}),
                "D:resourcetype"=>Some(if is_object{""}else if is_calendar{"<D:collection/><C:calendar/>"}else{"<D:collection/><D:principal/>"}.to_owned()),
                "D:owner"|"D:current-user-principal"=>Some(href(self.who)),
                "D:principal-URL"=>Some(href(&path)),
                "D:current-user-privilege-set"=>Some(if p.is_some_and(|p|p.writable){"<D:privilege><D:read/></D:privilege><D:privilege><D:write/></D:privilege>"}else{"<D:privilege><D:read/></D:privilege>"}.to_owned()),
                "D:getetag"|"CS:getctag"=>tag.as_deref().map(text),
                "D:getlastmodified"=>modified.map(|x|x.format("%a, %d %b %Y %H:%M:%S GMT").to_string()),
                "D:getcontenttype"=>Some(if is_object{"text/calendar; component=vcalendar"}else{"text/calendar"}.into()),
                "D:getcontentlength"=>doc.map(|v|v.len().to_string()),
                "D:sync-token" if is_calendar=>p.map(|p|text(&p.sync())),
                "C:calendar-home-set"=>Some(href(if raw=="/dav"{"/dav"}else{"/dav/projects"})),
                "C:supported-calendar-component-set"=>Some("<C:comp name=\"VCALENDAR\"/><C:comp name=\"VTODO\"/>".into()),
                "C:calendar-data"=>doc.map(text),
                "A:calendar-color" if is_calendar=>p.filter(|p|p.color.len()==6&&p.color.bytes().all(|c|c.is_ascii_hexdigit())).map(|p|format!("#{}FF",p.color)),
                _=>None
            }
            };
            match value {
                Some(v) if !self.query.names => {
                    let _ = write!(found, "<{name}>{v}</{name}>");
                }
                Some(_) => {
                    let _ = write!(found, "<{name}/>");
                }
                None => {
                    let _ = write!(absent, "<{name}/>");
                }
            }
        }
        let _ = write!(self.out, "<D:response><D:href>{path}</D:href>");
        let error = if self.query.kind == Operation::Patch {
            "403 Forbidden"
        } else {
            "404 Not Found"
        };
        for (body, code) in [(found, "200 OK"), (absent, error)] {
            if !body.is_empty() {
                let _ = write!(
                    self.out,
                    "<D:propstat><D:prop>{body}</D:prop><D:status>HTTP/1.1 {code}</D:status></D:propstat>"
                );
            }
        }
        self.out.push_str("</D:response>");
        self.budget()
    }
}
