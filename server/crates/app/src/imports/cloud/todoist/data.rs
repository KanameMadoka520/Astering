use super::*;
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Cloud {
    pub(super) user: Option<Owner>,
    #[serde(deserialize_with = "bounded")]
    pub(super) projects: Vec<List>,
    #[serde(deserialize_with = "bounded")]
    pub(super) items: Vec<Item>,
    #[serde(deserialize_with = "bounded")]
    pub(super) labels: Vec<Tag>,
    #[serde(deserialize_with = "bounded")]
    pub(super) sections: Vec<Lane>,
    #[serde(deserialize_with = "bounded")]
    pub(super) notes: Vec<Post>,
    #[serde(deserialize_with = "bounded")]
    pub(super) project_notes: Vec<Post>,
    #[serde(deserialize_with = "bounded")]
    pub(super) reminders: Vec<Alarm>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Owner {
    pub(super) joined_at: Option<DateTime<Utc>>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct List {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) color: String,
    pub(super) parent_id: Option<String>,
    pub(super) is_archived: bool,
    pub(super) is_deleted: bool,
    pub(super) child_order: i64,
    pub(super) order_key: Option<String>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Tag {
    pub(super) name: String,
    pub(super) color: String,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Lane {
    pub(super) id: String,
    pub(super) project_id: String,
    pub(super) name: String,
    pub(super) section_order: i64,
    pub(super) order_key: Option<String>,
    pub(super) is_deleted: bool,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Item {
    pub(super) id: String,
    pub(super) project_id: String,
    pub(super) parent_id: Option<String>,
    pub(super) section_id: Option<String>,
    pub(super) content: String,
    pub(super) description: String,
    pub(super) priority: i64,
    pub(super) is_deleted: bool,
    pub(super) checked: bool,
    #[serde(deserialize_with = "bounded")]
    pub(super) labels: Vec<String>,
    pub(super) added_at: Option<DateTime<Utc>>,
    pub(super) completed_at: Option<DateTime<Utc>>,
    pub(super) child_order: i64,
    pub(super) order_key: Option<String>,
    pub(super) due: Option<Due>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Due {
    pub(super) date: String,
    pub(super) string: String,
    pub(super) is_recurring: bool,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Post {
    pub(super) id: String,
    pub(super) item_id: Option<String>,
    pub(super) project_id: Option<String>,
    pub(super) content: String,
    pub(super) file_attachment: Option<File>,
    pub(super) posted_at: Option<DateTime<Utc>>,
    pub(super) is_deleted: bool,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct File {
    pub(super) file_type: String,
    pub(super) file_name: String,
    pub(super) file_url: String,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Alarm {
    pub(super) id: String,
    pub(super) item_id: String,
    pub(super) due: Option<Due>,
    pub(super) mm_offset: i64,
    pub(super) is_deleted: bool,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Archive {
    #[serde(deserialize_with = "bounded")]
    pub(super) results: Vec<List>,
    pub(super) next_cursor: Option<String>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct History {
    #[serde(deserialize_with = "bounded")]
    pub(super) items: Vec<Item>,
    pub(super) next_cursor: Option<String>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct OldHistory {
    #[serde(deserialize_with = "bounded")]
    pub(super) items: Vec<Completion>,
    pub(super) projects: HashMap<String, List>,
    pub(super) next_cursor: Option<String>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Completion {
    pub(super) task_id: String,
    pub(super) project_id: String,
    pub(super) completed_at: Option<DateTime<Utc>>,
}
