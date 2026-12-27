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
            "all_day",
            "all_day_start",
            "all_day_end",
            "repeat_mode",
            "repeat_after",
            "done_at",
            "updated",
        ],
    )
}
// Keep compact list contracts distinct from write receipts. A detail is
// projected from tasks::one, whose SQL has already filtered every relation
// and bucket by the current reader's access.
fn project_summary(item: &Value) -> Value {
    pick(
        item,
        &[
            "id",
            "title",
            "identifier",
            "parent_project_id",
            "is_archived",
            "is_completed",
            "completed_at",
            "hex_color",
            "is_favorite",
            "updated",
        ],
    )
}
fn task_base(item: &Value) -> Value {
    let mut row = card(item);
    for key in ["is_favorite", "hex_color", "routine"] {
        if let Some(value) = item.get(key).filter(|v| !v.is_null() && *v != "") {
            row[key] = value.clone()
        }
    }
    row
}
fn task_summary(item: &Value) -> Value {
    let mut row = task_base(item);
    for key in ["labels", "assignees"] {
        if let Some(list) = item[key].as_array().filter(|v| !v.is_empty()) {
            row[key] = list
                .iter()
                .map(|value| pick(value, &["id", "title", "username", "hex_color"]))
                .collect();
        }
    }
    row
}
fn task_detail(item: &Value) -> Value {
    let mut answer = task_base(item);
    for k in [
        "description",
        "created",
        "cover_image_attachment_id",
        "reminders",
        "buckets",
    ] {
        if !item[k].is_null() {
            answer[k] = item[k].clone()
        }
    }
    for (name, fields) in [
        (
            "labels",
            &[
                "id",
                "title",
                "hex_color",
                "description",
                "created",
                "updated",
            ][..],
        ),
        ("assignees", &["id", "name", "username", "created"][..]),
    ] {
        answer[name] = item[name]
            .as_array()
            .into_iter()
            .flatten()
            .map(|value| pick(value, fields))
            .collect();
    }
    answer["related_tasks"] = json!({});
    if let Some(groups) = item["related_tasks"].as_object() {
        for (kind, items) in groups {
            answer["related_tasks"][kind] = items
                .as_array()
                .into_iter()
                .flatten()
                .map(|v| pick(v, &["id", "title", "project_id", "done", "due_date"]))
                .collect();
        }
    }
    answer["attachments"] = item["attachments"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|a| {
            let mut row = pick(a, &["id", "task_id", "created"]);
            let file = &a["file"];
            // Keep v3's flat convenience fields alongside the .81 file metadata.
            row["name"] = file["name"].clone();
            row["mime"] = file["mime"].clone();
            row["file"] = pick(file, &["id", "name", "mime", "size"]);
            row
        })
        .collect();
    answer["details_omitted"] = true.into();
    answer
}

fn page(data: Value, detail: Option<&str>, project: impl Fn(&Value) -> Value) -> Value {
    let mut result = pick(
        &data,
        &[
            "page",
            "per_page",
            "total",
            "total_pages",
            "timezone",
            "from",
            "to",
        ],
    );
    result["items"] = data["items"]
        .as_array()
        .into_iter()
        .flatten()
        .map(project)
        .collect();
    if let Some(tool) = detail {
        result["details_omitted"] = true.into();
        result["detail_tool"] = tool.into();
    }
    result
}
pub(super) fn parameters(args: &Value, skip_project: bool) -> Option<String> {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    if args.get("per_page").is_none() {
        query.append_pair("per_page", "25");
    }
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

    let default_page = || Page::parse(q.as_deref(), app.0.page_max).map_err(map_error);
    match name {
        "get_task_routine" | "get_task_routine_history" => tasks::routine::inspect(
            app,
            &actor,
            TaskId(id()?),
            if name == "get_task_routine_history" {
                Some(args.clone())
            } else {
                None
            },
        )
        .await
        .map_err(map_error),
        "list_comments" => teamwork::comments(app, &actor, TaskId(id()?), q)
            .await
            .map_err(map_error),
        "list_projects" => {
            let data = projects::projects(app, &actor, None, default_page()?)
                .await
                .map_err(map_error)?
                .0;
            Ok(page(data, Some("get_project"), project_summary))
        }
        "get_project" => {
            let p = ProjectId(id()?);
            let data = projects::projects(app, &actor, Some(p), default_page()?)
                .await
                .map_err(map_error)?
                .0;
            let mut answer = project_summary(&data);
            answer["description"] = data["description"].clone();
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
                Some("get_task"),
                task_summary,
            ))
        }
        "get_task" => {
            let (mut tx, _) = app.snapshot(&actor).await.map_err(map_error)?;
            let item = tasks::one(&mut tx, &actor, TaskId(id()?))
                .await
                .map_err(map_error)?;
            Ok(task_detail(&item))
        }
        "list_calendar_events" => Ok(page(
            tasks::read_calendar(state, actor, RawQuery(q))
                .await
                .map_err(map_error)?
                .0,
            None,
            |item| {
                pick(
                    item,
                    &[
                        "project_title",
                        "project_color",
                        "hex_color",
                        "updated",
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
                )
            },
        )),
        "list_labels" => Ok(page(
            tasks::list_labels(
                state,
                crate::access::AccountActor::Human(actor),
                RawQuery(q),
            )
            .await
            .map_err(map_error)?
            .0,
            None,
            |item| pick(item, &["id", "title", "hex_color"]),
        )),
        _ => Err(ToolError::Denied),
    }
}
