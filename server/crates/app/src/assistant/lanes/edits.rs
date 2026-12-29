//! The preview and commit paths use the same ACL, project locks and
//! snapshot. Do not retain transactions while waiting for user approval.
use super::*;
use crate::access::TaskEvent;
use crate::mutations::targets;
use placement::Position;

enum Change {
    Save(Option<BucketId>, board::Change, Option<usize>),
    Move(TaskId, BucketId, Vec<targets::Target>, Vec<i64>),
    Policy(TaskId),
    Links(i64, i64),
    Remove(BucketId, BucketId),
    Order(order::Change),
}

// The tool carries the path and body in one object. Keep the approved
// arguments intact, and pass only the body through the strict HTTP parser.
fn order_request(args: &Value) -> ToolResult<order::Change> {
    let mut body = args.clone();
    let fields = body.as_object_mut().ok_or(ToolError::Invalid)?;
    fields.remove("project_id");
    fields.remove("view_id");
    serde_json::from_value(body).map_err(|_| ToolError::Invalid)
}
struct Checked {
    tx: Tx,
    p: ProjectId,
    v: ViewId,
    plan: Plan,
    change: Change,
}
struct Layout {
    rows: Vec<Value>,
    default: i64,
    done: i64,
}
impl Layout {
    fn lane(&self, id: i64) -> ToolResult<&Value> {
        self.rows
            .iter()
            .find(|r| r["id"] == id)
            .ok_or(ToolError::Missing)
    }
    fn title(&self, id: i64) -> Value {
        self.lane(id)
            .map(|row| row["title"].clone())
            .unwrap_or_default()
    }
    fn fallback(&self) -> i64 {
        if self.default > 0 && self.lane(self.default).is_ok() {
            return self.default;
        }
        self.rows
            .first()
            .and_then(|row| row["id"].as_i64())
            .unwrap_or_default()
    }
    fn change(&self, args: &Value, id: Option<BucketId>, after: &mut Value) -> ToolResult<Change> {
        let row = if let Some(row_id) = id {
            if !["title", "after_bucket_id", "limit"]
                .iter()
                .any(|key| args.get(key).is_some())
            {
                return Err(ToolError::Invalid);
            }
            self.lane(row_id.0)?
        } else {
            if self.rows.len() >= 100 {
                return Err(ToolError::Conflict);
            }
            &Value::Null
        };
        let title = args
            .get("title")
            .unwrap_or(&row["title"])
            .as_str()
            .ok_or(ToolError::Invalid)?
            .trim();
        let limit = int(args, "limit", row["limit"].as_i64().unwrap_or_default())?;
        let anchor = args
            .get("after_bucket_id")
            .map(|_| int(args, "after_bucket_id", 0))
            .transpose()?;
        let position = if id.is_none() || anchor.is_some() {
            Some(Position::new(&self.rows, id.map(|b| b.0), anchor)?)
        } else {
            None
        };
        let edit = board::Change {
            title: title.into(),
            limit: Some(limit),
            position: position.as_ref().and_then(|p| p.value),
        };
        edit.validate().map_err(map_error)?;
        after["title"] = title.into();
        after["limit"] = limit.into();
        if let Some(pos) = position.as_ref() {
            after["order"] = (pos.index + 1).into();
        }
        Ok(Change::Save(id, edit, position.map(|p| p.index)))
    }
}
async fn locked(
    app: &Application,
    actor: &Actor,
    call: &Call,
    args: &Value,
) -> ToolResult<Checked> {
    let name = call.function.name.as_str();
    let p = project(args)?;
    let v = ViewId(number(args, "view_id")?);
    let task = args
        .get("task_id")
        .map(|_| number(args, "task_id").map(TaskId))
        .transpose()?;
    let (mut tx, saved_filters) = if let Some(t) = task {
        mutations::begin_move(app, actor, t, p)
            .await
            .map_err(map_error)?
    } else {
        (
            board::saved::write(app, actor, p)
                .await
                .map_err(map_error)?,
            Vec::new(),
        )
    };
    if name == "reorder_view_tasks" {
        let request = order_request(args)?;
        let units = request.checked_count().map_err(map_error)?;
        let before = order::proposed(&mut tx, p, v, &request)
            .await
            .map_err(map_error)?;
        let version = before["order_version"]
            .as_str()
            .ok_or(ToolError::Invalid)?
            .to_owned();
        return Ok(Checked {
            tx,
            p,
            v,
            plan: Plan {
                project_ids: vec![p.0],
                units,
                before,
                after: args.clone(),
                version,
            },
            change: Change::Order(request),
        });
    }
    let lane = board::manual(&mut tx, p, v).await.map_err(map_error)?;
    let mut rows = board::buckets(&mut tx, p, v).await.map_err(map_error)?;
    let saved = if p.0 < -1 {
        let members = board::saved::members(app, actor, &mut tx, p, v)
            .await
            .map_err(map_error)?;
        members.fill(&mut rows);
        Some(members)
    } else {
        None
    };
    let layout = Layout {
        rows,
        default: lane.default_id.0,
        done: lane.done_id.0,
    };
    let mut before = json!({"project_id":p,"view_id":v,"default_bucket_id":layout.default,"done_bucket_id":layout.done});
    let mut after = args.clone();
    let id = || number(args, "bucket_id").map(BucketId);
    let mut members = Vec::<i64>::new();
    if let Some(task) = task {
        let projected = saved
            .as_ref()
            .map(|m| m.require(task))
            .transpose()
            .map_err(map_error)?;
        let item = tasks::one(&mut tx, actor, task).await.map_err(map_error)?;
        before["task"] = read::card(&item);
        if item["routine"]["enabled"] == true {
            before["task"]["active_routine"] = true.into();
        }
        before["policy"] = mutations::inspect_policy(&mut tx, task, v)
            .await
            .map_err(map_error)?;
        if let Some((_, b)) = projected {
            before["policy"]["bucket_id"] = json!(b);
        }
    }
    let change = match name {
        "create_bucket" => layout.change(args, None, &mut after)?,
        "update_bucket" => {
            let b = id()?;
            before["bucket"] = summary(layout.lane(b.0)?);
            let at = layout
                .rows
                .iter()
                .position(|row| row["id"] == b.0)
                .ok_or(ToolError::Missing)?;
            before["bucket"]["order"] = (at + 1).into();
            before["bucket"]["after_bucket_id"] = if at == 0 {
                0.into()
            } else {
                layout.rows[at - 1]["id"].clone()
            };
            layout.change(args, Some(b), &mut after)?
        }
        "delete_bucket" => {
            let b = id()?;
            let row = layout.lane(b.0)?;
            if layout.rows.len() <= 1 {
                return Err(ToolError::Conflict);
            }
            let target = layout.fallback();
            if b.0 == target && row["count"] != 0 {
                return Err(ToolError::Conflict);
            }
            let next = if b.0 == target {
                layout
                    .rows
                    .iter()
                    .find_map(|r| r["id"].as_i64().filter(|n| *n != b.0))
                    .ok_or(ToolError::Conflict)?
            } else {
                target
            };
            members = if let Some(saved) = saved.as_ref() {
                saved.ids(b)
            } else {
                sqlx::query_scalar("SELECT t.id FROM tasks t JOIN task_buckets tb ON tb.task_id=t.id AND tb.project_view_id=$2 WHERE t.project_id=$1 AND tb.bucket_id=$3 AND t.deleted_at IS NULL ORDER BY t.id").bind(p).bind(v).bind(b).fetch_all(&mut *tx).await.map_err(|_|ToolError::Unavailable)?
            };
            before["bucket"] = summary(row);
            after["moved_task_count"] = members.len().into();
            after["destination_bucket_id"] = next.into();
            after["destination_title"] = layout.lane(next)?["title"].clone();
            after["clears_default"] = (b.0 == layout.default).into();
            after["clears_done"] = (b.0 == layout.done).into();
            after["tasks_preserved"] = true.into();
            Change::Remove(b, BucketId(next))
        }
        "set_view_buckets" => {
            if saved.is_none()
                && Access::load(&mut tx, actor)
                    .await
                    .map_err(map_error)?
                    .permission(p)
                    .map_err(map_error)?
                    != 2
            {
                return Err(ToolError::Denied);
            }
            if args.get("default_bucket_id").is_none() && args.get("done_bucket_id").is_none() {
                return Err(ToolError::Invalid);
            }
            let default = int(args, "default_bucket_id", layout.default)?;
            let done = int(args, "done_bucket_id", layout.done)?;
            for id in [default, done] {
                if id > 0 {
                    layout.lane(id)?;
                }
            }
            if default > 0 && default == done {
                return Err(ToolError::Invalid);
            }
            after["default_bucket_id"] = default.into();
            after["done_bucket_id"] = done.into();
            before["default_title"] = layout.title(layout.default);
            before["done_title"] = layout.title(layout.done);
            after["default_title"] = layout.title(default);
            after["done_title"] = layout.title(done);
            Change::Links(default, done)
        }
        "move_task_to_bucket" => {
            let t = task.ok_or(ToolError::Invalid)?;
            let b = id()?;
            let row = layout.lane(b.0)?;
            before["bucket_id"] = before["policy"]["bucket_id"].clone();
            after["bucket_title"] = row["title"].clone();
            after["enters_done"] = (layout.done == b.0).into();
            let from = BucketId(before["bucket_id"].as_i64().ok_or(ToolError::Missing)?);
            let done = before["task"]["done"].as_bool().ok_or(ToolError::Missing)?;
            before["bucket_title"] = layout.title(from.0);
            let mut target = b;
            let (effect, completed) = if from == b {
                ("unchanged", done)
            } else if b.0 == layout.done && !done {
                match mutations::repeat_destination(&mut tx, t, &lane, from)
                    .await
                    .map_err(map_error)?
                {
                    Some(returned) => {
                        target = returned;
                        ("advance", false)
                    }
                    None => ("complete", true),
                }
            } else if from.0 == layout.done && done {
                ("reopen", false)
            } else {
                ("move", done)
            };
            if before["task"]["active_routine"] == true && completed != done {
                return Err(ToolError::Conflict);
            }
            after["effect"] = effect.into();
            after["target_bucket_id"] = target.0.into();
            after["target_title"] = layout.title(target.0);
            after["done"] = completed.into();
            if from != target {
                if let Some(saved) = saved.as_ref() {
                    let target_row = layout.lane(target.0)?;
                    mutations::require_capacity(
                        (
                            target_row["limit"].as_i64().unwrap_or_default(),
                            saved.count(target),
                        ),
                        1,
                    )
                    .map_err(map_error)?;
                } else {
                    mutations::check_capacity(&mut tx, v, target, p, t)
                        .await
                        .map_err(map_error)?;
                }
            }
            // Preview the real board moves that this actor may review. A
            // filter owner's private placement is maintained at commit.
            let others = if matches!(effect, "advance" | "complete") {
                let real = ProjectId(number(&before["task"], "project_id")?);
                if p.0 > 0 && real != p {
                    return Err(ToolError::Denied);
                }
                targets::preview_others(&mut tx, t, real, v, effect == "advance")
                    .await
                    .map_err(map_error)?
            } else {
                Vec::new()
            };
            after["other_board_count"] = others.len().into();
            Change::Move(t, b, others, saved_filters)
        }
        "set_task_repeat_bucket" => {
            let target = int(args, "repeat_return_bucket_id", 0)?;
            match args["repeat_return_mode"].as_str() {
                Some("bucket") if target > 0 && target != layout.done => {
                    after["bucket_title"] = layout.lane(target)?["title"].clone();
                }
                Some("default" | "keep") if target == 0 => {}
                _ => return Err(ToolError::Invalid),
            };
            Change::Policy(task.ok_or(ToolError::Invalid)?)
        }
        _ => return Err(ToolError::Denied),
    };
    let mut hash = Sha256::new();
    hash.update(json!([name, actor.id(), args, before, after]).to_string());
    if let Change::Move(_, _, rows, _) = &change {
        // A reconfiguration can preserve the count while changing the
        // actual destination. Bind all identities, disclose only the count.
        hash.update(json!(rows).to_string());
    }
    for r in &layout.rows {
        hash.update(summary(r).to_string())
    }
    for id in members {
        hash.update(id.to_le_bytes())
    }
    let version = format!("{:x}", hash.finalize());
    let plan = Plan {
        // An account-level board never satisfies a project allow-list.
        project_ids: if p.0 < -1 { vec![] } else { vec![p.0] },
        before,
        after,
        units: 1,
        version,
    };
    Ok(Checked {
        tx,
        p,
        v,
        change,
        plan,
    })
}
fn summary(row: &Value) -> Value {
    read::pick(
        row,
        &["id", "title", "limit", "position", "count", "updated"],
    )
}
pub(in crate::assistant) async fn prepare(
    app: &Application,
    principal: &Principal,
    call: &Call,
    args: &Value,
) -> ToolResult<Plan> {
    let checked = locked(app, &Actor(principal.clone()), call, args).await?;
    checked
        .tx
        .rollback()
        .await
        .map_err(|_| ToolError::Unavailable)?;
    Ok(checked.plan)
}
pub(in crate::assistant) async fn execute(
    app: &Application,
    principal: &Principal,
    call: &Call,
    args: Value,
    plan: &Plan,
    op: Uuid,
) -> ToolResult<Value> {
    let actor = Actor(principal.clone());
    let Checked {
        mut tx,
        p,
        v,
        change,
        plan: actual,
    } = locked(app, &actor, call, &args).await?;
    if op.is_nil() || &actual != plan {
        return Err(ToolError::Conflict);
    }
    let ordered = matches!(change, Change::Order(_));
    let mut updated = None;
    let mut receipt = match change {
        Change::Order(request) => order::apply(&mut tx, p, v, request)
            .await
            .map_err(map_error)?,
        Change::Save(id, req, at) => {
            let mut item = if let Some(b) = id {
                board::update_in(&mut tx, p, v, b, req).await
            } else {
                board::create_in(&mut tx, actor.id(), p, v, req).await
            }
            .map_err(map_error)?;
            if p.0 < -1 {
                board::saved::members(app, &actor, &mut tx, p, v)
                    .await
                    .map_err(map_error)?
                    .fill(std::slice::from_mut(&mut item));
            }
            let lanes = board::buckets(&mut tx, p, v).await.map_err(map_error)?;
            let index = lanes
                .iter()
                .position(|b| b["id"] == item["id"])
                .ok_or(ToolError::Conflict)?;
            if at.is_some_and(|want| want != index)
                || item["title"] != plan.after["title"]
                || item["limit"] != plan.after["limit"]
            {
                return Err(ToolError::Conflict);
            }
            let mut receipt =
                json!({"bucket_id":item["id"],"bucket":summary(&item),"order":index+1});
            receipt["bucket"]["order"] = (index + 1).into();
            if id.is_some() {
                receipt["previous"] = read::pick(
                    &plan.before["bucket"],
                    &["title", "limit", "after_bucket_id"],
                );
            }
            receipt["buckets"] = lanes
                .iter()
                .enumerate()
                .map(|(i, lane)| {
                    let mut row = read::pick(lane, &["id", "title", "limit"]);
                    row["order"] = (i + 1).into();
                    row
                })
                .collect();
            receipt
        }
        Change::Remove(b, target) => {
            let got = board::remove_in(&mut tx, p, v, b)
                .await
                .map_err(map_error)?;
            if got != target {
                return Err(ToolError::Conflict);
            }
            let leftovers = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT FROM task_buckets WHERE project_view_id=$1 AND bucket_id=$2)",
            )
            .bind(v)
            .bind(b)
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| ToolError::Unavailable)?;
            if leftovers {
                return Err(ToolError::Conflict);
            }
            let view = board::manual(&mut tx, p, v).await.map_err(map_error)?;
            let mut result = plan.after.clone();
            result["deleted_bucket_id"] = json!(b);
            result["deleted_bucket_title"] = plan.before["bucket"]["title"].clone();
            result["tasks_moved"] = plan.after["moved_task_count"].clone();
            result["tasks_deleted"] = 0.into();
            result["view"] =
                json!({"default_bucket_id":view.default_id,"done_bucket_id":view.done_id});
            if result["tasks_moved"] != 0 {
                result["moved_to_bucket"] =
                    json!({"id":target,"title":plan.after["destination_title"]});
            }
            result
        }
        Change::Links(default, done) => {
            let changed=sqlx::query("UPDATE project_views SET default_bucket_id=$3,done_bucket_id=$4,updated=clock_timestamp() WHERE project_id=$1 AND id=$2").bind(p).bind(v).bind(default).bind(done).execute(&mut *tx).await.map_err(|_|ToolError::Unavailable)?;
            let got = board::manual(&mut tx, p, v).await.map_err(map_error)?;
            if changed.rows_affected() != 1 || got.default_id.0 != default || got.done_id.0 != done
            {
                return Err(ToolError::Conflict);
            }
            let title = sqlx::query_scalar::<_, String>(
                "SELECT title FROM project_views WHERE id=$1 AND project_id=$2",
            )
            .bind(v)
            .bind(p)
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| ToolError::Unavailable)?;
            let mut result = plan.after.clone();
            result["previous"] = read::pick(&plan.before, &["default_bucket_id", "done_bucket_id"]);
            result["view"] = json!({"id":v,"title":title,"default_bucket_id":default,"default_bucket_title":plan.after["default_title"],"done_bucket_id":done,"done_bucket_title":plan.after["done_title"]});
            result
        }
        Change::Move(task, b, others, saved_filters) => {
            let req = serde_json::from_value(args).map_err(|_| ToolError::Invalid)?;
            let moved = mutations::move_in(app, &actor, &mut tx, (p, v, b), req, &saved_filters)
                .await
                .map_err(map_error)?;
            let saved = mutations::inspect_policy(&mut tx, task, v)
                .await
                .map_err(map_error)?;
            let item = tasks::one(&mut tx, &actor, task).await.map_err(map_error)?;
            if saved["bucket_id"] != moved["bucket_id"]
                || moved["bucket_id"] != plan.after["target_bucket_id"]
                || item["done"] != plan.after["done"]
            {
                return Err(ToolError::Conflict);
            }
            if moved["task"].is_object() {
                updated = Some(task);
            }
            targets::verify(&mut tx, task, &others)
                .await
                .map_err(map_error)?;
            json!({"task_id":task,"bucket_id":moved["bucket_id"],"requested_bucket_id":b,"task":read::card(&item),
                "previous_bucket_id":plan.before["bucket_id"],"bucket":{"id":moved["bucket_id"],"title":plan.after["target_title"]},
                "effects":effects(plan),"other_board_count":others.len()})
        }
        Change::Policy(task) => {
            updated = Some(task);
            let changed = mutations::apply_policy(&mut tx, p, task, v, args)
                .await
                .map_err(map_error)?;
            let saved = mutations::inspect_policy(&mut tx, task, v)
                .await
                .map_err(map_error)?;
            for key in ["repeat_return_mode", "repeat_return_bucket_id"] {
                if changed[key] != saved[key] {
                    return Err(ToolError::Conflict);
                }
            }
            let mut result = saved.clone();
            result["repeat_bucket"] = saved;
            result["task"] = plan.before["task"].clone();
            result
        }
    };
    receipt["success"] = true.into();
    receipt["operation_id"] = json!(op);
    receipt["project_id"] = json!(p);
    receipt["view_id"] = json!(v);
    receipt["verified"] = true.into();
    principal
        .revalidate(&mut tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    tx.commit().await.map_err(|_| ToolError::Unknown)?;
    if ordered {
        order::audit(app, &actor, &receipt);
    }
    if let Some(task) = updated {
        app.audit(&actor, TaskEvent::Updated(task.0));
    }
    Ok(receipt)
}

fn effects(plan: &Plan) -> Vec<&'static str> {
    let out = &plan.after;
    let also = out["other_board_count"].as_u64().unwrap_or_default() > 0;
    match out["effect"].as_str() {
        Some("unchanged") => vec!["already_in_bucket"],
        Some("advance") => {
            let mut result = vec!["repeating_task_advances_dates"];
            result.push(if out["target_bucket_id"] == plan.before["bucket_id"] {
                "stays_in_current_bucket"
            } else if out["target_bucket_id"] == plan.before["default_bucket_id"] {
                "returns_to_default_bucket"
            } else {
                "returns_to_configured_bucket"
            });
            if also {
                result.push("also_returns_on_other_views");
            }
            result
        }
        Some("complete") if also => vec![
            "marks_task_done",
            "also_moves_into_done_bucket_of_other_views",
        ],
        Some("complete") => vec!["marks_task_done"],
        Some("reopen") => vec!["reopens_task"],
        _ => vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reorder_tool_keeps_authorized_path_out_of_strict_change_body() {
        let mut args = json!({
            "project_id":8,"view_id":12,"bucket_id":9,
            "task_ids":[7,5],"after_task_id":1,"before_task_id":4,
            "order_version":"a".repeat(64)
        });
        let saved = args.clone();
        let change = order_request(&args).unwrap();
        assert_eq!(change.checked_count().unwrap(), 2);
        assert_eq!(args, saved);
        assert!(serde_json::from_value::<order::Change>(args.clone()).is_err());
        args["unexpected"] = json!(true);
        assert!(order_request(&args).is_err());
    }

    #[test]
    fn malformed_anchor_or_oversized_reorder_stays_invalid() {
        let mut args = json!({"task_ids":[4],"order_version":"b".repeat(64)});
        assert_eq!(order_request(&args).unwrap().checked_count().unwrap(), 1);
        args["before_task_id"] = json!(-1);
        assert!(order_request(&args).unwrap().checked_count().is_err());
        args["before_task_id"] = json!(0);
        args["task_ids"] = json!((1..=101).collect::<Vec<i64>>());
        assert!(order_request(&args).unwrap().checked_count().is_err());
    }
}
