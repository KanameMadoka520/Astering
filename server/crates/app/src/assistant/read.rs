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
// Render only the caller's own notification state. An inherited follow may
// refer to an ancestor the caller cannot browse, so never expose that ID or
// the underlying subscription record in a child-only response.
fn subscription(answer: &mut Value, value: &Value, project: i64, task: Option<i64>) {
    let (Some(kind), Some(id)) = (value["entity"].as_str(), value["entity_id"].as_i64()) else {
        return;
    };
    match kind {
        "task" if task == Some(id) => {}
        "project" if project == id => {}
        "project" => {
            answer["subscription"] = json!({"entity":"project","inherited":true});
            return;
        }
        _ => return,
    }
    answer["subscription"] = pick(value, &["id", "entity", "entity_id", "created"]);
}

// A long thread should not multiply the size of the model input by its
// participant count. Include the total and say explicitly when truncated.
pub(super) fn reactions(answer: &mut Value, value: &Value, mut remaining: usize) {
    let Some(groups) = value.as_object() else {
        return;
    };
    let mut total = 0_usize;
    let mut shown = 0_usize;
    for (emoji, actors) in groups {
        let Some(list) = actors.as_array() else {
            continue;
        };
        total += list.len();
        if remaining == 0 || list.is_empty() {
            continue;
        }
        let n = remaining.min(list.len());
        answer["reactions"][emoji] = list
            .iter()
            .take(n)
            .map(|who| pick(who, &["id", "name", "username"]))
            .collect();
        remaining -= n;
        shown += n;
    }
    if total > 0 {
        answer["reaction_count"] = total.into();
    }
    if shown < total {
        answer["reaction_details_omitted"] = true.into();
    }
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
// A receipt is not a second GET. Give the model the newly assigned project
// index and timestamps without echoing unrelated assignees or file metadata.
pub(super) fn task_receipt(item: &Value) -> Value {
    let mut row = card(item);
    for key in ["index", "created", "hex_color", "cover_image_attachment_id"] {
        if let Some(value) = item
            .get(key)
            .filter(|v| !v.is_null() && *v != "" && *v != 0)
        {
            row[key] = value.clone();
        }
    }
    row
}
// Keep compact list contracts distinct from write receipts. A detail is
// projected from tasks::hydrate, whose SQL has already filtered every relation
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
        "index",
        "cover_image_attachment_id",
        "reminders",
        "buckets",
    ] {
        if !item[k].is_null() {
            answer[k] = item[k].clone()
        }
    }
    // A task can be in several project views. Never guess its main lane
    // from the order of the links. A view-specific position requires
    // list_view_tasks with that view's ID.
    if let Some([one]) = item["buckets"].as_array().map(Vec::as_slice)
        && one["id"].as_i64().is_some_and(|id| id > 0)
    {
        answer["bucket_id"] = one["id"].clone();
    }
    if item["created_by"].is_object() {
        answer["created_by"] = pick(&item["created_by"], &["id", "username", "name"]);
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
            "days",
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
            for key in ["description", "created", "max_permission", "position"] {
                answer[key] = data[key].clone();
            }
            subscription(&mut answer, &data["subscription"], p.0, None);
            if data["owner"].is_object() {
                answer["owner"] = pick(&data["owner"], &["id", "username", "name"]);
            }
            // Members may see project artwork, but neither a file handle
            // in the uploader's Drive nor raw image fingerprints belong in
            // an LLM prompt. Project background reads handle ownership.
            let background = &data["background_information"];
            if background.is_object() {
                answer["background_information"] = json!({"Type":if background["unsplash_id"].is_string() {"unsplash"} else {"upload"}});
            }
            answer["views"] = projects::agent::view_references(
                data["views"].as_array().map_or(&[][..], Vec::as_slice),
            );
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
            // The same scope must determine all returned relationships and the
            // role on the project. Reuse it instead of loading the ACL twice.
            let (mut tx, scope) = app.snapshot(&actor).await.map_err(map_error)?;
            let task = id()?;
            let expansions =
                Page::parse(Some("expand=buckets&expand=reactions"), 1).map_err(map_error)?;
            let item = tasks::hydrate(&mut tx, &scope, &actor, &[task], None, &expansions)
                .await
                .map_err(map_error)?
                .remove(&task)
                .ok_or(ToolError::Missing)?;
            let mut answer = task_detail(&item);
            let project = ProjectId(number(&item, "project_id")?);
            answer["max_permission"] = scope.read_one(project).map_err(map_error)?.into();
            reactions(&mut answer, &item["reactions"], 64);
            if let Some(sub) = crate::notifications::subscriptions::task(
                &mut tx,
                actor.id(),
                project,
                TaskId(task),
            )
            .await
            .map_err(map_error)?
            {
                subscription(&mut answer, &sub, project.0, Some(task));
            }
            Ok(answer)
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inherited_subscription_and_reaction_boundaries() {
        let mut row = json!({});
        subscription(
            &mut row,
            &json!({"id":81,"entity":"project","entity_id":105}),
            12,
            None,
        );
        assert_eq!(
            row["subscription"],
            json!({"entity":"project","inherited":true})
        );
        reactions(
            &mut row,
            &json!({"💡":[{"id":2,"email":"secret@example.test"},{"id":3}],"🎯":[{"id":4}]}),
            1,
        );
        assert_eq!(row["reaction_count"], 3);
        assert_eq!(row["reaction_details_omitted"], true);
        assert!(!row.to_string().contains("email"));
        assert_eq!(
            row["reactions"]
                .as_object()
                .unwrap()
                .values()
                .map(|x| x.as_array().unwrap().len())
                .sum::<usize>(),
            1
        );
    }
}
