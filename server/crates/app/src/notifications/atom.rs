//! Feed readers use HTTP Basic with a dedicated token. Never accept account
//! passwords, bearer fallback, cookies, or credentials in a query parameter.
use super::*;
use axum::{
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use chrono::DateTime;
use std::fmt::Write;

async fn feed_key(app: &Application, headers: &HeaderMap) -> Option<(String, SharedActor)> {
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let (scheme, content) = values.next()?.to_str().ok()?.split_once(' ')?;
    if values.next().is_some() || !scheme.eq_ignore_ascii_case("Basic") || content.len() > 2048 {
        return None;
    }
    let mut decoded = STANDARD.decode(content).ok()?;
    let (name, value) = std::str::from_utf8(&decoded).ok()?.split_once(':')?;
    if name.is_empty() || !(11..=256).contains(&value.len()) || !value.starts_with("tk_") {
        return None;
    }
    let name = name.to_owned();
    let mut bearer = HeaderValue::try_from(format!("Bearer {value}")).ok()?;
    decoded.fill(0);
    bearer.set_sensitive(true);
    let mut authorization = HeaderMap::new();
    authorization.insert(header::AUTHORIZATION, bearer);
    let key = app.0.auth.api_key(&authorization).await.ok()?;
    key.allows("feeds", "access")
        .then_some((name, SharedActor::Key(key)))
}
fn challenge() -> Response {
    let mut response =
        crate::Problem::Request(StatusCode::UNAUTHORIZED, 0, "Unauthorized").into_response();
    response.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Basic realm=\"Restricted\""),
    );
    response
}
pub(crate) async fn feed(State(app): State<Application>, headers: HeaderMap) -> Result<Response> {
    let Some((username, actor)) = feed_key(&app, &headers).await else {
        return Ok(challenge());
    };
    let (mut tx, acl) = app.snapshot(&actor).await?;
    let who = sqlx::query_as::<_, (String, String)>(
        "SELECT coalesce(nullif(name,''),username),coalesce(language,'')
        FROM users WHERE id=$1 AND username=$2 AND status=0 AND coalesce(bot_owner_id,0)=0",
    )
    .bind(actor.id())
    .bind(username)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((author, lang)) = who else {
        return Ok(challenge());
    };
    let rows = events(&mut tx, actor.id(), &acl.ids(), 50, 0).await?;
    tx.commit().await?;
    let xml = render(&app.0.public_url, &author, &lang, actor.id(), &rows);
    Ok((
        [(header::CONTENT_TYPE, "application/atom+xml; charset=utf-8")],
        xml,
    )
        .into_response())
}

fn escaped(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\t' | '\r' | '\n' => out.push(c),
            '\0'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => {}
            _ => out.push(c),
        }
    }
    out
}
fn render(base: &str, author: &str, lang: &str, uid: i64, rows: &[Event]) -> String {
    let zh = lang.to_lowercase().starts_with("zh");
    let base = escaped(base.trim_end_matches('/'));
    let author = escaped(author);
    let title = if zh {
        format!("{author} 的 Astering 通知")
    } else {
        format!("Astering notifications for {author}")
    };
    let url = format!("{base}/feeds/notifications.atom");
    let updated = Utc::now().to_rfc3339();
    let mut xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>{title}</title><id>{url}</id><link href="{url}"/><author><name>{author}</name></author><updated>{updated}</updated>"#
    );
    for row in rows {
        if let Some(text) = title_for(row, zh, uid) {
            let text = escaped(&text);
            let id = row.id;
            let created = DateTime::<Utc>::from_naive_utc_and_offset(row.created, Utc).to_rfc3339();
            // The .81 Atom ID is persisted by feed readers. Changing it
            // would replay all fifty items following a server migration.
            let _ = write!(
                xml,
                r#"<entry><title>{text}</title><id>vikunja-notification-{id}</id><link href="{base}/"/><updated>{created}</updated></entry>"#
            );
        }
    }
    xml.push_str("</feed>");
    xml
}
fn name(value: &Value) -> &str {
    value["name"]
        .as_str()
        .filter(|v| !v.is_empty())
        .or_else(|| value["username"].as_str())
        .unwrap_or_default()
}
pub(super) fn title_for(row: &Event, zh: bool, uid: i64) -> Option<String> {
    let e = &row.notification;
    // A removed task or team has no safe heading left in this projection.
    if e.as_object().is_none_or(|fields| fields.is_empty()) {
        return None;
    }
    let task = &e["task"];
    let t = task["title"].as_str().unwrap_or_default();
    let identifier = match task["identifier"].as_str() {
        Some(x) if x.starts_with('-') => format!("#{}", &x[1..]),
        Some(x) if !x.is_empty() => x.to_owned(),
        _ => format!("#{}", task["index"].as_i64().unwrap_or_default()),
    };
    let p = e["project"]["title"].as_str().unwrap_or_default();
    let doer = name(&e["doer"]);
    let a = name(&e["assignee"]);
    let team = name(&e["team"]);
    let key = e["api_token"]["title"].as_str().unwrap_or_default();
    let id = identifier;
    macro_rules! localized {
        ($cn:literal,$en:literal) => {
            if zh { format!($cn) } else { format!($en) }
        };
    }
    Some(match row.name.as_str() {
        "task.reminder" => localized!("提醒 \"{t}\" ({p})", "Reminder for \"{t}\" ({p})"),
        "task.comment" if e["mentioned"] == true => localized!(
            "{doer} 在“{t}”（{id}）的评论中提到了你",
            "{doer} mentioned you in a comment in \"{t}\" ({id})"
        ),
        "task.comment" => localized!("回复：{t}（{id}）", "Re: {t} ({id})"),
        "task.created" => localized!("“{t}”（{id}）已创建", "\"{t}\" ({id}) has been created"),
        "task.deleted" => localized!("\"{t}\" ({id}) 已经删除", "\"{t}\" ({id}) has been deleted"),
        "task.mentioned" if e["is_new"] == true => localized!(
            "{doer} 在新任务“{t}”（{id}）中提到了你",
            "{doer} mentioned you in a new task \"{t}\" ({id})"
        ),
        "task.mentioned" => localized!(
            "{doer} 在任务“{t}”（{id}）中提到了你",
            "{doer} mentioned you in a task \"{t}\" ({id})"
        ),
        "task.assigned" if e["assignee"]["id"] == uid => localized!(
            "您已被分配到\"{t}\" ({id})",
            "You have been assigned to \"{t}\" ({id})"
        ),
        "task.assigned" if e["assignee"]["id"] == e["doer"]["id"] => localized!(
            "{doer} 将“{t}”（{id}）分配给了自己",
            "\"{t}\" ({id}) has been assigned by {doer} to themselves"
        ),
        "task.assigned" => localized!(
            "\"{t}\" ({id})已分配给{a}",
            "\"{t}\" ({id}) has been assigned to {a}"
        ),
        "project.created" => localized!(
            "{doer} 创建了项目 \"{p}\"",
            "{doer} created the project \"{p}\""
        ),
        "team.member.added" => localized!(
            "{doer} 将您添加到Astering的\"{team}\"团队",
            "{doer} added you to the \"{team}\" team in Astering"
        ),
        "api_token.expiring.week" => localized!(
            "你的 API 令牌“{key}”即将到期",
            "Your API token \"{key}\" expires soon"
        ),
        "api_token.expiring.day" => localized!(
            "你的 API 令牌“{key}”明天到期",
            "Your API token \"{key}\" expires tomorrow"
        ),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_entry_and_escaped_titles() {
        let xml = render(
            "https://example.test/",
            "A&B",
            "zh-CN",
            1,
            &[Event {
                project_id: 1,
                id: 9,
                name: "task.created".into(),
                notification: json!({"task":{"title":"<title>\u{1}","identifier":"-2","description":"Private"}}),
                read_at: None,
                created: Utc::now().naive_utc(),
            }],
        );
        assert!(xml.contains("A&amp;B") && xml.contains("&lt;title&gt;") && xml.contains("#2"));
        assert!(xml.contains("vikunja-notification-9"));
        assert!(!xml.contains("Private") && !xml.contains('\u{1}'));
    }
}
