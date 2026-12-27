//! Unsplash search, first-party image proxy and project background assignment.
use super::*;
use crate::object::NamedJson;
use axum::{body::Bytes, response::IntoResponse, routing::put};
use sha2::{Digest, Sha256};
mod photos;
mod source;
pub(super) use photos::Provider;
use photos::{Kind, Photo};
#[cfg(test)]
mod tests;

pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route("/backgrounds/unsplash/search", get(search))
        .route("/backgrounds/unsplash/images/{image}", get(image))
        .route("/backgrounds/unsplash/images/{image}/thumb", get(thumb))
        .route("/projects/{project}/backgrounds/unsplash", put(choose))
}
fn provider(app: &Application) -> Result<&Provider> {
    app.0.drive.unsplash.as_ref().ok_or(source::NOT_FOUND)
}
#[derive(Deserialize)]
struct Search {
    #[serde(default)]
    q: String,
    page: Option<i64>,
}

async fn recheck(app: &Application, actor: &Actor) -> Result<()> {
    app.0
        .auth
        .begin_authorized(&actor.0)
        .await?
        .commit()
        .await?;
    Ok(())
}
async fn search(
    State(app): State<Application>,
    actor: Actor,
    Query(query): Query<Search>,
) -> Result<Response> {
    let page = query.page.unwrap_or(1);
    let list = provider(&app)?.search(&query.q, page).await?;
    recheck(&app, &actor).await?;
    let count = list.items.len();
    let items: Vec<_> = list.items.iter().map(Photo::response).collect();
    // Legacy envelopes describe this page alone, including total_pages.
    let mut res=app.envelope("PaginatedImage",json!({"items":items,"page":page,"per_page":count,"total":count,"total_pages":usize::from(count>0)})).into_response();
    res.headers_mut().insert(
        "x-astering-has-next",
        HeaderValue::from_static(if list.more { "1" } else { "0" }),
    );
    Ok(res)
}

async fn image(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    proxy(&app, &actor, &id, headers, Kind::Image).await
}
async fn thumb(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    proxy(&app, &actor, &id, headers, Kind::Thumbnail).await
}
async fn proxy(
    app: &Application,
    actor: &Actor,
    id: &str,
    headers: HeaderMap,
    kind: Kind,
) -> Result<Response> {
    let service = provider(app)?;
    let photo = service.lookup(id, false).await?;
    let limit = if matches!(kind, Kind::Thumbnail) {
        2 * MIB
    } else {
        32 * MIB
    };
    let body = service.jpeg(&photo, kind, limit).await?;
    recheck(app, actor).await?;
    service.viewed(id);
    let tag = format!("{:x}", Sha256::digest(body.as_ref()));
    Ok(blob::image_response(
        &headers,
        &tag,
        "image/jpg",
        Bytes::from_owner(body).into_response(),
    ))
}

// Trust only the submitted photo identifier. All attribution, image URLs and
// placeholder metadata are re-resolved by the provider on the server.
#[derive(Deserialize)]
struct Selection {
    id: String,
}
async fn choose(
    State(app): State<Application>,
    actor: Actor,
    Path(project): Path<ProjectId>,
    headers: HeaderMap,
    NamedJson(input): NamedJson<Selection>,
) -> Result<Response> {
    let store = &app.0.drive;
    let service = provider(&app)?;
    let mut tx = app.write(&actor, project).await?;
    store.check_background(&mut tx, project, &headers).await?;
    tx.commit().await?;
    // No checked-out database connection or project lock during HTTP or JPEG decoding.
    let photo = service.lookup(&input.id, true).await?;
    let notice = photo.download.clone().ok_or(source::UPSTREAM)?;
    let _slot = store
        .upload_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| BUSY)?;
    let id = sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('files','id'))")
        .fetch_one(&app.0.pool)
        .await?;
    let mut pending = blob::Pending::create(store, id).await?;
    let size = {
        let data = service.jpeg(&photo, Kind::Background, store.limit).await?;
        pending.write(data.as_ref()).await?;
        pending.sync().await?;
        data.as_ref().len() as i64
    };
    let file = File {
        id,
        name: format!("unsplash-{}.jpg", photo.id),
        mime: "image/jpeg".into(),
        size,
        created: Some(Utc::now().naive_utc()),
    };
    images::validate_pending(store, &file).await?;
    pending.publish(store).await?;
    service.gateway.get(notice, 0).await?;
    let mut tx = app.write(&actor, project).await?;
    store.check_background(&mut tx, project, &headers).await?;
    sqlx::query(
        "INSERT INTO files(id,name,mime,size,created,created_by_id) VALUES($1,$2,$3,$4,$5,$6)",
    )
    .bind(id)
    .bind(file.name)
    .bind(file.mime)
    .bind(size)
    .bind(file.created)
    .bind(actor.id())
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO unsplash_photos(file_id,unsplash_id,author,author_name) VALUES($1,$2,$3,$4)",
    )
    .bind(id)
    .bind(&photo.id)
    .bind(&photo.author)
    .bind(&photo.author_name)
    .execute(&mut *tx)
    .await?;
    let released = background::set(&mut tx, project, id, &photo.blur).await?;
    blob::commit_files(tx, || pending.commit()).await?;
    reap_attachments(&app, &released).await;
    crate::projects::background_response(&app, &actor, project).await
}
