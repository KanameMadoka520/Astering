//! Only changed task IDs and typed relationship metadata can reach the audit
//! sink. Never capture the request or the expanded task to emit after commit.
use super::Activity;
use serde_json::{Value, json};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TaskEvent {
    Created(i64),
    Updated(i64),
    Deleted(i64),
    Assigned {
        task: i64,
        user: i64,
    },
    Unassigned {
        task: i64,
        user: i64,
    },
    CommentCreated {
        task: i64,
        comment: i64,
    },
    CommentUpdated {
        task: i64,
        comment: i64,
    },
    CommentDeleted {
        task: i64,
        comment: i64,
    },
    Attached {
        task: i64,
        attachment: i64,
    },
    Detached {
        task: i64,
        attachment: i64,
    },
    Related {
        task: i64,
        other: i64,
        kind: &'static str,
    },
    Unrelated {
        task: i64,
        other: i64,
        kind: &'static str,
    },
}
impl From<TaskEvent> for Activity {
    fn from(change: TaskEvent) -> Self {
        Self::Task(change)
    }
}
impl TaskEvent {
    pub(super) fn project(self) -> (&'static str, &'static str, i64, Value) {
        use TaskEvent::*;
        let (action, id, attributes) = match self {
            Created(id) => ("task.created", id, Value::Null),
            Updated(id) => ("task.updated", id, Value::Null),
            Deleted(id) => ("task.deleted", id, Value::Null),
            Assigned { task, user } => ("task.assignee.added", task, json!({"assignee_id":user})),
            Unassigned { task, user } => {
                ("task.assignee.removed", task, json!({"assignee_id":user}))
            }
            CommentCreated { task, comment } => {
                ("task.comment.created", task, json!({"comment_id":comment}))
            }
            CommentUpdated { task, comment } => {
                ("task.comment.updated", task, json!({"comment_id":comment}))
            }
            CommentDeleted { task, comment } => {
                ("task.comment.deleted", task, json!({"comment_id":comment}))
            }
            Attached { task, attachment } => (
                "task.attachment.created",
                task,
                json!({"attachment_id":attachment}),
            ),
            Detached { task, attachment } => (
                "task.attachment.deleted",
                task,
                json!({"attachment_id":attachment}),
            ),
            Related { task, other, kind } => (
                "task.relation.created",
                task,
                json!({"other_task_id":other,"relation_kind":kind}),
            ),
            Unrelated { task, other, kind } => (
                "task.relation.deleted",
                task,
                json!({"other_task_id":other,"relation_kind":kind}),
            ),
        };
        (action, "task", id, attributes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn task_metadata_has_only_reference_ids_and_fixed_labels() {
        use TaskEvent::*;
        for (change, name, expected) in [
            (Created(11), "task.created", Value::Null),
            (Updated(11), "task.updated", Value::Null),
            (Deleted(11), "task.deleted", Value::Null),
            (
                Assigned { task: 11, user: 14 },
                "task.assignee.added",
                json!({"assignee_id":14}),
            ),
            (
                Unassigned { task: 11, user: 14 },
                "task.assignee.removed",
                json!({"assignee_id":14}),
            ),
            (
                CommentCreated {
                    task: 11,
                    comment: 23,
                },
                "task.comment.created",
                json!({"comment_id":23}),
            ),
            (
                CommentUpdated {
                    task: 11,
                    comment: 23,
                },
                "task.comment.updated",
                json!({"comment_id":23}),
            ),
            (
                CommentDeleted {
                    task: 11,
                    comment: 23,
                },
                "task.comment.deleted",
                json!({"comment_id":23}),
            ),
            (
                Attached {
                    task: 11,
                    attachment: 25,
                },
                "task.attachment.created",
                json!({"attachment_id":25}),
            ),
            (
                Detached {
                    task: 11,
                    attachment: 25,
                },
                "task.attachment.deleted",
                json!({"attachment_id":25}),
            ),
            (
                Related {
                    task: 11,
                    other: 35,
                    kind: "subtask",
                },
                "task.relation.created",
                json!({"other_task_id":35,"relation_kind":"subtask"}),
            ),
            (
                Unrelated {
                    task: 11,
                    other: 35,
                    kind: "subtask",
                },
                "task.relation.deleted",
                json!({"other_task_id":35,"relation_kind":"subtask"}),
            ),
        ] {
            let item = Activity::from(change).entry(-52, false);
            assert_eq!(item["target"], json!({"type":"task","id":11}));
            assert_eq!(item["action"], name);
            assert_eq!(item["actor"], json!({"type":"link_share","id":52}));
            assert_eq!(item["metadata"], expected);
        }
    }
}
