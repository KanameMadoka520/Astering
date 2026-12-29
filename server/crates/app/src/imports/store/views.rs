//! Only the freshly allocated keys in this transaction reach the target
//! tables. A view and its buckets can safely use the same local numbers as
//! an unrelated project. Positions and repeat policies are scoped per view.
use crate::{
    Problem, Result,
    access::ProjectId,
    imports::{backup::views::Layout, extras::Keys},
};
use sqlx::{PgConnection, types::Json};
use std::collections::HashMap;

#[derive(Default)]
struct Slots {
    tasks: Vec<i64>,
    views: Vec<i64>,
    positions: Vec<f64>,
    buckets: Vec<i64>,
    policies: Vec<&'static str>,
    targets: Vec<i64>,
}

impl Slots {
    async fn save(&mut self, db: &mut PgConnection) -> Result<()> {
        if self.tasks.is_empty() {
            return Ok(());
        }
        sqlx::query("WITH ranks AS (
            SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::float8[],
                $4::bigint[], $5::text[], $6::bigint[])
                AS r(task, view_id, pos, bucket, policy, target)
            ), slots AS (
            INSERT INTO task_positions(task_id,project_view_id,position)
            SELECT task,view_id,pos FROM ranks
            ) INSERT INTO task_buckets(task_id,project_view_id,bucket_id,repeat_return_mode,repeat_return_bucket_id)
            SELECT task,view_id,bucket,policy,target FROM ranks WHERE bucket > 0")
            .bind(&self.tasks).bind(&self.views).bind(&self.positions)
            .bind(&self.buckets).bind(&self.policies).bind(&self.targets)
            .execute(db).await?;
        self.tasks.clear();
        self.views.clear();
        self.positions.clear();
        self.buckets.clear();
        self.policies.clear();
        self.targets.clear();
        Ok(())
    }
}

pub(super) async fn restore(
    db: &mut PgConnection,
    user: i64,
    project: ProjectId,
    mut layout: Layout,
    cards: Vec<(i64, i64, bool)>,
    keys: &Keys,
) -> Result<()> {
    let count = layout.views.iter().map(|v| v.buckets.len()).sum::<usize>();
    let (views, buckets) = sqlx::query_as::<_, (Vec<i64>,Vec<i64>)>(
        "SELECT ARRAY(SELECT nextval(pg_get_serial_sequence('project_views','id')) FROM generate_series(1,$1)),
                ARRAY(SELECT nextval(pg_get_serial_sequence('buckets','id')) FROM generate_series(1,$2))"
    ).bind(layout.views.len() as i32).bind(count as i32).fetch_one(&mut *db).await?;
    let mut ids = buckets.into_iter();
    let mut maps = Vec::with_capacity(layout.views.len());
    for (view, key) in layout.views.iter_mut().zip(views) {
        let mut map = HashMap::with_capacity(view.buckets.len());
        for bucket in &mut view.buckets {
            let new = ids.next().ok_or_else(Problem::invalid)?;
            map.insert(bucket.id, new);
            bucket.id = new;
            bucket.board = key;
        }
        let spec = &mut view.spec;
        spec.source = key;
        spec.initial = map.get(&spec.initial).copied().unwrap_or_default();
        spec.done = map.get(&spec.done).copied().unwrap_or_default();
        let computed = spec.mode == 2;
        spec.remap_filters(|field, op, n| {
            if field == "bucket_id" && computed {
                // Zero-based rule index; there is no physical bucket to remap.
                n
            } else if field == "bucket_id" {
                map.get(&n).copied().unwrap_or_default()
            } else {
                keys.number(field, op, n)
            }
        })?;
        maps.push(map);
    }
    let definitions = layout.views.iter().map(|v| &v.spec).collect::<Vec<_>>();
    let lanes = layout
        .views
        .iter()
        .flat_map(|v| &v.buckets)
        .collect::<Vec<_>>();
    sqlx::query(r#"WITH views AS (
        INSERT INTO project_views(id,project_id,view_kind,title,filter,position,
            bucket_configuration_mode,bucket_configuration,default_bucket_id,done_bucket_id,created,updated)
        SELECT source,$1,kind,title,filter,position,mode,"columns",initial,done,
            coalesce(created,now()),coalesce(updated,created,now())
        FROM jsonb_to_recordset($2::jsonb) AS v(source bigint,title text,kind int,mode int,
            position float8, filter jsonb, "columns" jsonb, initial bigint, done bigint, created timestamp,updated timestamp)
        )
        INSERT INTO buckets(id,project_view_id,title,"limit",position,created_by_id,created,updated)
        SELECT id,board,title,capacity,position,$4,coalesce(created,now()),coalesce(updated,created,now())
        FROM jsonb_to_recordset($3::jsonb) AS b(id bigint,board bigint,title text,capacity bigint,
            position float8,created timestamp,updated timestamp)"#)
        .bind(project).bind(Json(definitions)).bind(Json(lanes)).bind(user)
        .execute(&mut *db).await?;
    let mut slots = Slots::default();
    for (view, map) in layout.views.into_iter().zip(maps) {
        let spec = view.spec;
        let default = if spec.initial > 0 {
            spec.initial
        } else {
            view.buckets.first().map_or(0, |b| b.id)
        };
        for (i, &(old, task, done)) in cards.iter().enumerate() {
            let (lane, mode, target) = if let Some(m) = view.placements.get(&old) {
                let key = *map.get(&m.bucket).ok_or_else(Problem::invalid)?;
                (key, m.mode, map.get(&m.target).copied().unwrap_or_default())
            } else if spec.mode == 1 {
                (
                    if done && spec.done > 0 {
                        spec.done
                    } else {
                        default
                    },
                    "default",
                    0,
                )
            } else {
                (0, "default", 0)
            };
            slots.tasks.push(task);
            slots.views.push(spec.source);
            slots.positions.push(
                view.positions
                    .get(&old)
                    .copied()
                    .unwrap_or((i + 1) as f64 * 65536.0),
            );
            slots.buckets.push(lane);
            slots.policies.push(mode);
            slots.targets.push(target);
            if slots.tasks.len() == 4096 {
                slots.save(db).await?;
            }
        }
    }
    slots.save(db).await
}
