//! Page only the roots of the filtered collection. Derive children afterwards
//! from the same authorized snapshot, even outside the original view or project.
use super::{Access, Page, PgConnection, Result, ViewId};
use sqlx::{Postgres, QueryBuilder};
use std::collections::{BTreeMap, BTreeSet};

/// The SQL in `order` is produced by filter::sort, never the raw query string.
/// Pass through matching IDs only; long bodies are not materialized in a CTE.
pub(super) async fn collect(
    conn: &mut PgConnection,
    mut matching: QueryBuilder<'static, Postgres>,
    scope: &Access,
    view: Option<ViewId>,
    page: &Page,
    order: String,
) -> Result<(i64, Vec<i64>)> {
    // Both sides use exactly the filtered IDs. Keep this as a set difference:
    // before ANALYZE, PostgreSQL can estimate one matching row and run a
    // correlated anti-join over the entire parent CTE for every single task.
    // An edge to a parent outside the authorized filter must not hide a root.
    let (total, roots) = matching
        .push(
            "), roots AS (
            SELECT id FROM matching
            EXCEPT
            SELECT edge.task_id FROM task_relations edge
            WHERE edge.relation_kind='parenttask'
              AND edge.other_task_id IN (SELECT id FROM matching)
          ) SELECT count(*), ARRAY(
            SELECT t.id FROM roots r JOIN tasks t ON t.id=r.id
            LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id=",
        )
        .push_bind(view)
        .push(" ORDER BY ")
        .push(order)
        .push(" LIMIT ")
        .push_bind(page.size)
        .push(" OFFSET ")
        .push_bind(page.offset)
        .push(") FROM roots")
        .build_query_as::<(i64, Vec<i64>)>()
        .fetch_one(&mut *conn)
        .await?;
    if roots.is_empty() {
        return Ok((total, roots));
    }
    // UNION over the node id (never path or depth) terminates cycles and
    // diamonds. Apply visibility *inside* the recursion so a private middle
    // node can never connect a visible parent to a visible grandchild.
    let edges: Vec<(i64, i64)> = sqlx::query_as(
        "WITH RECURSIVE visible(id) AS (
           SELECT unnest($1::bigint[])
           UNION
           SELECT child.id FROM visible v JOIN task_relations e ON e.task_id=v.id
           JOIN tasks child ON child.id=e.other_task_id
           WHERE e.relation_kind='subtask' AND child.deleted_at IS NULL
           AND child.project_id=ANY($2)
         )
         SELECT e.task_id, e.other_task_id FROM task_relations e
         JOIN visible parent ON parent.id=e.task_id
         JOIN visible child ON child.id=e.other_task_id
         WHERE e.relation_kind='subtask' ORDER BY e.id",
    )
    .bind(&roots)
    .bind(scope.ids())
    .fetch_all(conn)
    .await?;
    Ok((total, breadth_first(roots, edges)))
}

fn breadth_first(mut ordered: Vec<i64>, edges: Vec<(i64, i64)>) -> Vec<i64> {
    let mut children = BTreeMap::<i64, Vec<i64>>::new();
    for (from, to) in edges {
        children.entry(from).or_default().push(to);
    }
    let mut seen: BTreeSet<_> = ordered.iter().copied().collect();
    let mut cursor = 0;
    while let Some(node) = ordered.get(cursor) {
        if let Some(ids) = children.remove(node) {
            ordered.extend(ids.into_iter().filter(|id| seen.insert(*id)));
        }
        cursor += 1;
    }
    ordered
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_page_order_and_visits_shared_children_only_once() {
        let edges = vec![
            (3, 7),
            (7, 3),
            (4, 6),
            (3, 6),
            (1, 4),
            (1, 3),
            (4, 4),
            (8, 9),
        ];
        assert_eq!(breadth_first(vec![1, 4], edges), [1, 4, 3, 6, 7]);
    }
}
