//! Positions in one view share a scale across buckets. Repair ties in
//! ascending position, task ID order and retain clean neighbours when possible.
use super::{Connection, Failure, Result};

const MAX: f64 = 4294967296.;
const MIN: f64 = 0.01;
struct Plan {
    changes: Vec<(i64, f64)>,
    full: bool,
    ties: usize,
}

fn adjust(rows: &[(i64, f64)]) -> Result<Plan> {
    let mut changes = Vec::new();
    let mut full = false;
    let mut ties = 0;
    let mut left = 0.;
    let mut i = 0;
    while i < rows.len() {
        let start = i;
        let p = rows[i].1;
        if !p.is_finite() {
            return Err(Failure(
                "Non-finite task position. Inspect the affected view before repair",
            ));
        }
        i += 1;
        while i < rows.len() && rows[i].1 == p {
            i += 1;
        }
        if i - start == 1 {
            left = p;
            continue;
        }
        ties += i - start;
        let right = rows.get(i).map_or(MAX, |r| r.1);
        let step = (right - left) / ((i - start + 1) as f64);
        if !step.is_finite() || step < MIN {
            full = true;
            continue;
        }
        let base = left;
        for (index, (id, _)) in rows[start..i].iter().enumerate() {
            let next = base + step * (index + 1) as f64;
            if next <= left || next >= right || !next.is_finite() {
                full = true;
                break;
            }
            left = next;
            changes.push((*id, next));
        }
    }
    if full {
        // Match .81's full recalculation. Nothing is deleted or reinserted.
        let step = MAX / rows.len() as f64;
        changes = rows
            .iter()
            .enumerate()
            .map(|(i, r)| (r.0, step * (i + 1) as f64))
            .collect();
    }
    Ok(Plan {
        changes,
        full,
        ties,
    })
}

pub(super) async fn run(db: &mut Connection, dry: bool) -> Result<String> {
    let views: Vec<i64> = sqlx::query_scalar(
        "SELECT DISTINCT project_view_id FROM task_positions
        GROUP BY project_view_id,position HAVING count(*)>1 ORDER BY project_view_id",
    )
    .fetch_all(&mut *db)
    .await?;
    let (mut ties, mut full) = (0, 0);
    for id in &views {
        let rows: Vec<(i64,f64)>=sqlx::query_as("SELECT task_id,position FROM task_positions WHERE project_view_id=$1 ORDER BY position,task_id")
            .bind(id).fetch_all(&mut *db).await?;
        let plan = adjust(&rows)?;
        if plan.full {
            full += 1;
        }
        ties += plan.ties;
        if dry {
            continue;
        }
        for batch in plan.changes.chunks(2048) {
            let (ids, ranks): (Vec<i64>, Vec<f64>) = batch.iter().copied().unzip();
            let count=sqlx::query("UPDATE task_positions t SET position=f.rank FROM unnest($2::bigint[], $3::double precision[]) f(id,rank) WHERE t.project_view_id=$1 AND f.id=t.task_id")
               .bind(id).bind(ids).bind(ranks).execute(&mut *db).await?.rows_affected();
            if count != batch.len() as u64 {
                return Err(Failure("Position count changed during repair"));
            }
        }
    }
    Ok(format!(
        "affected_views={} tied_tasks={ties} full_recalculations={full}",
        views.len()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn neighbouring_ties_do_not_interleave() {
        let rows = [(11, 10.), (22, 10.), (1, 11.), (3, 11.), (4, 12.)];
        let plan = adjust(&rows).unwrap();
        assert_eq!(plan.ties, 4);
        assert!(!plan.full);
        assert!(plan.changes.windows(2).all(|x| x[0].1 < x[1].1));
        assert!(plan.changes.last().unwrap().1 < 12.);
        assert_eq!(
            plan.changes.iter().map(|x| x.0).collect::<Vec<_>>(),
            [11, 22, 1, 3]
        );
    }
    #[test]
    fn tight_gap_respaces_whole_view() {
        let plan = adjust(&[(4, 2.), (7, 2.01), (9, 2.01), (3, 2.02)]).unwrap();
        assert!(plan.full);
        assert_eq!(plan.ties, 2);
        assert_eq!(plan.changes[3], (3, MAX));
        assert!(adjust(&[(4, f64::NAN)]).is_err());
    }
}
