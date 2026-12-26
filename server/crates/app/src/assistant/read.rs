use super::*;

pub(super) fn pick(item: &Value, keys: &[&str]) -> Value {
    let mut row = json!({});
    for k in keys {
        if let Some(v) = item.get(k).filter(|v| {
            !v.is_null()
                && v.as_str()
                    .is_none_or(|s| !s.is_empty() && !s.starts_with("0001-01-01T"))
        }) {
            row[*k] = v.clone()
        }
    }
    row
}
pub(super) fn card(item: &Value) -> Value {
    pick(
        item,
        &[
            "id",
            "project_id",
            "identifier",
            "title",
            "done",
            "priority",
            "percent_done",
            "start_date",
            "end_date",
            "due_date",
            "all_day_start",
            "all_day_end",
            "repeat_mode",
            "repeat_after",
            "done_at",
            "updated",
        ],
    )
}
fn page(mut data: Value, keys: &[&str]) -> Value {
    if let Some(items) = data["items"].as_array_mut() {
        for item in items {
            *item = if keys.is_empty() {
                card(item)
            } else {
                pick(item, keys)
            };
        }
    }
    pick(
        &data,
        &[
            "items",
            "page",
            "per_page",
            "total",
            "total_pages",
            "timezone",
            "from",
            "to",
        ],
    )
}
fn parameters(args: &Value, skip_project: bool) -> Option<String> {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("per_page", "25");
    for (key, value) in args.as_object()? {
        if matches!(key.as_str(), "view_id" | "id" | "task_id")
            || skip_project && key == "project_id"
        {
            continue;
        }
        let name = if key == "query" { "q" } else { key };
        query.append_pair(
            name,
            &value
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| value.to_string()),
        );
    }
    Some(query.finish())
}
pub(super) async fn execute(
    app: &Application,
    actor: Actor,
    name: &str,
    args: &Value,
) -> ToolResult<Value> {
    let q = parameters(args, name != "list_calendar_events");
    let state = State(app.clone());
    let id = || number(args, "id");
    let project = || number(args, "project_id").map(ProjectId);
    let view = || number(args, "view_id").map(ViewId);
    let default_page = || Page::parse(q.as_deref(), app.0.page_max).map_err(map_error);
    match name {
        "list_projects" => {
            let data = projects::projects(app, &actor, None, default_page()?)
                .await
                .map_err(map_error)?
                .0;
            Ok(page(
                data,
                &[
                    "id",
                    "title",
                    "identifier",
                    "parent_project_id",
                    "is_archived",
                    "updated",
                ],
            ))
        }
        "get_project" | "list_project_views" => {
            let p = if name == "get_project" {
                ProjectId(id()?)
            } else {
                project()?
            };
            let data = projects::projects(app, &actor, Some(p), default_page()?)
                .await
                .map_err(map_error)?
                .0;
            let mut answer = pick(
                &data,
                &[
                    "id",
                    "title",
                    "identifier",
                    "parent_project_id",
                    "is_archived",
                    "updated",
                ],
            );
            if name == "get_project" {
                answer["description"] = data["description"].clone();
            }
            answer["views"] = data["views"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|v| {
                    pick(
                        v,
                        &[
                            "id",
                            "title",
                            "view_kind",
                            "bucket_configuration_mode",
                            "done_bucket_id",
                            "default_bucket_id",
                        ],
                    )
                })
                .collect();
            Ok(answer)
        }
        "list_tasks" => {
            let p = args.get("project_id").map(|_| project()).transpose()?;
            Ok(page(
                tasks::listing(app, &actor, p, None, q)
                    .await
                    .map_err(map_error)?
                    .0,
                &[],
            ))
        }
        "get_task" => {
            let (mut tx, _) = app.snapshot(&actor).await.map_err(map_error)?;
            let item = tasks::one(&mut tx, &actor, TaskId(id()?))
                .await
                .map_err(map_error)?;
            let mut answer = card(&item);
            for k in [
                "description",
                "all_day",
                "hex_color",
                "is_favorite",
                "cover_image_attachment_id",
                "reminders",
                "buckets",
            ] {
                if !item[k].is_null() {
                    answer[k] = item[k].clone()
                }
            }
            for k in ["labels", "assignees"] {
                answer[k] = item[k]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|v| pick(v, &["id", "title", "name", "username"]))
                    .collect()
            }
            answer["attachments"] = item["attachments"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|f| json!({"id":f["id"],"name":f["file"]["name"],"mime":f["file"]["mime"]}))
                .collect();
            Ok(answer)
        }
        "list_calendar_events" => Ok(page(
            tasks::read_calendar(state, actor, RawQuery(q))
                .await
                .map_err(map_error)?
                .0,
            &[
                "id",
                "task_id",
                "title",
                "project_id",
                "done",
                "start_date",
                "end_date",
                "due_date",
                "all_day",
                "all_day_start",
                "all_day_end",
                "priority",
            ],
        )),
        "list_labels" => Ok(page(
            tasks::list_labels(state, actor, RawQuery(q))
                .await
                .map_err(map_error)?
                .0,
            &["id", "title", "hex_color"],
        )),
        "list_buckets" => Ok(page(
            board::list(state, actor, Path((project()?, view()?)), RawQuery(q))
                .await
                .map_err(map_error)?
                .0,
            &[
                "id",
                "title",
                "position",
                "count",
                "limit",
                "project_view_id",
            ],
        )),
        "get_task_repeat_bucket" => Ok(pick(
            &mutations::read_policy(
                state,
                actor,
                Path((TaskId(number(args, "task_id")?), view()?)),
            )
            .await
            .map_err(map_error)?
            .0,
            &[
                "task_id",
                "project_view_id",
                "repeat_return_mode",
                "repeat_return_bucket_id",
            ],
        )),
        "list_notes" => Ok(page(
            notes::list_notes(state, actor, RawQuery(q))
                .await
                .map_err(map_error)?
                .0,
            &[
                "id",
                "title",
                "pinned",
                "revision",
                "updated",
                "segment_count",
                "excerpt",
            ],
        )),
        "get_note" => Ok(pick(
            &notes::read(state, actor, Path(id()?))
                .await
                .map_err(map_error)?
                .0,
            &[
                "id",
                "title",
                "pinned",
                "revision",
                "updated",
                "content",
                "segment_count",
            ],
        )),
        _ => Err(ToolError::Denied),
    }
}
