//! One organization per parent project. Lists become lanes, not projects.
//! Never forward the OAuth header to attachment URLs returned by the API.
use super::{Client, LIMIT, Result, UPSTREAM, sources::*};
use astering_agent_runtime::checked_get;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use url::Url;

#[derive(Deserialize)]
struct Member {
    id: String,
}
#[derive(Deserialize)]
struct Board {
    id: String,
    name: String,
    desc: Option<String>,
    organization: Option<Organization>,
    prefs: Option<Prefs>,
}
#[derive(Deserialize)]
struct Prefs {
    #[serde(rename = "backgroundImage")]
    image: Option<String>,
}
#[derive(Deserialize)]
struct Organization {
    id: String,
    #[serde(rename = "displayName")]
    name: String,
}
#[derive(Deserialize)]
struct Lane {
    id: String,
    name: String,
    pos: f64,
}
#[derive(Deserialize)]
struct LabelData {
    name: String,
    color: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Card {
    id: String,
    name: String,
    id_list: String,
    desc: String,
    due: Option<DateTime<Utc>>,
    start: Option<DateTime<Utc>>,
    due_complete: Option<bool>,
    pos: f64,
    labels: Vec<LabelData>,
    attachments: Vec<Media>,
    id_attachment_cover: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Media {
    id: String,
    name: String,
    file_name: Option<String>,
    url: String,
    is_upload: bool,
    mime_type: Option<String>,
    date: Option<DateTime<Utc>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Checklist {
    id_card: String,
    name: String,
    check_items: Vec<Check>,
}
#[derive(Deserialize)]
struct Check {
    name: String,
    state: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Action {
    id: String,
    date: DateTime<Utc>,
    member_creator: Option<Author>,
    data: Note,
}
#[derive(Deserialize)]
struct Author {
    id: String,
    #[serde(rename = "fullName")]
    name: String,
}
#[derive(Deserialize)]
struct Note {
    card: Option<Member>,
    text: Option<String>,
}

fn key(raw: &str) -> Result<&str> {
    if raw.is_empty()
        || raw.len() > 128
        || !raw
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(UPSTREAM);
    }
    Ok(raw)
}
fn color(s: &str) -> String {
    match s.split('_').next().unwrap_or_default() {
        "green" => "61bd4f",
        "yellow" => "f2d600",
        "orange" => "ff9f1a",
        "red" => "eb5a46",
        "purple" => "c377e0",
        "blue" => "0079bf",
        "sky" => "00c2e0",
        "lime" => "51e898",
        "pink" => "ff78cb",
        "black" => "344563",
        _ => "",
    }
    .into()
}
fn body(raw: &str, lists: &[Checklist]) -> String {
    let mut value = markdown(raw);
    for list in lists {
        value.push_str(&format!(
            "<h2>{}</h2><ul data-type=\"taskList\">",
            escape(&list.name)
        ));
        for item in &list.check_items {
            value.push_str(&format!(
                "<li data-type=\"taskItem\" data-checked=\"{}\"><p>{}</p></li>",
                item.state == "complete",
                escape(&item.name)
            ));
        }
        value.push_str("</ul>");
    }
    value
}
async fn comments(
    client: &mut Client,
    board: &str,
    me: &str,
) -> Result<HashMap<String, Vec<Comment>>> {
    let mut comments = HashMap::<String, Vec<Comment>>::new();
    let mut previous = String::new();
    let mut seen = HashSet::new();
    loop {
        let mut query = vec![
            ("filter", "commentCard"),
            ("limit", "1000"),
            ("memberCreator", "true"),
            ("memberCreator_fields", "fullName"),
        ];
        if !previous.is_empty() {
            query.push(("before", &previous))
        }
        let page: Vec<Action> = client
            .get(&format!("boards/{board}/actions"), &query)
            .await?;
        let next = page.len() == 1000;
        for comment in page {
            if seen.len() >= 100000 || !seen.insert(comment.id.clone()) {
                return Err(LIMIT);
            }
            previous = comment.id;
            let (Some(card), Some(text)) = (comment.data.card, comment.data.text) else {
                continue;
            };
            let mut html = String::new();
            if let Some(author) = comment.member_creator.filter(|a| a.id != me) {
                html.push_str(&format!("<p><em>{}</em></p>", escape(&author.name)));
            }
            html.push_str(&markdown(&text));
            comments.entry(card.id).or_default().push(Comment {
                text: html,
                created: Some(comment.date),
            });
        }
        if !next {
            break;
        }
    }
    for list in comments.values_mut() {
        list.reverse()
    }
    Ok(comments)
}
async fn attachment(client: &mut Client, card: &str, file: &Media) -> Result<Attachment> {
    let aid = key(&file.id)?;
    let filename = file
        .file_name
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(&file.name);
    if filename.is_empty()
        || filename.len() > 1024
        || filename.contains(['/', '\\'])
        || matches!(filename, "." | "..")
    {
        return Err(UPSTREAM);
    }
    let mut url = client.endpoint(&format!("cards/{card}/attachments/{aid}/download"))?;
    url.path_segments_mut()
        .map_err(|_| UPSTREAM)?
        .push(filename);
    let request = checked_get(url)
        .await
        .map_err(|_| UPSTREAM)?
        .header(reqwest::header::AUTHORIZATION, client.bearer.clone());
    let mut res = request
        .timeout(std::time::Duration::from_secs(30))
        .send()
        .await
        .map_err(|_| UPSTREAM)?;
    let data = if res.status().is_redirection() {
        let location = res
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|s| s.to_str().ok())
            .ok_or(UPSTREAM)?;
        client.public_attachment(location).await?
    } else {
        if !res.status().is_success() {
            return Err(UPSTREAM);
        }
        let mut data = vec![];
        let max = client.remaining.min(32 * 1024 * 1024);
        while let Some(chunk) = res.chunk().await.map_err(|_| UPSTREAM)? {
            if chunk.len() > max.saturating_sub(data.len()) {
                return Err(LIMIT);
            }
            data.extend_from_slice(&chunk)
        }
        client.remaining -= data.len();
        data
    };
    Ok(Attachment {
        name: filename.into(),
        mime: file.mime_type.clone().unwrap_or_default(),
        data,
        created: file.date,
        ..Default::default()
    })
}
async fn project(
    client: &mut Client,
    p: &mut Project,
    board: &str,
    me: &str,
    remaining: &mut usize,
) -> Result<()> {
    let mut lists: Vec<Lane> = client
        .get(&format!("boards/{board}/lists"), &[("filter", "open")])
        .await?;
    lists.sort_by(|x, y| x.pos.total_cmp(&y.pos));
    let mut lanes = HashMap::new();
    for l in lists {
        lanes.insert(l.id, p.buckets.len());
        p.buckets.push(l.name);
    }
    let checks: Vec<Checklist> = client
        .get(&format!("boards/{board}/checklists"), &[])
        .await?;
    let mut grouped = HashMap::<String, Vec<Checklist>>::new();
    for list in checks {
        grouped.entry(list.id_card.clone()).or_default().push(list)
    }
    let mut messages = comments(client, board, me).await?;
    let cards: Vec<Card> = client
        .get(
            &format!("boards/{board}/cards/open"),
            &[
                ("attachments", "true"),
                (
                    "fields",
                    "idList,name,desc,due,start,dueComplete,pos,labels,idAttachmentCover",
                ),
            ],
        )
        .await?;
    *remaining = remaining
        .checked_sub(cards.len() + p.buckets.len())
        .ok_or(LIMIT)?;
    for card in cards {
        let id = key(&card.id)?;
        let mut task = Task {
            id: p.tasks.len() as i64 + 1,
            title: card.name,
            description: body(&card.desc, &grouped.remove(id).unwrap_or_default()),
            due: card.due,
            start: card.start,
            done: card.due_complete.unwrap_or(false),
            position: card.pos,
            comments: messages.remove(id).unwrap_or_default(),
            bucket: Some(*lanes.get(&card.id_list).ok_or(UPSTREAM)?),
            ..Default::default()
        };
        for tag in card.labels {
            let c = tag.color.unwrap_or_default();
            let name = if tag.name.trim().is_empty() {
                c.clone()
            } else {
                tag.name
            };
            if !name.is_empty() {
                task.labels.push(Label {
                    title: name,
                    color: color(&c),
                    ..Default::default()
                })
            }
        }
        for file in card.attachments {
            if file.is_upload {
                let mut item = attachment(client, id, &file).await?;
                item.cover = card.id_attachment_cover.as_ref() == Some(&file.id);
                task.attachments.push(item);
            } else if Url::parse(&file.url).is_ok_and(|u| {
                matches!(u.scheme(), "http" | "https")
                    && u.username().is_empty()
                    && u.password().is_none()
            }) {
                task.description.push_str(&format!(
                    "<p><a href=\"{}\">{}</a></p>",
                    escape(&file.url),
                    escape(&file.name)
                ));
            }
        }
        p.tasks.push(task)
    }
    Ok(())
}

pub(super) async fn load(client: &mut Client) -> Result<Vec<Project>> {
    let me: Member = client.get("members/me", &[("fields", "id")]).await?;
    let boards: Vec<Board> = client
        .get(
            "members/me/boards",
            &[
                ("filter", "open"),
                ("fields", "name,desc,prefs"),
                ("organization", "true"),
                ("organization_fields", "displayName"),
            ],
        )
        .await?;
    let mut all = vec![];
    let mut organizations = HashMap::new();
    let mut remaining = 100_000;
    for board in boards {
        let org = board.organization.unwrap_or_else(|| Organization {
            id: String::new(),
            name: "Trello".into(),
        });
        let parent = *organizations.entry(org.id).or_insert_with(|| {
            let id = all.len() as i64 + 1;
            all.push(Project {
                id,
                title: org.name,
                ..Default::default()
            });
            id
        });
        let mut p = Project {
            id: all.len() as i64 + 1,
            parent: Some(parent),
            title: board.name,
            description: markdown(board.desc.as_deref().unwrap_or("")),
            ..Default::default()
        };
        if let Some(url) = board.prefs.and_then(|v| v.image) {
            p.background = Some(Attachment {
                name: "background.jpg".into(),
                data: client.public_attachment(&url).await?,
                ..Default::default()
            });
        }
        project(client, &mut p, key(&board.id)?, &me.id, &mut remaining).await?;
        all.push(p)
    }
    Ok(all)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn markup_and_keys() {
        let c = Checklist {
            id_card: "card".into(),
            name: "<title>".into(),
            check_items: vec![Check {
                name: "<item>".into(),
                state: "complete".into(),
            }],
        };
        let s = body("**todo**", &[c]);
        assert!(
            s.contains("data-checked=\"true\"")
                && s.contains("&lt;item&gt;")
                && !s.contains("<title>")
        );
        assert!(key("../org").is_err());
        assert_eq!(color("orange_light"), "ff9f1a");
    }
}
