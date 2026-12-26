#![forbid(unsafe_code)]
use chrono::NaiveDateTime;
use serde_json::Value;
use sqlx::PgConnection;

/// For new projects or private saved filters, after authorization and within
/// the caller's provisioning transaction. Existing tasks require backfilling.
pub async fn initial_views(
    db: &mut PgConnection,
    id: i64,
    uid: i64,
    list_filter: Option<Value>,
    at: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    let board:i64=sqlx::query_scalar(
            "WITH views AS (
                INSERT INTO project_views(project_id,view_kind,title,filter,position,
                    bucket_configuration_mode,bucket_configuration,default_bucket_id,done_bucket_id,created,updated)
                VALUES ($1,0,'List',$2,100,0,'null',0,0,$3,$3),($1,1,'Gantt',NULL,200,0,'null',0,0,$3,$3),
                       ($1,2,'Table',NULL,300,0,'null',0,0,$3,$3),($1,3,'Kanban',NULL,400,1,'null',0,0,$3,$3)
                RETURNING id,view_kind)
             SELECT id FROM views WHERE view_kind=3")
            .bind(id).bind(list_filter).bind(at).fetch_one(&mut *db).await?;
    sqlx::query(
        "WITH lanes AS (
                INSERT INTO buckets(project_view_id,title,position,created_by_id,created,updated)
                VALUES ($1,'To-Do',100,$2,$3,$3),($1,'Doing',200,$2,$3,$3),($1,'Done',300,$2,$3,$3)
                RETURNING id,position)
             UPDATE project_views SET default_bucket_id=(SELECT id FROM lanes WHERE position=100),
                    done_bucket_id=(SELECT id FROM lanes WHERE position=300) WHERE id=$1",
    )
    .bind(board)
    .bind(uid)
    .bind(at)
    .execute(&mut *db)
    .await?;
    Ok(())
}
