//! Restore into newly created, private projects only. Source IDs live in
//! maps scoped to the job. No old project, membership or credential can be
//! referenced by an archive. All records and success state commit together.
use super::sources::{Project, Task};
use crate::{
    Application, Problem, Result,
    access::{AccountActor, Subject, TaskId},
    drive::import::Batch,
};
use sqlx::PgConnection;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
mod rows;
mod validate;
mod views;
type TaskKey = (i64, i64);
type LabelKey = (String, String);

pub(super) async fn write(
    app: &Application,
    actor: &AccountActor,
    projects: Vec<Project>,
    run: i64,
    extra: super::extras::Extras,
    archive: bool,
) -> Result<()> {
    // Sanitize long documents and stage files before acquiring database
    // locks. A second session check below guards against lost authority.
    if projects.is_empty() && extra.is_empty() {
        return Err(Problem::invalid());
    }
    let limits = app.0.migrations.limits;
    let mut projects =
        tokio::task::spawn_blocking(move || validate::prepare(projects, limits.items))
            .await
            .map_err(|_| Problem::invalid())??;
    let batch = Batch::stage(app, &mut projects).await?;
    let mut tx = actor.begin(app).await?;
    crate::projects::edit::reserve_import_codes(&mut tx, &projects).await?;
    let mut keys = super::extras::Keys::default();
    let mut tasks = HashMap::new();
    let mut links = Vec::new();
    let mut labels = HashMap::new();
    let mut layouts = Vec::new();
    let (mut project_keys, mut reserved) = if archive {
        (
            rows::reserve_projects(&mut tx, &projects).await?,
            rows::reserve_ids(&mut tx, &projects).await?,
        )
    } else {
        (HashMap::new(), HashMap::new())
    };
    for mut project in projects {
        let parent = project
            .parent
            .map(|k| {
                keys.projects
                    .get(&k)
                    .map(|p| p.0)
                    .ok_or_else(Problem::invalid)
            })
            .transpose()?;
        let reserved_project = project_keys.remove(&project.id);
        let p =
            crate::projects::edit::imported(&mut tx, actor, &mut project, parent, reserved_project)
                .await?;
        keys.projects.insert(project.id, p);
        batch.background(&mut tx, actor.id(), project.id, p).await?;
        let lanes = if project.has_views() {
            None
        } else {
            Some(rows::lanes(&mut tx, actor.id(), p, &project.buckets).await?)
        };
        let ids = rows::create(
            &mut tx,
            actor.id(),
            p,
            &project.tasks,
            lanes.as_ref(),
            reserved.remove(&project.id),
        )
        .await?;
        if let Some(layout) = project.layout.take() {
            let cards = project
                .tasks
                .iter()
                .zip(&ids)
                .map(|(t, &key)| (t.id, key, t.done))
                .collect();
            layouts.push((p, layout, cards));
        }
        let mut pairs = Vec::new();
        for (t, id) in project.tasks.iter_mut().zip(ids) {
            let key = (project.id, t.id);
            tasks.insert(key, id);
            keys.tasks
                .entry(t.id)
                .and_modify(|previous| *previous = 0)
                .or_insert(id);
            if let Some(parent) = t.parent {
                links.push((
                    id,
                    (t.parent_project.unwrap_or(project.id), parent),
                    "parenttask",
                ));
            }
            links.extend(t.relations.iter().map(|edge| (id, edge.target, edge.kind)));
            for tag in std::mem::take(&mut t.labels) {
                let label = label_id(&mut tx, actor, &mut labels, (tag.title, tag.color)).await?;
                if let Some(old) = tag.id
                    && let Some(previous) = keys.labels.insert(old, label)
                    && previous != label
                {
                    return Err(Problem::invalid());
                }
                pairs.push((id, label));
            }
            if !t.comments.is_empty() || t.description.contains("<img") || batch.contains(key) {
                let media = batch.attach(&mut tx, actor.id(), key, TaskId(id)).await?;
                rows::rewrite(&mut tx, app, actor.id(), t, id, media).await?;
            }
        }
        if !pairs.is_empty() {
            let (task, tag): (Vec<i64>, Vec<i64>) = pairs.into_iter().unzip();
            sqlx::query("INSERT INTO label_tasks(task_id,label_id,created) SELECT DISTINCT tid,lid,now() FROM unnest($1::bigint[],$2::bigint[]) AS t(tid,lid)")
                .bind(task).bind(tag).execute(&mut *tx).await?;
        }
    }
    // Filters may refer to a task, project or label created later in the ZIP.
    for (p, layout, cards) in layouts {
        views::restore(&mut tx, actor.id(), p, layout, cards, &keys).await?;
    }
    // Both endpoints are private, new and still invisible to other sessions.
    // The complete graph was checked for cycles before writing any rows.
    if !links.is_empty() {
        let mut edges = BTreeSet::new();
        for (start, key, kind) in links {
            let end = *tasks.get(&key).ok_or_else(Problem::invalid)?;
            edges.insert((start, end, kind));
            edges.insert((end, start, crate::tasks::relations::inverse(kind)?));
        }
        let mut origins = Vec::with_capacity(edges.len());
        let mut targets = Vec::with_capacity(edges.len());
        let mut kinds = Vec::with_capacity(edges.len());
        for (start, end, kind) in edges {
            origins.push(start);
            targets.push(end);
            kinds.push(kind);
        }
        sqlx::query(
            "INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
            SELECT lhs,rhs,kind,$4::bigint,now()
            FROM unnest($1::bigint[],$2::bigint[],$3::text[]) AS edges(lhs,rhs,kind)",
        )
        .bind(origins)
        .bind(targets)
        .bind(kinds)
        .bind(actor.id())
        .execute(&mut *tx)
        .await?;
    }
    extra.save(&mut tx, app, actor, &keys).await?;
    if archive {
        limits.storage(&mut tx, actor.id(), 0).await?;
    }
    actor.revalidate(&mut tx).await?;
    super::complete(&mut tx, actor.id(), run).await?;
    batch.commit(tx).await?;
    Ok(())
}

async fn label_id(
    db: &mut PgConnection,
    actor: &AccountActor,
    labels: &mut HashMap<LabelKey, i64>,
    key: LabelKey,
) -> Result<i64> {
    if let Some(id) = labels.get(&key) {
        return Ok(*id);
    }
    let id = if let Some(existing) = sqlx::query_scalar(
        "SELECT id FROM labels WHERE created_by_id=$1 AND title=$2
        AND lower(ltrim(coalesce(hex_color,''),'#'))=$3 ORDER BY id LIMIT 1 FOR SHARE",
    )
    .bind(actor.id())
    .bind(&key.0)
    .bind(&key.1)
    .fetch_optional(&mut *db)
    .await?
    {
        existing
    } else {
        let item = crate::tasks::labels::new_in(
            db,
            actor,
            &serde_json::json!({"title":key.0,"hex_color":key.1}),
        )
        .await?;
        item["id"].as_i64().ok_or_else(Problem::invalid)?
    };
    labels.insert(key, id);
    Ok(id)
}

#[cfg(test)]
mod tests;
