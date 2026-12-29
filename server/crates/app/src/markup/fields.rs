use super::*;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Shape {
    Description,
    Comment,
    Announcement,
    Task,
    Batch,
}

impl Shape {
    pub(super) fn route(path: &str, method: &Method) -> Option<Self> {
        if !matches!(
            *method,
            Method::GET | Method::HEAD | Method::PUT | Method::POST | Method::PATCH
        ) {
            return None;
        }
        Some(match path.strip_prefix("/api/v2").unwrap_or(path) {
            "/projects"
            | "/projects/{project}"
            | "/labels"
            | "/labels/{label}"
            | "/teams"
            | "/teams/{id}"
            | "/filters"
            | "/filters/{filter}" => Self::Description,
            "/projects/{project}/announcement" => Self::Announcement,
            "/tasks/{task}/comments" | "/tasks/{task}/comments/{commentid}" => Self::Comment,
            "/tasks"
            | "/tasks/{task}"
            | "/projects/{project}/tasks"
            | "/projects/{project}/tasks/with-receipt"
            | "/projects/{project}/tasks/by-index/{index}"
            | "/projects/{project}/views/{view}/tasks"
            | "/projects/{project}/views/{view}/buckets/tasks" => Self::Task,
            "/tasks/bulk"
            | "/projects/{project}/tasks/bulk"
            | "/projects/{project}/tasks/bulk/with-receipt" => Self::Batch,
            _ => return None,
        })
    }
    fn field(self) -> &'static str {
        match self {
            Self::Announcement => "content",
            Self::Comment => "comment",
            _ => "description",
        }
    }
    pub(super) fn input(
        self,
        v: &mut Value,
        mut edit: impl FnMut(&mut String) -> Result<()>,
    ) -> Result<()> {
        let key = self.field();
        if self == Self::Batch {
            if let Some(Value::String(s)) = v.pointer_mut("/values/description") {
                edit(s)?
            }
            for row in array(v, "tasks") {
                if let Some(Value::String(s)) = row.get_mut(key) {
                    edit(s)?
                }
            }
        } else if let Some(ops) = v.as_array_mut() {
            let path = format!("/{key}");
            for op in ops {
                if op["path"] == path
                    && matches!(op["op"].as_str(), Some("add" | "test" | "replace"))
                    && let Some(Value::String(s)) = op.get_mut("value")
                {
                    edit(s)?
                }
            }
        } else if let Some(Value::String(s)) = v.get_mut(key) {
            edit(s)?
        }
        Ok(())
    }
    pub(super) fn output(self, v: &mut Value) {
        if let Some(rows) = v.get_mut("items").and_then(Value::as_array_mut) {
            for row in rows {
                self.row(row)
            }
        } else {
            self.row(v)
        }
    }
    fn row(self, v: &mut Value) {
        match self {
            Self::Batch | Self::Task => {
                if self == Self::Batch
                    && let Some(values) = v.get_mut("values")
                {
                    task(values)
                }
                task(v);
                for child in array(v, "tasks") {
                    task(child)
                }
            }
            _ => text(v, self.field()),
        }
    }
}
fn array<'a>(v: &'a mut Value, key: &str) -> &'a mut [Value] {
    v.get_mut(key)
        .and_then(Value::as_array_mut)
        .map(Vec::as_mut_slice)
        .unwrap_or_default()
}
fn text(v: &mut Value, key: &str) {
    if let Some(Value::String(s)) = v.get_mut(key)
        && !s.is_empty()
        && let Ok(md) = astering_richtext::markdown(s)
    {
        *s = md
    }
}
fn task(v: &mut Value) {
    text(v, "description");
    for comment in array(v, "comments") {
        text(comment, "comment")
    }
    if let Some(groups) = v.get_mut("related_tasks").and_then(Value::as_object_mut) {
        for list in groups.values_mut().filter_map(Value::as_array_mut) {
            for related in list {
                text(related, "description")
            }
        }
    }
}
