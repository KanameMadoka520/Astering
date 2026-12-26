//! Changes to a task and the notifications they produce use one transaction.
//! Nothing here sends HTTP requests, opens SMTP connections or spawns jobs.
use super::*;
use crate::access::{ProjectId, TaskId};
use lol_html::{Settings, element, rewrite_str};
use std::collections::BTreeSet;

const PERSIST: &str = concat!(include_str!("audience.sql"), include_str!("persist.sql"));

#[derive(Default)]
struct Delivery<'a> {
    action: &'static str,
    comment: i64,
    assignees: &'a [i64],
    names: Vec<String>,
    quotes: Vec<i64>,
}
impl Delivery<'_> {
    async fn save(
        &self,
        db: &mut PgConnection,
        actor: &dyn Subject,
        project: ProjectId,
        task: TaskId,
    ) -> Result<()> {
        sqlx::query(PERSIST)
            .bind(task)
            .bind(project)
            .bind(actor.id())
            .bind(self.action)
            .bind(&self.names)
            .bind(&self.quotes)
            .bind(self.comment)
            .bind(self.assignees)
            .execute(db)
            .await?;
        Ok(())
    }
}

fn references(html: &str, quoted: bool) -> Result<(Vec<String>, Vec<i64>)> {
    let mut names = BTreeSet::new();
    let mut quotes = BTreeSet::new();
    rewrite_str(
        html,
        Settings {
            element_content_handlers: vec![
                element!("mention-user[data-id]", |el| {
                    if let Some(name) = el.get_attribute("data-id").filter(|s| {
                        !s.is_empty() && s.len() <= 1000 && !s.contains(char::is_control)
                    }) {
                        names.insert(name);
                    }
                    Ok(())
                }),
                element!("blockquote[data-comment-id]", |el| {
                    if quoted
                        && let Some(id) = el
                            .get_attribute("data-comment-id")
                            .and_then(|s| s.trim().parse::<i64>().ok())
                            .filter(|id| *id > 0)
                    {
                        quotes.insert(id);
                    }
                    Ok(())
                }),
            ],
            ..Settings::default()
        },
    )
    .map_err(|_| Problem::invalid())?;
    Ok((names.into_iter().collect(), quotes.into_iter().collect()))
}

async fn extract(text: &str, quoted: bool) -> Result<(Vec<String>, Vec<i64>)> {
    if !text.contains("mention-user") && !(quoted && text.contains("data-comment-id")) {
        return Ok((Vec::new(), Vec::new()));
    }
    let html = text.to_owned();
    tokio::task::spawn_blocking(move || references(&html, quoted))
        .await
        .map_err(|_| Problem::invalid())?
}
pub(crate) async fn described(
    db: &mut PgConnection,
    actor: &dyn Subject,
    project: ProjectId,
    task: TaskId,
    text: &str,
    created: bool,
) -> Result<()> {
    let (names, _) = extract(text, false).await?;
    if !created && names.is_empty() {
        return Ok(());
    }
    Delivery {
        action: if created { "created" } else { "description" },
        names,
        ..Delivery::default()
    }
    .save(db, actor, project, task)
    .await
}
pub(crate) async fn comment(
    db: &mut PgConnection,
    actor: &dyn Subject,
    project: ProjectId,
    task: TaskId,
    cid: i64,
    text: &str,
    edited: bool,
) -> Result<()> {
    let (names, quotes) = extract(text, !edited).await?;
    if edited && names.is_empty() {
        return Ok(());
    }
    Delivery {
        action: if edited { "edit" } else { "comment" },
        names,
        quotes,
        comment: cid,
        ..Delivery::default()
    }
    .save(db, actor, project, task)
    .await
}
pub(crate) async fn assigned(
    db: &mut PgConnection,
    actor: &dyn Subject,
    project: ProjectId,
    task: TaskId,
    users: &[i64],
) -> Result<()> {
    Delivery {
        action: "assigned",
        assignees: users,
        ..Delivery::default()
    }
    .save(db, actor, project, task)
    .await
}
pub(crate) async fn deleted(
    db: &mut PgConnection,
    actor: &dyn Subject,
    project: ProjectId,
    task: TaskId,
) -> Result<()> {
    Delivery {
        action: "deleted",
        ..Delivery::default()
    }
    .save(db, actor, project, task)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_structured_mentions_and_same_comment_references() {
        let html = r#"<p>@plain <mention-user data-id="name"></mention-user><mention-user data-id="name" />
        <blockquote data-comment-id=" 99 "></blockquote><blockquote data-comment-id="-2"></blockquote></p>"#;
        assert_eq!(
            references(html, true).unwrap(),
            (vec!["name".to_owned()], vec![99])
        );
        assert!(references(html, false).unwrap().1.is_empty());
    }
}
