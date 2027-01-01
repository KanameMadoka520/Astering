use super::*;
use crate::{assistant::map_error, drive::chat_images};
use astering_conversations::wellness_attachment_ids;
use chrono::Timelike;
use entries::Edit;
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    id: Option<i64>,
    expected_revision: Option<i64>,
    kind: Option<String>,
    description: Option<String>,
    kcal: Option<i32>,
    water_ml: Option<i32>,
    attachment_id: Option<String>,
    attachment_ids: Option<Vec<String>>,
    local_time: Option<String>,
    clear_photo: Option<bool>,
    clear_kcal: Option<bool>,
}

impl Change {
    fn parse(name: &str, args: &Value) -> Result<Self> {
        let fields = args.as_object().ok_or_else(Problem::invalid)?;
        let edit: Self = serde_json::from_value(args.clone()).map_err(|_| Problem::invalid())?;
        let valid = match name {
            "log_wellness" => {
                edit.id.is_none()
                    && edit.expected_revision.is_none()
                    && edit.kind.is_some()
                    && edit.clear_photo.is_none()
                    && edit.clear_kcal.is_none()
            }
            "update_wellness_entry" | "delete_wellness_entry" => {
                edit.id.is_some_and(|id| id > 0)
                    && edit.expected_revision.is_some_and(|rev| rev > 0)
                    && ((name == "delete_wellness_entry") == (fields.len() == 2))
            }
            _ => return Err(Problem::denied()),
        };
        if !valid
            || fields.values().any(Value::is_null)
            || edit
                .water_ml
                .is_some_and(|value| !(1..=5000).contains(&value))
            || edit.clear_kcal == Some(true) && edit.kcal.is_some()
        {
            return Err(Problem::invalid());
        }
        wellness_attachment_ids(args).map_err(|_| Problem::invalid())?;
        Ok(edit)
    }

    fn attachments(&self) -> &[String] {
        self.attachment_ids
            .as_deref()
            .unwrap_or(self.attachment_id.as_slice())
    }

    fn check_sources(&self, actor: &Actor, sources: &[ChatImage]) -> Result<()> {
        let ids = self.attachments();
        if ids.len() != sources.len()
            || ids
                .iter()
                .zip(sources)
                .any(|(id, image)| !image.matches(&actor.0, id))
        {
            return Err(Problem::denied());
        }
        Ok(())
    }

    fn proposal(&self, current: Option<&Entry>, tz: Tz, now: DateTime<Utc>) -> Result<Proposal> {
        let kind = self
            .kind
            .as_deref()
            .or_else(|| current.map(|entry| entry.kind.as_str()))
            .ok_or_else(Problem::invalid)?;
        let water = kind == "water";
        let creating = current.is_none();
        let attachments = self.attachments().len();
        if current.is_some_and(|entry| (entry.kind == "water") != water)
            || (!water && !creating && self.water_ml.is_some())
            || (water
                && (attachments > 0
                    || self.clear_photo == Some(true)
                    || self.clear_kcal == Some(true)))
        {
            return Err(Problem::invalid());
        }
        let photo_count = if self.clear_photo == Some(true) {
            0
        } else {
            current
                .map_or(0, |row| row.photo_count)
                .max(attachments as i64)
        };
        let default_time = current.map_or(now, |e| e.logged_at);
        let mut edit = Edit {
            client_id: creating.then(|| Uuid::new_v4().to_string()),
            revision: self.expected_revision,
            kind: kind.into(),
            description: self
                .description
                .clone()
                .or_else(|| current.map(|e| e.description.clone()))
                .unwrap_or_default(),
            kcal: if self.clear_kcal == Some(true) {
                None
            } else {
                self.kcal.or_else(|| current.and_then(|e| e.kcal))
            },
            local_time: self
                .local_time
                .clone()
                .unwrap_or_else(|| local(default_time, tz)),
            water_ml: if water {
                self.water_ml
                    .or_else(|| current.map(|e| e.water_ml))
                    .unwrap_or_default()
            } else {
                0
            },
            photo: None,
            photo_ids: None,
            clear_photo: self.clear_photo.unwrap_or(false),
        };
        let local = edit.validate(creating)?;
        entries::meal_details(&edit, photo_count > 0)?;
        // An unrelated correction must preserve the original day and instant
        // even after a timezone change or across the repeated hour of autumn.
        let (time, day) = if self.local_time.is_some() {
            (entries::instant(tz, local)?, local.date())
        } else {
            (
                default_time,
                current.map_or(local.date(), |entry| entry.local_day),
            )
        };
        if let Some(old) = current
            && attachments == 0
            && edit.kind == old.kind
            && edit.water_ml == old.water_ml
            && edit.description == old.description
            && edit.kcal == old.kcal
            && time == old.logged_at
            && day == old.local_day
            && photo_count == old.photo_count
        {
            return Err(Problem::invalid());
        }
        let mut edits = vec![edit];
        if creating
            && !water
            && let Some(volume) = self.water_ml
        {
            let mut drink = Edit {
                client_id: Some(Uuid::new_v4().to_string()),
                revision: None,
                kind: "water".into(),
                description: String::new(),
                water_ml: volume,
                kcal: None,
                local_time: edits[0].local_time.clone(),
                photo: None,
                photo_ids: None,
                clear_photo: false,
            };
            drink.validate(true)?;
            edits.push(drink);
        }
        Ok(Proposal {
            edits,
            time,
            day,
            photo_count,
        })
    }
}

struct Proposal {
    edits: Vec<Edit>,
    time: DateTime<Utc>,
    day: NaiveDate,
    photo_count: i64,
}

impl Proposal {
    fn item(&self, index: usize, id: Option<i64>) -> Value {
        let edit = &self.edits[index];
        let photo_count = if index == 0 { self.photo_count } else { 0 };
        let mut result = json!({"kind":edit.kind,"description":edit.description,
            "kcal":edit.kcal,"water_ml":edit.water_ml,"local_time":edit.local_time,
            "local_day":self.day,"has_photo":photo_count>0,
            "revision":edit.revision.unwrap_or(0)+1});
        if photo_count > 1 {
            result["photo_count"] = photo_count.into();
        }
        if let Some(id) = id {
            result["id"] = id.into();
        }
        result
    }
}

struct Checked {
    tx: Transaction<'static, Postgres>,
    plan: Plan,
    proposal: Option<Proposal>,
}

async fn checked(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
    edit: &Change,
    sources: &[ChatImage],
) -> Result<Checked> {
    let mut tx = begin(app, actor).await?;
    let tz = entries::zone(&mut tx, app, actor).await?;
    let mut by_file: Vec<_> = sources.iter().enumerate().collect();
    by_file.sort_unstable_by_key(|(_, source)| source.file_id());
    let mut proofs = vec![(0, 0, ""); sources.len()];
    for (index, source) in by_file {
        let revision = chat_images::source_revision(app, &mut tx, actor, source).await?;
        proofs[index] = (source.file_id(), revision, source.content_id());
    }
    let proof = if edit.attachment_ids.is_some() {
        json!(proofs)
    } else {
        json!(proofs.first())
    };
    let current = if let Some(id) = edit.id {
        let entry = sqlx::query_as::<_, Entry>(const_str::concat!(
            "SELECT ",
            FIELDS,
            " FROM astering_wellness_entries e
            WHERE e.id=$1 AND e.owner_id=$2 FOR UPDATE OF e"
        ))
        .bind(id)
        .bind(actor.id())
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(MISSING)?;
        if Some(entry.revision) != edit.expected_revision {
            return Err(Problem::conflict());
        }
        Some(entry)
    } else {
        None
    };
    let before = current.as_ref().map_or_else(|| json!({}), |e| e.item(tz));
    let mut comments = None;
    let (proposal, after, units) = if name == "delete_wellness_entry" {
        // Deleting an entry also deletes its comments. Bind changes made
        // during review without exposing anyone's identity or comment text.
        comments = Some(
            sqlx::query_as::<_, (i64, Option<i64>)>(
                "SELECT count(*),max(id) FROM astering_wellness_comments WHERE entry_id=$1",
            )
            .bind(edit.id)
            .fetch_one(&mut *tx)
            .await?,
        );
        (
            None,
            json!({"id":edit.id,"revision":edit.expected_revision,"deleted":true}),
            1,
        )
    } else {
        let now = Utc::now()
            .with_second(0)
            .and_then(|time| time.with_nanosecond(0))
            .ok_or_else(Problem::invalid)?;
        let proposal = edit.proposal(current.as_ref(), tz, now)?;
        let mut after = proposal.item(0, edit.id);
        if let Some(hash) = &edit.attachment_id {
            after["attachment_id"] = json!(hash);
        }
        if let Some(ids) = &edit.attachment_ids {
            after["attachment_ids"] = json!(ids);
        }
        if let Some(drink) = proposal.edits.get(1) {
            after["water_ml"] = drink.water_ml.into();
        }
        // Approval rebuilds this plan. "Now" stays relative within the
        // approved calendar day, and a day or timezone change forces review.
        if edit.id.is_none() && edit.local_time.is_none() {
            after["local_time"] = Value::Null;
        }
        let units = proposal.edits.len() as u32;
        (Some(proposal), after, units)
    };
    let binding = json!([
        actor.id(),
        tz.name(),
        name,
        args,
        before,
        after,
        proof,
        comments
    ]);
    let version = hex::encode(Sha256::digest(binding.to_string()));
    Ok(Checked {
        tx,
        proposal,
        plan: Plan {
            before,
            after,
            units,
            version,
            ..Default::default()
        },
    })
}

pub(crate) async fn prepare(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
    sources: &[ChatImage],
) -> ToolResult<Plan> {
    let edit = Change::parse(name, args).map_err(map_error)?;
    edit.check_sources(actor, sources).map_err(map_error)?;
    let checked = checked(app, actor, name, args, &edit, sources)
        .await
        .map_err(map_error)?;
    checked
        .tx
        .rollback()
        .await
        .map_err(|_| ToolError::Unavailable)?;
    Ok(checked.plan)
}

async fn apply(
    checked: &mut Checked,
    owner: i64,
    edit: &Change,
    photos: &mut gallery::Batch,
) -> Result<Vec<Value>> {
    let db = &mut *checked.tx;
    let Some(proposal) = &checked.proposal else {
        let id = edit.id.ok_or_else(Problem::invalid)?;
        let revision = edit.expected_revision.ok_or_else(Problem::invalid)?;
        entries::delete_in(db, owner, id, revision).await?;
        return Ok(vec![checked.plan.before.clone()]);
    };
    let mut items = Vec::new();
    for (index, input) in proposal.edits.iter().enumerate() {
        // A combined meal-and-water action only gives photos to the meal.
        let mut empty = gallery::Batch::default();
        let gallery = if index == 0 { &mut *photos } else { &mut empty };
        let id = if let Some(id) = edit.id {
            entries::update_in(db, owner, id, input, proposal.time, proposal.day, gallery).await?;
            id
        } else {
            let key = input.client_id.as_deref().ok_or_else(Problem::invalid)?;
            entries::create_in(db, owner, key, input, proposal.time, proposal.day, gallery).await?
        };
        items.push(proposal.item(index, Some(id)));
    }
    Ok(items)
}

pub(crate) async fn execute(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
    images: (&[ChatImage], Vec<Vec<u8>>),
    plan: &Plan,
    op: Uuid,
) -> ToolResult<Value> {
    if op.is_nil() {
        return Err(ToolError::Conflict);
    }
    if actor.0.is_automation() {
        return Err(ToolError::Denied);
    }
    let (sources, photos) = images;
    let edit = Change::parse(name, args).map_err(map_error)?;
    edit.check_sources(actor, sources).map_err(map_error)?;
    if photos.len() != sources.len() {
        return Err(ToolError::Denied);
    }
    let mut batch = gallery::prepare(app, actor, None, photos)
        .await
        .map_err(map_error)?;
    let mut checked = checked(app, actor, name, args, &edit, sources)
        .await
        .map_err(map_error)?;
    if checked.plan != *plan {
        return Err(ToolError::Conflict);
    }
    claim(&mut checked.tx, actor.id(), op).await?;
    let entries = apply(&mut checked, actor.id(), &edit, &mut batch)
        .await
        .map_err(map_error)?;
    actor
        .0
        .revalidate(&mut checked.tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    batch
        .commit(checked.tx)
        .await
        .map_err(|_| ToolError::Unknown)?;
    Ok(
        json!({"success":true,"verified":true,"operation_id":op,"entry_id":entries[0]["id"],
            "entries":entries,"deleted":name=="delete_wellness_entry"}),
    )
}

pub(crate) async fn normalize(actor: &Actor, image: &ChatImage) -> ToolResult<Vec<u8>> {
    let data = image
        .wellness_bytes(&actor.0, image.content_id())
        .filter(|data| data.len() as i64 == image.size())
        .ok_or(ToolError::Denied)?;
    photos::from_chat(data, image.mime(), image.content_id())
        .await
        .map_err(map_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meal_photo_lists_preserve_request_order_and_the_chat_limit() {
        use astering_conversations::MAX_CHAT_ATTACHMENTS;

        let photos: Vec<_> = (0..=MAX_CHAT_ATTACHMENTS)
            .rev()
            .map(|index| format!("{index:064x}"))
            .collect();
        let safe = &photos[..MAX_CHAT_ATTACHMENTS];
        let parse = |value: Value| Change::parse("log_wellness", &value);
        let meal = parse(json!({"kind":"dinner","attachment_ids":safe})).unwrap();
        assert_eq!(meal.attachments(), safe);
        let planned = meal
            .proposal(None, chrono_tz::Asia::Shanghai, Utc::now())
            .unwrap();
        assert_eq!(planned.item(0, None)["photo_count"], MAX_CHAT_ATTACHMENTS);
        for value in [
            json!({"kind":"dinner","attachment_ids":photos}),
            json!({"kind":"dinner","attachment_ids":[]}),
            json!({"kind":"dinner","attachment_ids":[safe[0],safe[0]]}),
            json!({"kind":"dinner","attachment_ids":safe,"attachment_id":safe[0]}),
            json!({"kind":"dinner","attachment_ids":safe,"clear_photo":false}),
        ] {
            assert!(parse(value).is_err());
        }
    }

    #[test]
    fn meal_and_drink_share_a_minute_but_not_the_photo_or_calories() {
        let prepare = |value: Value| {
            Change::parse("log_wellness", &value)?.proposal(
                None,
                chrono_tz::Asia::Shanghai,
                Utc::now(),
            )
        };
        let meal = prepare(
            json!({"kind":"dinner","attachment_id":"a".repeat(64),"description":" 混合蔬菜 ",
            "kcal":444,"water_ml":250,"local_time":"2023-08-03T00:02"}),
        )
        .unwrap();
        assert_eq!(meal.time.to_rfc3339(), "2023-08-02T16:02:00+00:00");
        assert_eq!(meal.edits.len(), 2);
        let first = meal.item(0, None);
        let second = meal.item(1, None);
        assert_eq!(first["has_photo"], true);
        assert_eq!(first["description"], "混合蔬菜");
        assert_eq!(first["water_ml"], 0);
        assert_eq!(second["has_photo"], false);
        assert_eq!(second["water_ml"], 250);
        assert!(second["kcal"].is_null());
        assert_eq!(first["local_time"], second["local_time"]);
        for value in [
            json!({"kind":"dinner","water_ml":12}),
            json!({"kind":"lunch","description":"fish","water_ml":5001}),
            json!({"kind":"lunch","description":"fish","owner_id":1}),
            json!({"kind":"water"}),
            json!({"kind":"water","water_ml":0}),
            json!({"kind":"water","water_ml":123,"kcal":22}),
            json!({"kind":"water","water_ml":123,"attachment_id":"a".repeat(64)}),
        ] {
            assert!(prepare(value).is_err());
        }
        assert!(prepare(json!({"kind":"water","water_ml":5000})).is_ok());
    }
    #[test]
    fn revisions_are_required_and_partial_edits_preserve_the_original_day() {
        let row = Entry {
            id: 2,
            revision: 7,
            kind: "snack".into(),
            description: String::new(),
            water_ml: 0,
            kcal: Some(120),
            logged_at: "2023-08-02T16:02:00Z".parse().unwrap(),
            local_day: NaiveDate::from_ymd_opt(2023, 8, 3).unwrap(),
            photo_count: 1,
        };
        let edit = |args: Value| {
            Change::parse("update_wellness_entry", &args)?.proposal(
                Some(&row),
                chrono_tz::UTC,
                Utc::now(),
            )
        };
        for value in [
            json!({"id":2,"description":"new"}),
            json!({"id":2,"expected_revision":7}),
            json!({"id":2,"expected_revision":7,"clear_photo":true}),
            json!({"id":2,"expected_revision":7,"kind":"water","water_ml":200}),
            json!({"id":2,"expected_revision":7,"clear_kcal":true,"kcal":250}),
        ] {
            assert!(edit(value).is_err());
        }
        let changed = edit(json!({"id":2,"expected_revision":7,"description":"new"})).unwrap();
        assert_eq!(changed.day, row.local_day);
        assert_eq!(changed.time, row.logged_at);
        assert_eq!(changed.item(0, Some(2))["kcal"], 120);
        assert_eq!(changed.photo_count, 1);
        assert!(Change::parse("delete_wellness_entry", &json!({"id":2})).is_err());
    }
}
