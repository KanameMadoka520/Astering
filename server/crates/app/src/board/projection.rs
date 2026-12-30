//! Filter columns are virtual, indexed from zero. A task may belong to more
//! than one column. They never participate in manual moves or WIP accounting.
use super::*;
use crate::projects::favorites;
use sqlx::{Postgres, QueryBuilder};

type Query = QueryBuilder<Postgres>;

pub(crate) fn apply(q: &mut Query, source: &Value, v: ViewId, zone: &str) -> Result<()> {
    apply_view(
        q,
        source,
        v,
        zone,
        source["filter_include_nulls"].as_bool().unwrap_or(false),
        None,
    )
}

fn apply_view(
    q: &mut Query,
    source: &Value,
    v: ViewId,
    zone: &str,
    nulls: bool,
    columns: Option<&[Value]>,
) -> Result<()> {
    tasks::filter::search(q, source["s"].as_str().unwrap_or_default());
    tasks::filter::add_in_view(
        q,
        source["filter"].as_str().unwrap_or_default(),
        nulls,
        Some(v.0),
        zone,
        columns,
    )
}

pub(super) async fn cards(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v)): Path<(ProjectId, ViewId)>,
    headers: axum::http::HeaderMap,
    RawQuery(q): RawQuery,
) -> Result<impl axum::response::IntoResponse> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let shared = shared_requested(&headers);
    let subset = if shared {
        Slice::SharedDescriptions
    } else {
        Slice::All
    };
    let (_, lanes) = select(&app, &actor, p, v, page, subset).await?;
    let mut body = json!({"total": lanes.len()});
    body["items"] = Value::Array(lanes);
    if shared {
        body["shared_relation_descriptions"] = true.into();
    }
    Ok((
        [(axum::http::header::VARY, "X-Astering-Board")],
        app.envelope("BucketsWithTasksBodyBody", body),
    ))
}

fn shared_requested(headers: &axum::http::HeaderMap) -> bool {
    let mut values = headers.get_all("x-astering-board").iter();
    values.next().is_some_and(|v| v == "shared-descriptions-v1") && values.next().is_none()
}
pub(crate) async fn legacy_groups(
    app: &Application,
    actor: &SharedActor,
    p: ProjectId,
    v: ViewId,
    page: Page,
) -> Result<Json<Value>> {
    let (_, lanes) = select(app, actor, p, v, page, Slice::All).await?;
    let total = lanes.len();
    Ok(Json(
        json!({"items":lanes,"total":total,"total_pages":usize::from(total>0)}),
    ))
}
enum Slice {
    All,
    SharedDescriptions,
    Metadata,
    One(i64),
}
pub(crate) async fn inspect(
    app: &Application,
    actor: &dyn Subject,
    p: ProjectId,
    v: ViewId,
    page: Page,
    lane: Option<i64>,
) -> Result<(Value, Vec<Value>)> {
    select(
        app,
        actor,
        p,
        v,
        page,
        lane.map_or(Slice::Metadata, Slice::One),
    )
    .await
}
async fn select(
    app: &Application,
    actor: &dyn Subject,
    p: ProjectId,
    v: ViewId,
    page: Page,
    subset: Slice,
) -> Result<(Value, Vec<Value>)> {
    let (mut tx, scope) = app.snapshot(actor).await?;
    let (mut saved, favorite) = match p.0 {
        -1 => (
            None,
            Some(favorites::stored_board_owner(&mut tx, actor, v).await?),
        ),
        ..-1 => (
            Some(crate::filters::owned_rule(&mut tx, saved::owner(actor)?, p).await?),
            None,
        ),
        _ => {
            scope.read_tasks(p)?;
            (None, None)
        }
    };
    let (mode,preset,config,title,default,done)=sqlx::query_as::<_,(i32,Option<Value>,Option<Value>,String,i64,i64)>(
        "SELECT coalesce(bucket_configuration_mode,0),filter,bucket_configuration,title,COALESCE(default_bucket_id,0),COALESCE(done_bucket_id,0) FROM project_views
         WHERE id=$1 AND project_id=$2")
        .bind(v).bind(p).fetch_optional(&mut *tx).await?.ok_or_else(Problem::no_view)?;
    if mode == 0 {
        return Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            0,
            "This view has no buckets. Use the view task list.",
        ));
    }
    let view = json!({"id":v,"title":title,"default_bucket_id":default,"done_bucket_id":done,"bucket_configuration_mode":if mode==1{"manual"}else{"filter"}});
    let zone = tasks::timezone(&mut tx, app, actor, page.get("filter_timezone")).await?;
    zone.parse::<chrono_tz::Tz>()
        .map_err(|_| Problem::invalid())?;
    // Rank narrow IDs once across the view. Load full cards for the visible
    // slice only. COUNT is evaluated before pagination, including deep pages.
    let mut query=Query::new("SELECT bucket_id,id,total FROM (
        SELECT b.bucket_id,t.id,row_number() OVER (PARTITION BY b.bucket_id ORDER BY pos.position,t.id) AS seq,
        count(*) OVER (PARTITION BY b.bucket_id) AS total
        FROM tasks t LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id=");
    query.push_bind(v);
    let nulls = crate::filters::Nulls::resolve(&page, preset.as_ref(), saved.as_mut())?;
    let columns = (mode == 2).then(|| {
        config
            .as_ref()
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default()
    });
    let mut lanes = match mode {
        1 => {
            let lanes = buckets(&mut tx, p, v).await?;
            if saved.is_some() {
                // A new match or grant may not have a stored placement yet.
                let first = lanes
                    .first()
                    .and_then(|r| r["id"].as_i64())
                    .unwrap_or_default();
                let fallback = if lanes.iter().any(|r| r["id"] == default) {
                    default
                } else {
                    first
                };
                let done = if lanes.iter().any(|r| r["id"] == done) {
                    done
                } else {
                    0
                };
                query
                    .push(" LEFT JOIN task_buckets tb ON tb.task_id=t.id AND tb.project_view_id=")
                    .push_bind(v)
                    .push(" CROSS JOIN LATERAL (VALUES (");
                saved::bucket_expression(&mut query, fallback, done);
                query.push(")) AS b(bucket_id)");
            } else {
                query
                    .push(" JOIN task_buckets b ON b.task_id=t.id AND b.project_view_id=")
                    .push_bind(v);
            }
            lanes
        }
        2 => {
            let configs = columns.unwrap_or_default();
            if configs.len() > 50 {
                return Err(Problem::invalid());
            }
            if configs.is_empty() {
                return Ok((view, vec![]));
            }
            let creator=sqlx::query("SELECT id AS author_id,username,name,created AS author_created,updated AS author_updated
                FROM users WHERE id=$1 UNION ALL SELECT -id,'link-share-'||id,name,created,updated FROM link_shares
                WHERE -id=$1 AND project_id=$2")
                .bind(actor.id()).bind(p).fetch_optional(&mut *tx).await?.as_ref().map(tasks::user).transpose()?;
            let at = stamp(Some(chrono::Utc::now().naive_utc()));
            let mut out = Vec::with_capacity(configs.len());
            query.push(" JOIN LATERAL (VALUES ");
            for (id, column) in configs.iter().enumerate() {
                if id > 0 {
                    query.push(",");
                }
                query.push("(").push_bind(id as i64).push(",TRUE");
                if !column["filter"].is_object() {
                    return Err(Problem::invalid());
                }
                let rule = &column["filter"];
                apply_view(
                    &mut query,
                    rule,
                    v,
                    &zone,
                    nulls.view || rule["filter_include_nulls"] == true,
                    None,
                )?;
                query.push(")");
                out.push(json!({"id":id,"position":id,"project_view_id":v,"limit":0,"title":column["title"],
                    "created_by":creator,"created":at,"updated":at}));
            }
            query.push(") AS b(bucket_id,included) ON b.included");
            out
        }
        _ => return Err(Problem::unsupported()),
    };
    if saved.is_some() || favorite.is_some() {
        query
            .push(" WHERE t.deleted_at IS NULL AND t.project_id=ANY(")
            .push_bind(scope.ids())
            .push(")");
        if let Some(rule) = saved {
            rule.apply_in_view(&mut query, Some(v), &zone, columns)?;
        }
        if let Some(uid) = favorite {
            favorites::restrict(&mut query, uid);
        }
    } else {
        query
            .push(" WHERE t.deleted_at IS NULL AND t.project_id=")
            .push_bind(p);
    }
    if let Some(preset) = preset {
        apply_view(&mut query, &preset, v, &zone, nulls.view, columns)?;
    }
    tasks::filter::search(&mut query, page.get("q"));
    tasks::filter::add_in_view(
        &mut query,
        page.get("filter"),
        nulls.request,
        Some(v.0),
        &zone,
        columns,
    )?;
    if let Slice::One(id) = subset {
        query.push(" AND b.bucket_id=").push_bind(id);
    }
    let rows = query
        .push(") ranked WHERE (seq>")
        .push_bind(page.offset)
        .push(" AND seq-")
        .push_bind(page.offset)
        .push("<=")
        .push_bind(if matches!(subset, Slice::Metadata) {
            0
        } else {
            page.size
        })
        .push(") OR seq=1 ORDER BY bucket_id,seq")
        .build_query_as::<(i64, i64, i64)>()
        .fetch_all(&mut *tx)
        .await?;
    let lane_index: std::collections::BTreeMap<_, _> = lanes
        .iter()
        .enumerate()
        .filter_map(|(i, l)| l["id"].as_i64().map(|id| (id, i)))
        .collect();
    for lane in &mut lanes {
        lane["count"] = 0.into();
    }
    let mut keys = Vec::new();
    for (lid, id, count) in rows {
        let Some(index) = lane_index.get(&lid) else {
            continue;
        };
        let lane = &mut lanes[*index];
        let is_head = lane["count"] == 0;
        lane["count"] = count.into();
        if (!is_head || page.offset == 0) && !matches!(subset, Slice::Metadata) {
            keys.push((*index, lid, id));
        }
    }
    let mut ids: Vec<_> = keys.iter().map(|(_, _, id)| *id).collect();
    if mode == 2 {
        ids.sort_unstable();
        ids.dedup();
    }
    let mut items = tasks::hydrate(&mut tx, &scope, actor, &ids, Some(v), &page).await?;
    crate::time_entries::expand(app, &mut tx, actor, &page, &mut items).await?;
    tx.commit().await?;
    if matches!(subset, Slice::SharedDescriptions) {
        share_descriptions(&ids, &mut items);
    }
    for (index, lid, id) in keys {
        if let Some(mut item) = if mode == 2 {
            items.get(&id).cloned()
        } else {
            items.remove(&id)
        } {
            item["bucket_id"] = lid.into();
            tasks::append(&mut lanes[index], "tasks", item);
        }
    }
    Ok((view, lanes))
}

// Only top-level cards from this authorized page can supply text. Keep
// off-page targets self-contained, including across filters and projects.
// Borrow each group in turn so the index never copies the long strings.
fn share_descriptions(ids: &[i64], cards: &mut std::collections::BTreeMap<i64, Value>) {
    // The Web client uses JS numbers. Never introduce an ambiguous reference.
    let safe_id = |id: &i64| (1..=9_007_199_254_740_991).contains(id);
    for source in ids {
        let Some(groups) = cards
            .get_mut(source)
            .and_then(|card| card.get_mut("related_tasks"))
            .and_then(Value::as_object_mut)
            .filter(|m| !m.is_empty())
        else {
            continue;
        };
        let mut groups = std::mem::take(groups);
        for related in groups
            .values_mut()
            .filter_map(Value::as_array_mut)
            .flatten()
        {
            let Some(top) = related["id"]
                .as_i64()
                .filter(safe_id)
                .and_then(|id| cards.get(&id))
            else {
                continue;
            };
            if top["project_id"].as_i64().filter(safe_id).is_some()
                && top["project_id"] == related["project_id"]
                && top["description"]
                    .as_str()
                    .is_some_and(|text| !text.is_empty())
                && top["description"] == related["description"]
                && let Some(row) = related.as_object_mut()
            {
                row.remove("description");
            }
        }
        // The map of cards was borrowed immutably while processing the groups.
        if let Some(card) = cards.get_mut(source) {
            card["related_tasks"] = Value::Object(groups);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sharing_requires_one_supported_header() {
        let mut headers = axum::http::HeaderMap::new();
        let key = "x-astering-board";
        assert!(!shared_requested(&headers));
        headers.insert(key, "shared-descriptions-v2".parse().unwrap());
        assert!(!shared_requested(&headers));
        headers.insert(key, "shared-descriptions-v1".parse().unwrap());
        assert!(shared_requested(&headers));
        headers.append(key, "shared-descriptions-v1".parse().unwrap());
        assert!(!shared_requested(&headers));
    }

    #[test]
    fn only_identical_nonempty_text_on_the_same_page_is_shared() {
        let top = json!({"id":8,"project_id":2,"title":"Parent","description":"同一份"});
        let peers = json!([
            {"id":9,"project_id":2,"description":"同一份"},
            {"id":8,"project_id":7,"description":"同一份"},
            {"id":8,"project_id":2,"description":"短版"},
            {"id":8,"project_id":2,"description":""},
            {"id":10,"project_id":2,"description":""}
        ]);
        let child = json!({"id":1,"related_tasks":{"parenttask":[top],"related":peers,"old":null}});
        let mut cards = std::collections::BTreeMap::from([
            (1, child),
            (8, top.clone()),
            (10, json!({"id":10,"project_id":2,"description":""})),
        ]);
        share_descriptions(&[1, 8, 10], &mut cards);
        assert_eq!(cards[&8], top);
        let groups = &cards[&1]["related_tasks"];
        assert_eq!(groups["related"], peers);
        assert!(groups["old"].is_null());
        assert_eq!(
            groups["parenttask"],
            json!([{"id":8,"project_id":2,"title":"Parent"}])
        );
    }
}
