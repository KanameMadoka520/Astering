//! A flat list has at most 50 rows per page. Check its ordered IDs inside
//! the existing view lock. A numeric midpoint alone cannot tell whether a
//! collaborator already moved one of the neighbours.
use super::*;
use crate::{access::Access, query::Page};
use axum::http::HeaderMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ListOrder {
    project_id: ProjectId,
    query: String,
    task_ids: Vec<i64>,
    to: usize,
    previous: Option<i64>,
    next: Option<i64>,
}

impl ListOrder {
    pub(super) fn parse(headers: &HeaderMap, id: TaskId) -> Result<Option<Self>> {
        let mut values = headers.get_all("x-astering-list-order").iter();
        let Some(value) = values.next() else {
            return Ok(None);
        };
        if values.next().is_some() || value.len() > 4096 {
            return Err(Problem::invalid());
        }
        let guard: Self =
            serde_json::from_slice(value.as_bytes()).map_err(|_| Problem::invalid())?;
        if guard.to >= guard.task_ids.len()
            || guard.task_ids.len() > 50
            || guard.task_ids.get(guard.to) == Some(&id.0)
            || !guard.task_ids.contains(&id.0)
            || matches!(guard.project_id.0, -1 | 0)
        {
            return Err(Problem::invalid());
        }
        Ok(Some(guard))
    }

    fn window(&self, max: u32) -> Result<Page> {
        let mut page = Page::parse(Some(&self.query), max)?;
        if page.get("per_page") != "50"
            || page.get("sort_by") != "position"
            || page.get("order_by") != "asc"
            || !matches!(page.get("filter"), "" | "done = false" | "done = true")
            || page.params.iter().any(|(key, values)| match key.as_str() {
                "sort_by" | "order_by" => false,
                "page" | "per_page" | "filter" | "filter_timezone" | "filter_include_nulls" => {
                    values.len() != 1
                }
                _ => true,
            })
        {
            return Err(Problem::invalid());
        }
        let leading = self.to == 0 && page.offset > 0;
        let trailing = self.to + 1 == self.task_ids.len();
        if self.previous.is_some() != leading || (!trailing && self.next.is_some()) {
            return Err(Problem::invalid());
        }
        // Include a neighbour from another page only at a drop boundary.
        // At the end, also verify that a missing next page is still absent.
        if leading {
            page.offset -= 1;
            page.size += 1;
        }
        if trailing {
            page.size += 1;
        }
        Ok(page)
    }

    pub(super) async fn check(
        &self,
        app: &Application,
        actor: &dyn Subject,
        db: &mut PgConnection,
        view: ViewId,
        scope: &Access,
    ) -> Result<()> {
        let mut page = self.window(app.0.page_max)?;
        let (_, actual) = tasks::listing_keys(
            app,
            actor,
            scope,
            db,
            (Some(self.project_id), Some(view)),
            &mut page,
            false,
        )
        .await?;
        if !self
            .previous
            .into_iter()
            .chain(self.task_ids.iter().copied())
            .chain(self.next)
            .eq(actual)
        {
            return Err(Problem::conflict());
        }
        Ok(())
    }

    pub(super) fn expect_move(&mut self, id: TaskId) -> Result<()> {
        let from = self
            .task_ids
            .iter()
            .position(|&task| task == id.0)
            .ok_or_else(Problem::invalid)?;
        self.task_ids.remove(from);
        self.task_ids.insert(self.to, id.0);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("x-astering-list-order", r#"{"project_id":5,"query":"page=2&per_page=50&sort_by=position&order_by=asc","task_ids":[7,8,9],"to":0,"previous":6}"#.parse().unwrap());
        headers
    }

    #[test]
    fn boundary_window_is_stable_across_the_move() {
        let mut order = ListOrder::parse(&headers(), TaskId(9)).unwrap().unwrap();
        let page = order.window(100).unwrap();
        assert_eq!((page.offset, page.size), (49, 51));
        order.expect_move(TaskId(9)).unwrap();
        assert_eq!(order.task_ids, vec![9, 7, 8]);
        assert_eq!(order.window(100).unwrap().offset, 49);
        order.to = 2;
        assert!(order.window(100).is_err());
        order.previous = None;
        let page = order.window(100).unwrap();
        assert_eq!((page.offset, page.size), (50, 51));
        order.query.push_str("&expand=subtasks");
        assert!(order.window(100).is_err());
    }

    #[test]
    fn missing_header_is_legacy_but_invalid_guards_fail_closed() {
        assert!(
            ListOrder::parse(&HeaderMap::new(), TaskId(9))
                .unwrap()
                .is_none()
        );
        let mut values = headers();
        for id in [5, 7] {
            assert!(ListOrder::parse(&values, TaskId(id)).is_err());
        }
        values.append("x-astering-list-order", "{}".parse().unwrap());
        assert!(ListOrder::parse(&values, TaskId(9)).is_err());
        values.insert("x-astering-list-order", "{}".parse().unwrap());
        assert!(ListOrder::parse(&values, TaskId(9)).is_err());
    }
}
