//! Compute the *complete* actor-bound review before pagination. No access,
//! account or comment data can be resurrected by applying a reviewed plan.
use super::*;
use futures_util::TryStreamExt;
use serde_json::Map;

#[derive(Serialize)]
pub(super) struct Change {
    kind: String,
    entity_id: String,
    title: String,
    operation: &'static str,
    fields: Vec<String>,
}
#[derive(Serialize)]
pub(super) struct Conflict {
    pub code: &'static str,
    kind: String,
    entity_id: String,
    message: &'static str,
}
impl Conflict {
    fn new(code: &'static str, kind: &str, id: impl ToString, message: &'static str) -> Self {
        Self {
            code,
            kind: kind.into(),
            entity_id: id.to_string(),
            message,
        }
    }
}
/// .81's preview signature uses these exact Go field names, in this order.
#[derive(Serialize)]
struct Plan<'a> {
    #[serde(rename = "ProjectID")]
    project: i64,
    #[serde(rename = "VersionID")]
    version: i64,
    #[serde(rename = "ActorID")]
    actor: i64,
    #[serde(rename = "CurrentHash")]
    current: &'a str,
    #[serde(rename = "TargetHash")]
    target: &'a str,
    #[serde(rename = "Changes")]
    changes: &'a [Change],
    #[serde(rename = "Conflicts")]
    conflicts: &'a [Conflict],
}
pub(super) struct Review {
    pub source: Value,
    pub current: Snapshot,
    pub target: Snapshot,
    pub hash: String,
    pub kept: BTreeSet<i64>,
    pub conflicts: Vec<Conflict>,
    changes: Vec<Change>,
    pub(super) preserved: Value,
    pub(super) summary: Value,
}

fn fields(before: Option<&Entry>, after: Option<&Entry>) -> Result<Vec<String>> {
    let object = |e: Option<&Entry>| -> Result<Map<String, Value>> {
        e.map(|e| serde_json::from_slice(&e.raw).map_err(|_| CORRUPT))
            .unwrap_or_else(|| Ok(Map::new()))
    };
    let (a, b) = (object(before)?, object(after)?);
    let keys: BTreeSet<_> = a.keys().chain(b.keys()).collect();
    Ok(keys
        .into_iter()
        .filter(|k| a.get(*k) != b.get(*k))
        .cloned()
        .collect())
}
fn diff(
    current: &Snapshot,
    target: &Snapshot,
    kept: &BTreeSet<i64>,
) -> Result<(Vec<Change>, Value)> {
    let keys: BTreeSet<_> = current
        .entries
        .keys()
        .chain(target.entries.keys())
        .collect();
    let mut changes = Vec::new();
    let mut counts = BTreeMap::new();
    for action in ["added", "updated", "removed"] {
        for family in ["tasks", "views", "buckets", "attachments"] {
            counts.insert(format!("{action}_{family}"), 0);
        }
    }
    let mut project_changed = false;
    for key in keys {
        let (a, b) = (current.entries.get(key), target.entries.get(key));
        let (e, operation, prefix) = match (a, b) {
            (Some(x), Some(y)) if x.hash == y.hash => continue,
            (Some(_), Some(y)) => (y, "update", "updated"),
            (Some(x), None) if x.kind == "attachment" && kept.contains(&x.number()?) => continue,
            (Some(x), None) => (x, "remove", "removed"),
            (None, Some(y)) => (y, "add", "added"),
            (None, None) => return Err(CORRUPT),
        };
        if let Some(count) = counts.get_mut(&format!("{prefix}_{}s", e.kind)) {
            *count += 1;
        }
        project_changed |= matches!(e.kind.as_str(), "announcement" | "project");
        changes.push(Change {
            kind: e.kind.clone(),
            entity_id: e.id.clone(),
            title: e.title.clone(),
            operation,
            fields: fields(a, b)?,
        });
    }
    let mut summary = json!(counts);
    summary["project_changed"] = project_changed.into();
    Ok((changes, summary))
}

// Drive the lookup from matching comments. Immediately after a bulk import
// PostgreSQL may still estimate a single task here and otherwise restart an
// array index scan over the entire target for each task in the project.
// Check current project membership by primary key, including archived tasks.
const IMAGE_COMMENTS: &str = "SELECT c.task_id,c.comment FROM task_comments c
    WHERE c.task_id=ANY($2) AND c.comment ILIKE '%<img%'
    AND (SELECT project_id FROM tasks t WHERE t.id=c.task_id)=$1";

async fn retained(
    app: &Application,
    db: &mut PgConnection,
    target: &Snapshot,
) -> Result<BTreeSet<i64>> {
    let ids: Vec<i64> = target.tasks.iter().copied().collect();
    let mut refs = BTreeSet::new();
    let mut rows = sqlx::query_as::<_, (i64, String)>(IMAGE_COMMENTS)
        .bind(target.project)
        .bind(&ids)
        .fetch(&mut *db);
    while let Some((id, body)) = rows.try_next().await? {
        history::rewrite(&app.0.drive, &body, |task, attachment| {
            if id == task {
                refs.insert((id, attachment));
            }
            None
        })?;
    }
    drop(rows);
    if refs.is_empty() {
        return Ok(BTreeSet::new());
    }
    let (task_ids, attachment_ids): (Vec<_>, Vec<_>) = refs.into_iter().unzip();
    let attached = sqlx::query_scalar(
        "SELECT a.id FROM task_attachments a JOIN unnest($1::bigint[],$2::bigint[])
        AS r(task,id) ON r.task=a.task_id AND r.id=a.id",
    )
    .bind(task_ids)
    .bind(attachment_ids)
    .fetch_all(db)
    .await?;
    Ok(attached.into_iter().collect())
}
async fn facts(
    db: &mut PgConnection,
    current: &Snapshot,
    target: &Snapshot,
    kept: &BTreeSet<i64>,
) -> Result<Value> {
    let ids: Vec<i64> = target.tasks.union(&current.tasks).copied().collect();
    let mut data:Value=sqlx::query_scalar("WITH allowed AS MATERIALIZED(SELECT id FROM tasks WHERE project_id=$1 AND id=ANY($2))
        SELECT json_build_object('permissions',true,
        'comments',(SELECT count(*) FROM task_comments WHERE task_id IN (SELECT id FROM allowed)),
        'checkins',(SELECT count(*) FROM task_routine_checkins WHERE task_id IN (SELECT id FROM allowed)),
        'progress',(SELECT count(*) FROM task_routine_progress WHERE task_id IN (SELECT id FROM allowed)),
        'time_entries',(SELECT count(*) FROM time_entries WHERE task_id IN (SELECT id FROM allowed)))")
        .bind(target.project).bind(ids).fetch_one(db).await?;
    data["comment_attachments"] = json!(
        kept.iter()
            .filter(|n| !target.entries.contains_key(&format!("attachment/{n}")))
            .count()
    );
    Ok(data)
}

async fn resources(
    db: &mut PgConnection,
    target: &Snapshot,
    archived: bool,
    write: bool,
    errors: &mut Vec<Conflict>,
) -> Result<()> {
    let p = target.project;
    if archived {
        errors.push(Conflict::new(
            "project_version_archived",
            "project",
            p,
            "Unarchive this project before restoring its content.",
        ));
    }
    let project = target.project_data()?;
    let code = project["identifier"].as_str().ok_or(CORRUPT)?;
    if !code.is_empty() {
        if write {
            sqlx::query("SELECT pg_advisory_xact_lock(153,hashtext($1))")
                .bind(code)
                .execute(&mut *db)
                .await?;
        }
        let taken: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM projects WHERE identifier=$1 AND id<>$2)",
        )
        .bind(code)
        .bind(p)
        .fetch_one(&mut *db)
        .await?;
        if taken {
            errors.push(Conflict::new("project_version_identifier_unavailable","project",p,"The saved project identifier is currently in use; restoring will not modify another project."));
        }
    }
    // Never select titles, content or assignments of an object that moved away.
    let buckets = sqlx::query_as::<_, (i64, i64, Option<i64>)>(
        "SELECT b.id,b.project_view_id,v.project_id FROM buckets b LEFT JOIN project_views v
        ON v.id=b.project_view_id WHERE b.id=ANY($1)",
    )
    .bind(target.ids("bucket")?)
    .fetch_all(&mut *db)
    .await?;
    let buckets: BTreeMap<_, _> = buckets.into_iter().map(|(b, v, p)| (b, (v, p))).collect();
    for entry in target.kinds("bucket") {
        if let Some((view, project)) = buckets.get(&entry.number()?) {
            let available = match project {
                Some(project) => *project == p,
                None => {
                    entry.value()?["project_view_id"] == *view
                        && target.entries.contains_key(&format!("view/{view}"))
                }
            };
            if !available {
                errors.push(Conflict::new(
                    "project_version_bucket_moved",
                    "bucket",
                    &entry.id,
                    "A saved bucket identity now belongs to another project.",
                ));
            }
        }
    }
    for (name, stmt, code, message) in [
        (
            "view",
            "SELECT id FROM project_views WHERE id=ANY($1) AND project_id<>$2",
            "project_version_view_moved",
            "A saved view identity now belongs to another project.",
        ),
        (
            "task",
            "SELECT id FROM tasks WHERE id=ANY($1) AND project_id<>$2",
            "project_version_task_moved",
            "A saved task now belongs to another project; it will not be moved or exposed by this restore.",
        ),
    ] {
        let mut ids = sqlx::query_scalar::<_, i64>(stmt)
            .bind(target.ids(name)?)
            .bind(p)
            .fetch_all(&mut *db)
            .await?;
        ids.sort_by_cached_key(i64::to_string);
        errors.extend(
            ids.into_iter()
                .map(|id| Conflict::new(code, name, id, message)),
        );
    }
    Ok(())
}
async fn links(
    db: &mut PgConnection,
    target: &Snapshot,
    uid: i64,
    write: bool,
    errors: &mut Vec<Conflict>,
) -> Result<()> {
    let p = target.project;
    let refs = |kind: &str| {
        target
            .kinds(kind)
            .map(|e| {
                e.id.split_once(':')
                    .and_then(|(_, id)| snapshot::positive(id))
                    .ok_or(CORRUPT)
            })
            .collect::<Result<BTreeSet<_>>>()
    };
    let users: Vec<_> = refs("assignee")?.into_iter().collect();
    let labels: Vec<_> = refs("label")?.into_iter().collect();
    if write {
        sqlx::query("SELECT id FROM users WHERE id=ANY($1) OR id IN(SELECT bot_owner_id FROM users WHERE id=ANY($1)) ORDER BY id FOR SHARE")
            .bind(&users).execute(&mut *db).await?;
        sqlx::query("SELECT id FROM labels WHERE id=ANY($1) ORDER BY id FOR SHARE")
            .bind(&labels)
            .execute(&mut *db)
            .await?;
    }
    let active:BTreeSet<i64>=sqlx::query_scalar("WITH path AS(SELECT ancestor_id AS project_id FROM project_ancestors WHERE project_id=$1),
        allowed AS(SELECT owner_id AS uid FROM projects p JOIN path a ON p.id=a.project_id
        UNION SELECT user_id FROM users_projects JOIN path USING(project_id) WHERE permission BETWEEN 0 AND 2
        UNION SELECT m.user_id FROM team_projects t JOIN path USING(project_id) JOIN team_members m USING(team_id)
             WHERE t.permission BETWEEN 0 AND 2)
        SELECT u.id FROM users u JOIN allowed a ON a.uid=u.id LEFT JOIN users parent ON parent.id=u.bot_owner_id
        WHERE u.id=ANY($2) AND u.status=0 AND (coalesce(u.bot_owner_id,0)=0 OR (parent.status=0 AND coalesce(parent.bot_owner_id,0)=0))")
        .bind(p).bind(&users).fetch_all(&mut *db).await?.into_iter().collect();
    for row in target.kinds("assignee") {
        let id = row.value()?["other_id"].as_i64().ok_or(CORRUPT)?;
        if !active.contains(&id) {
            errors.push(Conflict::new("project_version_assignee_unavailable","assignee",&row.id,
            "A saved assignee no longer has access; restoring never restores member permissions."));
        }
    }
    let visible:BTreeMap<i64,bool>=sqlx::query_as("SELECT l.id,(l.created_by_id=$1 OR coalesce(u.bot_owner_id,0)=$1 OR EXISTS(
        SELECT FROM label_tasks a JOIN tasks t ON t.id=a.task_id WHERE a.label_id=l.id AND t.project_id=$2 AND t.deleted_at IS NULL))
        FROM labels l LEFT JOIN users u ON u.id=l.created_by_id WHERE l.id=ANY($3)")
        .bind(uid).bind(p).bind(&labels).fetch_all(db).await?.into_iter().collect();
    for row in target.kinds("label") {
        let id = row.value()?["other_id"].as_i64().ok_or(CORRUPT)?;
        match visible.get(&id) {
            None => errors.push(Conflict::new(
                "project_version_label_missing",
                "label",
                &row.id,
                "A saved label no longer exists; restoring never recreates external resources.",
            )),
            Some(false) => errors.push(Conflict::new(
                "project_version_label_unavailable",
                "label",
                &row.id,
                "A saved label is no longer available in this project or owned by this account.",
            )),
            Some(true) => {}
        }
    }
    Ok(())
}
pub(super) async fn review(
    app: &Application,
    db: &mut PgConnection,
    p: i64,
    v: i64,
    uid: i64,
    archived: bool,
    write: bool,
) -> Result<Review> {
    let source = store::metadata(db, p, v).await?;
    let current = snapshot::capture(db, p, None).await?;
    let target = snapshot::load(db, p, v, expected(&source)?, None).await?;
    let kept = retained(app, db, &target).await?;
    let (changes, summary) = diff(&current, &target, &kept)?;
    let mut conflicts = vec![];
    resources(db, &target, archived, write, &mut conflicts).await?;
    let files: Vec<i64> = target.files.iter().copied().collect();
    let present = history::inspect(db, app, &files, write).await?;
    for id in files {
        if !present.contains_key(&id) {
            conflicts.push(Conflict::new(
                "project_version_file_missing",
                "attachment",
                id,
                "A saved original file is not readable from storage.",
            ));
        }
    }
    links(db, &target, uid, write, &mut conflicts).await?;
    let preserved = facts(db, &current, &target, &kept).await?;
    let hash = snapshot::digest(&codec::encode(&Plan {
        project: p,
        version: v,
        actor: uid,
        current: &current.hash,
        target: &target.hash,
        changes: &changes,
        conflicts: &conflicts,
    })?);
    Ok(Review {
        source,
        current,
        target,
        hash,
        kept,
        conflicts,
        changes,
        preserved,
        summary,
    })
}

pub(super) async fn get_preview(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath((p, v)): VersionPath<(i64, i64)>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = pagination(q.as_deref(), 50)?;
    let _slot = slot().await?;
    let (mut tx, archived, level) = begin(&app, &actor, p, 0).await?;
    let review = review(&app, &mut tx, p, v, actor.id(), archived, false).await?;
    tx.commit().await?;
    let n = review.changes.len() as i64;
    let changes = review
        .changes
        .into_iter()
        .skip(page.offset as usize)
        .take(page.size as usize)
        .collect::<Vec<_>>();
    Ok(app.envelope("ProjectVersionPreview",json!({
        "project_id":p,"target_version_id":v,"current_hash":review.current.hash,"target_hash":review.target.hash,
        "plan_hash":review.hash,"can_restore":level==2&&review.conflicts.is_empty(),
        "conflicts":review.conflicts,"summary":review.summary,"preserved":review.preserved,
        "changes":{"items":changes,"page":page.number,"per_page":page.size,"total":n,"total_pages":(n+page.size-1)/page.size}
    })))
}
