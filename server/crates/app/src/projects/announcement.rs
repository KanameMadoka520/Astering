use super::*;
use crate::query::conditional;
use axum::{
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::Deserialize;

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Notice {
    title: String,
    content: String,
    revision: i64,
}

enum Write {
    Replace(Notice),
    Patch(Value),
}

fn conflict() -> Problem {
    Problem::Request(
        StatusCode::CONFLICT,
        20001,
        "The project announcement changed. Reload it before saving your draft.",
    )
}

pub(super) async fn get(db: &mut PgConnection, id: ProjectId) -> Result<Value> {
    let row=sqlx::query("SELECT title,coalesce(content,'') AS content,revision,updated,updated_by_id FROM project_announcements WHERE project_id=$1")
        .bind(id).fetch_optional(db).await?;
    Ok(if let Some(r) = row {
        json!({"project_id":id,"title":r.try_get::<String,_>("title")?,"content":r.try_get::<String,_>("content")?,"revision":r.try_get::<i64,_>("revision")?,"updated":stamp(r.try_get("updated")?),"updated_by_id":r.try_get::<i64,_>("updated_by_id")?})
    } else {
        json!({"project_id":id,"title":"","content":"","revision":0,"updated":stamp(None),"updated_by_id":0})
    })
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<ProjectId>,
    headers: HeaderMap,
) -> Result<Response> {
    let (mut tx, acl) = app.snapshot(&actor).await?;
    let permission = acl.read_one(id)?;
    let mut note = get(&mut tx, id).await?;
    tx.commit().await?;
    note["max_permission"] = permission.into();
    conditional(&headers, app.envelope("ProjectAnnouncementBody", note))
}

fn sanitize(body: String) -> String {
    use std::{
        borrow::Cow,
        collections::{HashMap, HashSet},
    };
    let cells = HashSet::from(["colspan", "rowspan"]);
    ammonia::Builder::new()
        .tags("p br strong em b i u s del blockquote ul ol li h1 h2 h3 h4 h5 h6 pre code a hr sub sup mark table thead tbody tr th td".split_whitespace().collect())
        .generic_attributes(HashSet::new())
        .tag_attributes(HashMap::from([("a",HashSet::from(["href"])),("td",cells.clone()),("th",cells)]))
        .attribute_filter(|_,attribute,value|{
            if matches!(attribute,"colspan"|"rowspan")&&(!(1..=3).contains(&value.len())||value.starts_with('0')||!value.bytes().all(|n|n.is_ascii_digit())){None}
            else{Some(Cow::Borrowed(value))}
        })
        .url_schemes(HashSet::from(["https","http","mailto"])).link_rel(Some("nofollow noopener noreferrer"))
        .clean(&body).to_string()
}

pub(super) async fn put(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<ProjectId>,
    crate::markup::Payload(note): crate::markup::Payload<Notice>,
) -> Result<Json<Value>> {
    update(app, actor, id, Write::Replace(note)).await
}
pub(super) async fn patch(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<ProjectId>,
    crate::markup::Patch(ops): crate::markup::Patch,
) -> Result<Json<Value>> {
    update(app, actor, id, Write::Patch(ops)).await
}

async fn update(
    app: Application,
    actor: SharedActor,
    id: ProjectId,
    payload: Write,
) -> Result<Json<Value>> {
    let mut tx = app.write(&actor, id).await?;
    let old = get(&mut tx, id).await?;
    let notice = match payload {
        Write::Replace(value) => value,
        Write::Patch(ops) => {
            let fields =
                json!({"revision":old["revision"],"title":old["title"],"content":old["content"]});
            let value = crate::partial::scalar(fields, ops).map_err(|e| {
                if matches!(e, Problem::Request(StatusCode::CONFLICT, _, _)) {
                    conflict()
                } else {
                    e
                }
            })?;
            serde_json::from_value(value).map_err(|_| Problem::invalid())?
        }
    };
    let output = replace_in(&mut tx, &actor, id, &old, notice).await?;
    tx.commit().await?;
    app.audit(&actor, Activity::ProjectUpdated(id.0));
    Ok(app.envelope("ProjectAnnouncement", output))
}
pub(super) async fn replace_in(
    db: &mut PgConnection,
    actor: &dyn Subject,
    id: ProjectId,
    old: &Value,
    notice: Notice,
) -> Result<Value> {
    if notice.revision < 0
        || notice.title.chars().count() > 160
        || notice.content.len() > 65536
        || notice.title.contains('\0')
    {
        return Err(Problem::invalid());
    }
    if old["revision"].as_i64() != Some(notice.revision) {
        return Err(conflict());
    }
    let body = tokio::task::spawn_blocking(move || sanitize(notice.content))
        .await
        .map_err(|_| Problem::invalid())?;
    let n=sqlx::query("INSERT INTO project_announcements(project_id,title,content,revision,updated,updated_by_id)
        VALUES($1,$2,$3,1,now(),$4) ON CONFLICT(project_id) DO UPDATE SET title=$2,content=$3,revision=project_announcements.revision+1,
        updated=now(),updated_by_id=$4 WHERE project_announcements.revision=$5")
        .bind(id).bind(notice.title.trim()).bind(body).bind(actor.id()).bind(notice.revision).execute(&mut *db).await?;
    if n.rows_affected() != 1 {
        return Err(conflict());
    }
    sqlx::query("UPDATE projects SET updated=now() WHERE id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    get(db, id).await
}
