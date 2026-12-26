use super::*;
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Projects {
    #[serde(deserialize_with = "bounded")]
    pub(super) items: Vec<Source>,
    pub(super) included: Meta,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Source {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) description: Option<String>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Meta {
    #[serde(deserialize_with = "bounded")]
    pub(super) boards: Vec<Board>,
    #[serde(deserialize_with = "bounded")]
    pub(super) base_custom_field_groups: Vec<Field>,
    #[serde(deserialize_with = "bounded")]
    pub(super) custom_fields: Vec<Field>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Board {
    pub(super) id: String,
    pub(super) project_id: String,
    pub(super) name: String,
    pub(super) position: f64,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Field {
    pub(super) id: String,
    pub(super) name: Option<String>,
    pub(super) position: f64,
    pub(super) base_custom_field_group_id: Option<String>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct BoardReply {
    pub(super) item: Board,
    pub(super) included: Detail,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct ListResult {
    #[serde(deserialize_with = "bounded")]
    pub(super) items: Vec<Card>,
    pub(super) included: Detail,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Detail {
    #[serde(deserialize_with = "bounded")]
    pub(super) users: Vec<User>,
    #[serde(deserialize_with = "bounded")]
    pub(super) labels: Vec<Tag>,
    #[serde(deserialize_with = "bounded")]
    pub(super) lists: Vec<List>,
    #[serde(deserialize_with = "bounded")]
    pub(super) cards: Vec<Card>,
    #[serde(deserialize_with = "bounded")]
    pub(super) card_labels: Vec<Mapping>,
    #[serde(deserialize_with = "bounded")]
    pub(super) task_lists: Vec<Checklist>,
    #[serde(deserialize_with = "bounded")]
    pub(super) tasks: Vec<Row>,
    #[serde(deserialize_with = "bounded")]
    pub(super) attachments: Vec<File>,
    #[serde(deserialize_with = "bounded")]
    pub(super) custom_field_groups: Vec<Field>,
    #[serde(deserialize_with = "bounded")]
    pub(super) custom_fields: Vec<Field>,
    #[serde(deserialize_with = "bounded")]
    pub(super) custom_field_values: Vec<Cell>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct User {
    pub(super) id: String,
    pub(super) name: String,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Tag {
    pub(super) id: String,
    pub(super) name: Option<String>,
    pub(super) color: String,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct List {
    pub(super) id: String,
    pub(super) name: Option<String>,
    pub(super) position: Option<f64>,
    #[serde(rename = "type")]
    pub(super) kind: String,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Mapping {
    pub(super) card_id: String,
    pub(super) label_id: String,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Card {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) list_id: String,
    pub(super) description: Option<String>,
    pub(super) due_date: Option<DateTime<Utc>>,
    pub(super) is_closed: bool,
    pub(super) comments_total: i64,
    pub(super) position: Option<f64>,
    pub(super) created_at: Option<DateTime<Utc>>,
    pub(super) list_changed_at: Option<DateTime<Utc>>,
    pub(super) cover_attachment_id: Option<String>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Checklist {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) card_id: String,
    pub(super) position: f64,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Row {
    pub(super) name: String,
    pub(super) is_completed: bool,
    pub(super) task_list_id: String,
    pub(super) position: f64,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct File {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) card_id: String,
    #[serde(rename = "type")]
    pub(super) kind: String,
    pub(super) created_at: Option<DateTime<Utc>>,
    pub(super) data: Info,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Info {
    pub(super) url: String,
    pub(super) mime_type: String,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Cell {
    pub(super) card_id: String,
    pub(super) custom_field_group_id: String,
    pub(super) custom_field_id: String,
    pub(super) content: String,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Comments {
    #[serde(deserialize_with = "bounded")]
    pub(super) items: Vec<Post>,
    pub(super) included: Names,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Names {
    #[serde(deserialize_with = "bounded")]
    pub(super) users: Vec<User>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Post {
    pub(super) id: String,
    pub(super) text: String,
    pub(super) user_id: Option<String>,
    pub(super) created_at: Option<DateTime<Utc>>,
}
