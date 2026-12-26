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
    initial_buckets(db, board, uid, at).await
}

pub async fn initial_buckets(
    db: &mut PgConnection,
    board: i64,
    uid: i64,
    at: NaiveDateTime,
) -> Result<(), sqlx::Error> {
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

// Match .81 project_access.go. A closer grant wins except that inherited
// administration is sticky. A malformed grant must never confer access.
pub const GRANTS: &str = r#"
WITH direct_grants AS (
 SELECT project_id, MAX(permission) AS permission FROM (
    SELECT id AS project_id,2::bigint AS permission FROM projects WHERE owner_id=$1
    UNION ALL SELECT project_id,permission FROM users_projects WHERE user_id=$1
    UNION ALL SELECT tp.project_id,tp.permission FROM team_members tm
        JOIN team_projects tp USING(team_id) WHERE tm.user_id=$1
 ) all_grants GROUP BY project_id
), ranked AS (
 SELECT pa.project_id,g.permission,
        ROW_NUMBER() OVER (PARTITION BY pa.project_id ORDER BY pa.depth) AS nearest
 FROM direct_grants g JOIN project_ancestors pa ON pa.ancestor_id=g.project_id
)
SELECT project_id,
 CASE WHEN MAX(permission)=2 THEN 2 ELSE MAX(CASE WHEN nearest=1 THEN permission END) END
FROM ranked GROUP BY project_id"#;
