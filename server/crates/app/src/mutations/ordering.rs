use super::*;
use crate::object::NamedJson;
mod list_order;

async fn renumber(conn: &mut PgConnection, v: ViewId) -> Result<()> {
    sqlx::query(
        "WITH ranked AS (SELECT task_id,row_number() OVER (ORDER BY position,task_id) AS n
         FROM task_positions WHERE project_view_id=$1)
         UPDATE task_positions p SET position=r.n*65536.0 FROM ranked r
         WHERE p.task_id=r.task_id AND p.project_view_id=$1",
    )
    .bind(v)
    .execute(conn)
    .await?;
    Ok(())
}

/// Distribute one batch across the free prefix of each view. Creating k
/// items in order must not reverse them or halve the spacing k times.
pub(super) async fn prepend(
    conn: &mut PgConnection,
    p: ProjectId,
    ids: &[i64],
    first: i64,
) -> Result<Vec<Vec<Value>>> {
    let rows = sqlx::query_as::<_, (ViewId, Option<f64>)>(
        "SELECT v.id,(SELECT min(position) FROM task_positions WHERE project_view_id=v.id)
         FROM project_views v WHERE v.project_id=$1 ORDER BY v.id",
    )
    .bind(p)
    .fetch_all(&mut *conn)
    .await?;
    let count = (ids.len() + 1) as f64;
    let mut out = vec![Vec::with_capacity(rows.len()); ids.len()];
    for (view, lowest) in rows {
        let (step, start) = match lowest {
            None => (65536., first),
            Some(low) if low.is_finite() && low / count >= 0.01 => (low / count, 1),
            _ => {
                renumber(conn, view).await?;
                (65536. / count, 1)
            }
        };
        let mut positions = Vec::with_capacity(ids.len());
        for (i, &id) in ids.iter().enumerate() {
            let pos = (start + i as i64) as f64 * step;
            positions.push(pos);
            out[i].push(json!({"task_id":id,"project_view_id":view,"position":pos}));
        }
        sqlx::query(
            "INSERT INTO task_positions(task_id,project_view_id,position)
        SELECT id,$1,pos FROM unnest($2::bigint[],$3::float8[]) AS row(id,pos)",
        )
        .bind(view)
        .bind(ids)
        .bind(positions)
        .execute(&mut *conn)
        .await?;
    }
    Ok(out)
}

#[derive(Deserialize)]
pub struct Position {
    project_view_id: ViewId,
    position: Option<f64>,
}
pub async fn position(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    headers: axum::http::HeaderMap,
    NamedJson(raw): NamedJson<Value>,
) -> Result<Json<Value>> {
    if raw.as_object().is_none_or(|fields| {
        fields.keys().any(|k| {
            !matches!(
                k.as_str(),
                "$schema" | "task_id" | "project_view_id" | "position"
            )
        })
    }) {
        return Err(Problem::invalid());
    }
    let req: Position = serde_json::from_value(raw).map_err(|_| Problem::invalid())?;
    let (mut tx, p) = begin_task(&app, &actor, id, None).await?;
    let v = req.project_view_id;
    let mut pos = req.position.unwrap_or_default();
    if !pos.is_finite() {
        return Err(Problem::invalid());
    }
    let members = board::saved::position_scope(&app, &actor, &mut tx, id, p, v).await?;
    let guard = if let Some(mut order) = list_order::ListOrder::parse(&headers, id)? {
        let scope = crate::access::Access::load(&mut tx, &actor).await?;
        order.check(&app, &actor, &mut tx, v, &scope).await?;
        order.expect_move(id)?;
        Some((order, scope))
    } else {
        None
    };
    sqlx::query(
        "INSERT INTO task_positions(task_id,project_view_id,position) VALUES ($1,$2,$3)
        ON CONFLICT(task_id,project_view_id) DO UPDATE SET position=excluded.position",
    )
    .bind(id)
    .bind(v)
    .bind(pos)
    .execute(&mut *tx)
    .await?;
    let crowded=sqlx::query_scalar::<_,bool>("SELECT exists(SELECT 1 FROM task_positions
        WHERE task_id<>$1 AND project_view_id=$2 AND position BETWEEN $3::float8-0.01 AND $3::float8+0.01
          AND ($4::bigint[] IS NULL OR task_id=ANY($4)))")
       .bind(id).bind(v).bind(pos).bind(&members).fetch_one(&mut *tx).await?;
    if pos < 0.01 || crowded {
        // .81 distributes a full repair across 2^32 and includes members
        // without a position. Restrict both reads and writes to this view.
        sqlx::query(
            "INSERT INTO task_positions(task_id,project_view_id,position)
          SELECT t.id,$1,4294967296::float8 / count(*) OVER () *
             row_number() OVER (ORDER BY pos.position,t.id)
          FROM tasks t LEFT JOIN task_positions pos ON t.id=pos.task_id AND pos.project_view_id=$1
          WHERE t.deleted_at IS NULL AND
                (($2::bigint[] IS NULL AND t.project_id=$3) OR t.id=ANY($2))
          ON CONFLICT(task_id,project_view_id) DO UPDATE SET position=excluded.position",
        )
        .bind(v)
        .bind(&members)
        .bind(p)
        .execute(&mut *tx)
        .await?;
        pos = sqlx::query_scalar(
            "SELECT position FROM task_positions WHERE task_id=$1 AND project_view_id=$2",
        )
        .bind(id)
        .bind(v)
        .fetch_one(&mut *tx)
        .await?;
    }
    // A prior renumbering can invalidate the midpoint without changing
    // the original sequence. Roll back unless the exact new order holds.
    if let Some((order, scope)) = guard {
        order.check(&app, &actor, &mut tx, v, &scope).await?;
    }
    tx.commit().await?;
    app.audit(&actor, TaskEvent::Updated(id.0));
    Ok(app.envelope(
        "TaskPosition",
        json!({"position":pos,"task_id":id,"project_view_id":v}),
    ))
}

/// Position relative to a stable neighbour, even on a partially loaded board.
/// The caller serializes view writes and has checked the actor and destination.
pub(super) async fn insert_before(
    conn: &mut PgConnection,
    p: ProjectId,
    v: ViewId,
    b: BucketId,
    id: TaskId,
    before: TaskId,
    saved: Option<&board::saved::Members>,
) -> Result<f64> {
    if before == id || before.0 < 0 {
        return Err(Problem::invalid());
    }
    let entries = if let Some(members) = saved {
        members.entries(b, id)
    } else {
        sqlx::query_as::<_, (TaskId, Option<f64>)>("SELECT t.id,pos.position
       FROM task_buckets tb JOIN tasks t ON tb.task_id=t.id AND t.project_id=$1 AND t.deleted_at IS NULL
       LEFT JOIN task_positions pos ON t.id=pos.task_id AND pos.project_view_id=$2
       WHERE tb.project_view_id=$2 AND tb.bucket_id=$3 AND t.id<>$4
       ORDER BY pos.position,t.id")
       .bind(p).bind(v).bind(b).bind(id).fetch_all(&mut *conn).await?
    };
    let at = if before.0 == 0 {
        entries.len()
    } else {
        entries
            .iter()
            .position(|(t, _)| *t == before)
            .ok_or_else(Problem::conflict)?
    };
    let prev = if at == 0 { Some(0.) } else { entries[at - 1].1 };
    let next = if at == entries.len() {
        prev.map(|val| val + 131072.)
    } else {
        entries[at].1
    };
    if let (Some(a), Some(z)) = (prev, next) {
        let pos = a.midpoint(z);
        if a >= 0. && pos.is_finite() && pos - a > 0.01 && z - pos > 0.01 {
            sqlx::query(
                "INSERT INTO task_positions(task_id,project_view_id,position) VALUES ($1,$2,$3)
                ON CONFLICT(task_id,project_view_id) DO UPDATE SET position=excluded.position",
            )
            .bind(id)
            .bind(v)
            .bind(pos)
            .execute(conn)
            .await?;
            return Ok(pos);
        }
    }
    // Repair only the affected lane. No order outside the destination is changed.
    let mut ids: Vec<i64> = entries.iter().map(|(task, _)| task.0).collect();
    ids.insert(at, id.0);
    sqlx::query(
        "INSERT INTO task_positions(task_id,project_view_id,position)
       SELECT t.id,$1,t.n*65536.0 FROM unnest($2::bigint[]) WITH ORDINALITY t(id,n)
       ON CONFLICT(task_id,project_view_id) DO UPDATE SET position=excluded.position",
    )
    .bind(v)
    .bind(ids)
    .execute(conn)
    .await?;
    Ok((at + 1) as f64 * 65536.)
}
