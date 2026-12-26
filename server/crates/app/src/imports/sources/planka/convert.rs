use super::*;
use std::fmt::Write as _;

pub(super) struct Base {
    pub(super) fields: HashMap<String, Field>,
    pub(super) groups: HashMap<String, Field>,
}
fn color(name: &str) -> String {
    match name {
        "muddy-grey" => "69655a",
        "autumn-leafs" => "c9b037",
        "morning-sky" => "52b9d5",
        "antique-blue" => "6c99bb",
        "egg-yellow" => "f9c423",
        "desert-sand" => "fad371",
        "dark-granite" => "8b8680",
        "fresh-salad" => "ced85e",
        "lagoon-blue" => "109dc0",
        "midnight-blue" => "0a63a0",
        "light-orange" => "fdae5f",
        "pumpkin-orange" => "ed9223",
        "light-concrete" => "afb0a4",
        "sunny-grass" => "beca02",
        "navy-blue" => "1d7299",
        "lilac-eyes" => "406cbd",
        "apricot-red" => "fc736c",
        "orange-peel" => "de692f",
        "bright-moss" => "96b352",
        "deep-ocean" => "004c70",
        "summer-sky" => "5d9cec",
        "berry-red" => "e83855",
        "light-cocoa" => "a85540",
        "grey-stone" => "aab2bd",
        "tank-green" => "8aa177",
        "coral-green" => "2b6a6c",
        "sugar-plum" => "7e86c7",
        "pink-tulip" => "e34f7c",
        "shady-rust" => "87564a",
        "wet-rock" => "83949b",
        "wet-moss" => "4a8753",
        "turquoise-sea" => "00858a",
        "lavender-fields" => "b287bd",
        "piggy-red" => "f97394",
        "light-mud" => "c7a57a",
        "gun-metal" => "4f6573",
        "modern-green" => "77ce87",
        "french-coast" => "00b4b1",
        "sweet-lilac" => "975298",
        "red-burgundy" => "ad5f7d",
        "silver-glint" => "adadad",
        "pirate-gold" => "b47e11",
        _ => "",
    }
    .into()
}
fn rank(list: &List) -> u8 {
    match list.kind.as_str() {
        "active" => 0,
        "closed" => 1,
        _ => 2,
    }
}
fn pos(value: Option<f64>) -> f64 {
    value.unwrap_or(f64::INFINITY)
}
fn group<T>(items: Vec<T>, key: impl Fn(&T) -> &str) -> HashMap<String, Vec<T>> {
    let mut index = HashMap::<_, Vec<_>>::new();
    for item in items {
        index.entry(key(&item).to_owned()).or_default().push(item);
    }
    index
}

pub(super) async fn fill(
    client: &mut Client,
    project: &mut Project,
    mut data: Detail,
    base: &Base,
) -> Result<()> {
    let labels: HashMap<_, _> = data.labels.into_iter().map(|l| (l.id.clone(), l)).collect();
    let mut assignments = group(data.card_labels, |v| &v.card_id);
    let mut names = data.users.into_iter().map(|u| (u.id, u.name)).collect();
    let mut checks = group(data.task_lists, |v| &v.card_id);
    let mut rows = group(data.tasks, |v| &v.task_list_id);
    let mut files = group(data.attachments, |v| &v.card_id);
    let mut values = group(data.custom_field_values, |v| &v.card_id);
    let local = Base {
        fields: fields(data.custom_fields)?,
        groups: fields(data.custom_field_groups)?,
    };
    let mut cards = group(data.cards, |c| &c.list_id);
    data.lists.retain(|l| l.kind != "trash");
    data.lists.sort_by(|a, b| {
        rank(a)
            .cmp(&rank(b))
            .then_with(|| pos(a.position).total_cmp(&pos(b.position)))
    });
    let mut seen = HashSet::new();
    for list in data.lists {
        let bucket = project.buckets.len();
        project
            .buckets
            .push(list.name.filter(|n| !n.is_empty()).unwrap_or_else(|| {
                let mut s = list.kind.clone();
                if let Some(first) = s.get_mut(..1) {
                    first.make_ascii_uppercase();
                }
                s
            }));
        let Some(mut tasks) = cards.remove(&list.id) else {
            continue;
        };
        tasks.sort_by(|a, b| {
            pos(a.position)
                .total_cmp(&pos(b.position))
                .then_with(|| a.created_at.cmp(&b.created_at))
        });
        for card in tasks {
            if !seen.insert(card.id.clone()) {
                return Err(invalid());
            }
            let mut task = Task {
                id: project.tasks.len() as i64 + 1,
                title: card.name,
                bucket: Some(bucket),
                description: markdown(&card.description.unwrap_or_default()),
                done: card.is_closed || matches!(list.kind.as_str(), "closed" | "archive"),
                created: card.created_at,
                due: card.due_date,
                ..Task::default()
            };
            if let Some(cells) = values.remove(&card.id) {
                table(&mut task.description, base, &local, cells);
            }
            if let Some(mut sets) = checks.remove(&card.id) {
                sets.sort_by(|a, b| a.position.total_cmp(&b.position));
                for set in sets {
                    let Some(mut items) = rows.remove(&set.id) else {
                        continue;
                    };
                    items.sort_by(|a, b| a.position.total_cmp(&b.position));
                    let html = &mut task.description;
                    let _ = write!(
                        html,
                        "<h2>{}</h2><ul data-type=\"taskList\">",
                        escape(&set.name)
                    );
                    for row in items {
                        let checked = if row.is_completed {
                            " checked=\"checked\""
                        } else {
                            ""
                        };
                        let _ = write!(
                            html,
                            "<li data-type=\"taskItem\" data-checked=\"{}\"><label><input type=\"checkbox\"{}><span></span></label><div><p>{}</p></div></li>",
                            row.is_completed,
                            checked,
                            escape(&row.name)
                        );
                    }
                    html.push_str("</ul>");
                }
            }
            if let Some(entries) = assignments.remove(&card.id) {
                for tag in entries {
                    let Some(label) = labels.get(&tag.label_id) else {
                        continue;
                    };
                    let title = label
                        .name
                        .as_deref()
                        .filter(|n| !n.is_empty())
                        .unwrap_or(&label.color);
                    if title.len() > 1024 || label.color.len() > 128 {
                        return Err(invalid());
                    }
                    task.labels.push(Label {
                        id: None,
                        title: title.into(),
                        color: color(&label.color),
                    });
                }
            }
            let mut links = false;
            if let Some(attachments) = files.remove(&card.id) {
                for f in attachments {
                    if f.kind == "link" {
                        if let Ok(url) = url::Url::parse(&f.data.url)
                            && matches!(url.scheme(), "http" | "https")
                            && url.username().is_empty()
                            && url.password().is_none()
                        {
                            if !links {
                                task.description.push_str("<h2>Links</h2><ul>");
                                links = true;
                            }
                            let _ = write!(
                                task.description,
                                "<li><a href=\"{}\">{}</a></li>",
                                escape(url.as_str()),
                                escape(if f.name.is_empty() {
                                    url.as_str()
                                } else {
                                    &f.name
                                })
                            );
                        }
                        continue;
                    }
                    let data = match client.download(&f.id, &f.name).await {
                        Ok(data) => data,
                        // Planka may retain attachment records after the
                        // underlying object was deleted. Never skip budget
                        // exhaustion, auth failures or malformed identifiers.
                        Err(Problem::Request(_, 14204, _)) => {
                            tracing::warn!("Unavailable Planka attachment omitted");
                            continue;
                        }
                        Err(problem) => return Err(problem),
                    };
                    task.attachments.push(Attachment {
                        name: f.name,
                        mime: f.data.mime_type,
                        created: f.created_at,
                        data,
                        cover: card.cover_attachment_id.as_ref() == Some(&f.id),
                        id: None,
                    });
                }
            }
            if links {
                task.description.push_str("</ul>");
            }
            if card.comments_total > 0 {
                task.comments = comments(client, &mut names, &card.id).await?;
            }
            project.tasks.push(task);
        }
    }
    Ok(())
}

fn table(html: &mut String, base: &Base, local: &Base, values: Vec<Cell>) {
    let field = |cell: &Cell| {
        local
            .fields
            .get(&cell.custom_field_id)
            .or_else(|| base.fields.get(&cell.custom_field_id))
    };
    let rank = |key: &str| {
        local
            .groups
            .get(key)
            .map(|g| g.position)
            .unwrap_or_default()
    };
    let mut groups = group(values, |v| &v.custom_field_group_id)
        .into_iter()
        .collect::<Vec<_>>();
    groups.sort_by(|(a, _), (b, _)| rank(a).total_cmp(&rank(b)).then(a.cmp(b)));
    for (id, mut entries) in groups {
        let title = local
            .groups
            .get(&id)
            .and_then(|g| {
                g.name.as_deref().filter(|n| !n.is_empty()).or_else(|| {
                    base.groups
                        .get(g.base_custom_field_group_id.as_ref()?)?
                        .name
                        .as_deref()
                })
            })
            .unwrap_or("Custom fields");
        let _ = write!(
            html,
            "<h2>{}</h2><table><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody>",
            escape(title)
        );
        entries.sort_by(|a, b| {
            field(a)
                .map(|f| f.position)
                .unwrap_or_default()
                .total_cmp(&field(b).map(|f| f.position).unwrap_or_default())
        });
        for cell in entries {
            let name = field(&cell)
                .and_then(|f| f.name.as_deref())
                .unwrap_or_default();
            let _ = write!(
                html,
                "<tr><td>{}</td><td>{}</td></tr>",
                escape(name),
                escape(&cell.content)
            );
        }
        html.push_str("</tbody></table>");
    }
}
