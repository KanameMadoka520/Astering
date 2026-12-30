use super::*;
use crate::object::Object;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::collections::{HashMap, HashSet};
// Keep the streaming item bound and null-list compatibility. Only records
// require names. Card label IDs remain a list of strings.
fn records<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    de: D,
) -> std::result::Result<Vec<T>, D::Error> {
    bounded::<Object<T>, _>(de).map(|rows| rows.into_iter().map(|Object(row)| row).collect())
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Board {
    title: String,
    #[serde(deserialize_with = "records")]
    lists: Vec<List>,
    #[serde(deserialize_with = "records")]
    labels: Vec<Tag>,
    #[serde(deserialize_with = "records")]
    cards: Vec<Card>,
    #[serde(deserialize_with = "records")]
    checklists: Vec<Checklist>,
    #[serde(deserialize_with = "records")]
    checklist_items: Vec<Item>,
    #[serde(deserialize_with = "records")]
    comments: Vec<Post>,
    #[serde(deserialize_with = "records")]
    attachments: Vec<File>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct List {
    #[serde(rename = "_id")]
    id: String,
    title: String,
    sort: f64,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Tag {
    #[serde(rename = "_id")]
    id: String,
    name: String,
    color: String,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Card {
    #[serde(rename = "_id")]
    id: String,
    title: String,
    description: String,
    list_id: String,
    #[serde(deserialize_with = "bounded")]
    label_ids: Vec<String>,
    sort: f64,
    archived: bool,
    start_at: Option<DateTime<Utc>>,
    due_at: Option<DateTime<Utc>>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Checklist {
    #[serde(rename = "_id")]
    id: String,
    card_id: String,
    title: String,
    sort: f64,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Item {
    checklist_id: String,
    title: String,
    sort: f64,
    is_finished: bool,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Post {
    #[serde(rename = "_id")]
    id: String,
    text: String,
    created_at: Option<DateTime<Utc>>,
    card_id: String,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct File {
    card_id: String,
    file: String,
    name: String,
    #[serde(rename = "type")]
    kind: String,
}

fn color(name: &str) -> String {
    match name {
        "white" => "ffffff",
        "green" => "3cb500",
        "yellow" => "fad900",
        "orange" => "ff9f19",
        "red" => "eb4646",
        "purple" => "a632db",
        "blue" => "0079bf",
        "sky" => "00c2e0",
        "lime" => "51e898",
        "pink" => "ff78cb",
        "black" => "4d4d4d",
        "silver" => "c0c0c0",
        "peachpuff" => "ffdab9",
        "crimson" => "dc143c",
        "plum" => "dda0dd",
        "darkgreen" => "006400",
        "slateblue" => "6a5acd",
        "magenta" => "ff00ff",
        "gold" => "ffd700",
        "navy" => "000080",
        "gray" => "808080",
        "saddlebrown" => "8b4513",
        "paleturquoise" => "afeeee",
        "mistyrose" => "ffe4e1",
        "indigo" => "4b0082",
        _ => "",
    }
    .into()
}
fn unique<'a>(ids: impl Iterator<Item = &'a str>) -> Result<()> {
    let mut seen = HashSet::new();
    for id in ids {
        if !seen.insert(id) {
            return Err(invalid());
        }
    }
    Ok(())
}
pub(super) fn parse(bytes: &[u8]) -> Result<Vec<Project>> {
    let Object(mut board): Object<Board> = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    let count = board.lists.len()
        + board.labels.len()
        + board.cards.len()
        + board.checklists.len()
        + board.checklist_items.len()
        + board.comments.len()
        + board.attachments.len()
        + board.cards.iter().map(|c| c.label_ids.len()).sum::<usize>();
    if count > ITEMS {
        return Err(limit());
    }
    unique(board.cards.iter().map(|c| c.id.as_str()))?;
    unique(board.comments.iter().map(|c| c.id.as_str()))?;
    unique(board.checklists.iter().map(|c| c.id.as_str()))?;
    board.lists.sort_by(|a, b| a.sort.total_cmp(&b.sort));
    let mut project = Project {
        id: 1,
        title: if board.title.is_empty() {
            "Imported WeKan Board".into()
        } else {
            board.title
        },
        ..Project::default()
    };
    let mut buckets = HashMap::new();
    for list in board.lists {
        buckets.insert(list.id, project.buckets.len());
        project.buckets.push(list.title);
    }
    let mut labels = HashMap::new();
    for tag in board.labels {
        if tag.name.len() > 1024 || tag.color.len() > 128 {
            return Err(invalid());
        }
        labels.insert(tag.id.clone(), tag);
    }
    let mut cards = HashMap::new();
    for card in board.cards {
        let idx = project.tasks.len();
        cards.insert(card.id, idx);
        let labels = card
            .label_ids
            .into_iter()
            .filter_map(|id| labels.get(&id))
            .map(|l| Label {
                id: None,
                title: if l.name.is_empty() {
                    l.color.clone()
                } else {
                    l.name.clone()
                },
                color: color(&l.color),
            })
            .collect();
        project.tasks.push(Task {
            id: idx as i64 + 1,
            title: card.title,
            description: markdown(&card.description),
            done: card.archived,
            bucket: buckets.get(&card.list_id).copied(),
            position: card.sort,
            start: card.start_at,
            due: card.due_at,
            labels,
            ..Task::default()
        });
    }
    board.checklists.sort_by(|a, b| a.sort.total_cmp(&b.sort));
    let mut items = HashMap::<_, Vec<_>>::new();
    for item in board.checklist_items {
        items
            .entry(item.checklist_id.clone())
            .or_default()
            .push(item);
    }
    for list in board.checklists {
        let Some(&idx) = cards.get(&list.card_id) else {
            continue;
        };
        let Some(mut rows) = items.remove(&list.id) else {
            continue;
        };
        rows.sort_by(|a, b| a.sort.total_cmp(&b.sort));
        let html = &mut project.tasks[idx].description;
        html.push_str(&format!(
            "\n\n<h2> {}</h2>\n\n<ul data-type=\"taskList\">",
            escape(&list.title)
        ));
        for row in rows {
            let checked = if row.is_finished {
                " checked=\"checked\""
            } else {
                ""
            };
            html.push_str(&format!("\n<li data-checked=\"{}\" data-type=\"taskItem\"><label><input type=\"checkbox\"{}><span></span></label><div><p>{}</p></div></li>",row.is_finished,checked,escape(&row.title)));
        }
        html.push_str("</ul>");
    }
    for post in board.comments {
        if let Some(&i) = cards.get(&post.card_id) {
            project.tasks[i].comments.push(Comment {
                text: markdown(&post.text),
                created: post.created_at,
            });
        }
    }
    for file in board.attachments {
        if let Some(&i) = cards.get(&file.card_id) {
            let encoded = file.file.replace(['\n', '\r'], "");
            let data = STANDARD.decode(encoded).map_err(|_| invalid())?;
            project.tasks[i].attachments.push(Attachment {
                name: file.name,
                mime: file.kind,
                data,
                ..Attachment::default()
            });
        }
    }
    Ok(vec![project])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn board_with_comments_and_checklists() {
        let mut data = parse(include_bytes!(
            "../../../../../../compat/v81/pkg/modules/migration/wekan/testdata_wekan_export.json"
        ))
        .unwrap();
        let p = data.pop().unwrap();
        assert_eq!(p.title, "Sample Project Board");
        assert_eq!(p.buckets, ["Backlog", "In Progress", "Done"]);
        assert_eq!(p.tasks[0].bucket, Some(0));
        assert_eq!(p.tasks[0].labels[0].color, "eb4646");
        assert!(
            p.tasks
                .iter()
                .any(|t| t.description.contains("data-checked="))
        );
        assert!(p.tasks.iter().any(|t| !t.comments.is_empty()));
    }

    #[test]
    fn rejects_positional_records_but_accepts_legacy_null_collections() {
        assert!(parse(br#"["board",null,null,null]"#).is_err());
        assert!(parse(br#"{"cards":[["a","card"]]}"#).is_err());
        assert!(parse(br#"{"comments":[["a","body"]]}"#).is_err());
        assert!(parse(br#"{"lists":null,"cards":[{"_id":"a","labelIds":["x"]}]}"#).is_ok());
    }
    #[test]
    fn attachment_and_repeated_id() {
        let v=parse(br#"{"cards":[{"_id":"a","title":"A","labelIds":null}],"attachments":[{"cardId":"a","file":"aGVsbG8=","name":"hi.txt","type":"text/plain"}]}"#).unwrap();
        assert_eq!(v[0].tasks[0].attachments[0].data, b"hello");
        assert!(parse(br#"{"cards":[{"_id":"a"},{"_id":"a"}]}"#).is_err());
        assert!(parse(br#"{"checklists":[{"_id":"a"},{"_id":"a"}]}"#).is_err());
        assert!(parse(br#"{"comments":[{"_id":"a"},{"_id":"a"}]}"#).is_err());
    }
}
