//! Planka v2. Convert each board independently to avoid keeping two copies
//! of the entire data set while traversing paginated archives and comments.
use super::*;
use std::collections::{HashMap, HashSet};
use zeroize::Zeroize;
mod client;
mod convert;
mod data;
#[cfg(test)]
mod tests;
use client::Client;
use data::*;

#[derive(Default, Deserialize)]
pub(crate) struct Planka {
    #[serde(skip)]
    private: Option<astering_agent_runtime::trusted_planka::Connection>,
    #[serde(default)]
    url: String,
    #[serde(default)]
    token: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
}
impl Planka {
    pub(crate) fn bind(
        &mut self,
        site: &astering_agent_runtime::trusted_planka::Site,
        user: i64,
    ) -> Result<()> {
        self.private = site.bind(user, &self.url).map_err(|_| client::BAD)?;
        Ok(())
    }
}
impl Drop for Planka {
    fn drop(&mut self) {
        self.token.zeroize();
        self.password.zeroize();
        self.username.zeroize();
    }
}

pub(crate) async fn check_planka(config: &Planka) -> Result<()> {
    execute(config, true).await.map(|_| ())
}
pub(crate) async fn planka(config: &Planka) -> Result<Vec<Project>> {
    execute(config, false).await
}
async fn execute(config: &Planka, probe: bool) -> Result<Vec<Project>> {
    let mut client = Client::new(&config.url)?;
    client.private = config.private.clone();
    #[cfg(test)]
    if config.url == "https://fixture.invalid/root/api" {
        client.fixture = Some(tests::Server::default());
    }
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(if probe { 15 } else { 3600 }),
        async {
            client.login(config).await?;
            if probe {
                Ok(Vec::new())
            } else {
                collect(&mut client).await
            }
        },
    )
    .await;
    client.logout().await;
    result.unwrap_or({
        Err(Problem::Request(
            StatusCode::GATEWAY_TIMEOUT,
            14204,
            "Planka timed out.",
        ))
    })
}

fn fields(items: Vec<Field>) -> Result<HashMap<String, Field>> {
    let mut out = HashMap::new();
    for field in items {
        if field.name.as_ref().is_some_and(|s| s.len() > 1024) {
            return Err(invalid());
        }
        out.insert(field.id.clone(), field);
    }
    Ok(out)
}

async fn collect(client: &mut Client) -> Result<Vec<Project>> {
    let source: Projects = client.get(&["api", "projects"], &[]).await?;
    let meta = source.included;
    client.record(
        source.items.len()
            + meta.boards.len()
            + meta.custom_fields.len()
            + meta.base_custom_field_groups.len(),
    )?;
    let mut boards: HashMap<_, Vec<_>> = HashMap::new();
    for board in meta.boards {
        boards
            .entry(board.project_id.clone())
            .or_default()
            .push(board);
    }
    let base = convert::Base {
        fields: fields(meta.custom_fields)?,
        groups: fields(meta.base_custom_field_groups)?,
    };
    let mut projects = vec![Project {
        id: 1,
        title: "Migrated from Planka".into(),
        ..Project::default()
    }];
    for item in source.items {
        let id = projects.len() as i64 + 1;
        projects.push(Project {
            id,
            title: item.name,
            parent: Some(1),
            description: item.description.unwrap_or_default(),
            ..Project::default()
        });
        let mut group = boards.remove(&item.id).unwrap_or_default();
        let multiple = group.len() > 1;
        group.sort_by(|a, b| a.position.total_cmp(&b.position));
        for board in group {
            let result: BoardReply = client.get(&["api", "boards", &board.id], &[]).await?;
            if result.item.id != board.id
                || (!result.item.project_id.is_empty() && result.item.project_id != item.id)
            {
                return Err(invalid());
            }
            if multiple {
                projects.push(Project {
                    id: projects.len() as i64 + 1,
                    parent: Some(id),
                    title: result.item.name,
                    ..Project::default()
                });
            }
            let mut data = result.included;
            data.measure(client)?;
            let mut lists = HashSet::new();
            for list in std::mem::take(&mut data.lists) {
                if list.kind.is_empty() || !lists.insert(list.id.clone()) {
                    return Err(invalid());
                }
                if list.kind == "archive" {
                    archived(client, &mut data, &list.id).await?;
                }
                data.lists.push(list);
            }
            convert::fill(
                client,
                projects.last_mut().ok_or_else(invalid)?,
                data,
                &base,
            )
            .await?;
        }
    }
    Ok(projects)
}
impl Detail {
    fn measure(&self, client: &mut Client) -> Result<()> {
        client.record(
            self.cards.len()
                + self.users.len()
                + self.lists.len()
                + self.labels.len()
                + self.card_labels.len()
                + self.task_lists.len()
                + self.tasks.len()
                + self.attachments.len()
                + self.custom_fields.len()
                + self.custom_field_groups.len()
                + self.custom_field_values.len(),
        )
    }
    fn merge(&mut self, other: Self) {
        self.users.extend(other.users);
        self.card_labels.extend(other.card_labels);
        self.task_lists.extend(other.task_lists);
        self.tasks.extend(other.tasks);
        self.attachments.extend(other.attachments);
        self.custom_fields.extend(other.custom_fields);
        self.custom_field_groups.extend(other.custom_field_groups);
        self.custom_field_values.extend(other.custom_field_values);
    }
}
async fn archived(client: &mut Client, data: &mut Detail, id: &str) -> Result<()> {
    let mut visited = HashSet::new();
    let mut cursor: Option<(String, String)> = None;
    loop {
        let after = cursor.as_ref().map(|(id, at)| {
            [
                ("before[listChangedAt]", at.as_str()),
                ("before[id]", id.as_str()),
            ]
        });
        let page: ListResult = client
            .get(
                &["api", "lists", id, "cards"],
                after.as_ref().map(|v| v.as_slice()).unwrap_or_default(),
            )
            .await?;
        client.record(page.items.len())?;
        page.included.measure(client)?;
        let Some(last) = page.items.last() else {
            return Ok(());
        };
        if !visited.insert(last.id.clone()) {
            return Err(invalid());
        }
        cursor = last.list_changed_at.map(|dt| {
            (
                last.id.clone(),
                dt.to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true),
            )
        });
        data.cards.extend(page.items);
        data.merge(page.included);
        if cursor.is_none() {
            return Ok(());
        }
    }
}

async fn comments(
    client: &mut Client,
    names: &mut HashMap<String, String>,
    card: &str,
) -> Result<Vec<Comment>> {
    let mut visited = HashSet::new();
    let mut before = None::<String>;
    let mut posts = Vec::new();
    loop {
        let query = before.as_ref().map(|id| [("beforeId", id.as_str())]);
        let page: Comments = client
            .get(
                &["api", "cards", card, "comments"],
                query.as_ref().map(|v| v.as_slice()).unwrap_or_default(),
            )
            .await?;
        client.record(page.items.len() + page.included.users.len())?;
        let Some(last) = page.items.last() else {
            break;
        };
        if !visited.insert(last.id.clone()) {
            return Err(invalid());
        }
        before = Some(last.id.clone());
        for user in page.included.users {
            names.insert(user.id, user.name);
        }
        posts.extend(page.items);
    }
    let mut out = Vec::with_capacity(posts.len());
    for post in posts.into_iter().rev() {
        let mut text = String::new();
        if let Some(user) = post.user_id
            && user != client.user
        {
            let name = names
                .get(&user)
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("Unknown user");
            if name.len() > 1024 {
                return Err(invalid());
            }
            text.push_str(&format!("<p><em>{}</em>:</p>\n", escape(name)));
        }
        text.push_str(&markdown(&post.text));
        out.push(Comment {
            text,
            created: post.created_at,
        });
    }
    Ok(out)
}
