//! Resolve every collection before looking up any href. Saved filters always
//! run under their creator and against the same snapshot as task expansion.
use super::*;
use crate::filters::Rule;
use sqlx::{Postgres, QueryBuilder};

pub(super) struct Collection {
    pub id: i64,
    pub title: String,
    pub color: String,
    pub writable: bool,
    pub modified: NaiveDateTime,
    rule: Option<Rule>,
}
impl Collection {
    pub fn href(&self) -> String {
        format!("/dav/projects/{}", self.id)
    }
    pub fn tag(&self) -> String {
        tag(self.id, self.modified)
    }
    pub fn sync(&self) -> String {
        // The .81 sync cursor is an inclusive lower bound in seconds. It
        // must remain usable by both servers throughout a rollback.
        format!(
            "data:,\"{}-{}\"",
            self.id,
            self.modified.and_utc().timestamp()
        )
    }
}
pub(super) fn tag(id: i64, time: NaiveDateTime) -> String {
    // Keep the full database precision for conditional GET, PUT and DELETE.
    // Even an exact second gets a fractional part: an old coarse validator
    // cannot authorize overwriting a more recent representation.
    let instant = time.and_utc();
    format!(
        "\"{id}-{}.{:06}\"",
        instant.timestamp(),
        instant.timestamp_subsec_micros()
    )
}
#[derive(sqlx::FromRow)]
pub(super) struct Member {
    pub id: i64,
    pub uid: String,
    pub modified: NaiveDateTime,
    pub deleted: bool,
    pub bytes: i64,
}
impl Member {
    pub fn tag(&self) -> String {
        tag(self.id, self.modified)
    }
    pub fn href(&self, project: i64) -> String {
        format!("/dav/projects/{}/{}.ics", project, encode(&self.uid))
    }
}

pub(super) async fn collections(
    db: &mut PgConnection,
    acl: &Access,
    user: &CalendarUser,
    target: &Target,
    depth: bool,
) -> Result<BTreeMap<i64, Collection>> {
    let mut result = BTreeMap::new();
    let pid = target.project();
    if pid.is_none() && (!depth || *target != Target::Calendars) {
        return Ok(result);
    }
    let visible = match pid {
        Some(id) if id > 0 => {
            acl.permission(ProjectId(id)).map_err(|_| missing())?;
            vec![id]
        }
        Some(_) => Vec::new(),
        None => acl.ids(),
    };
    if visible.len() > MAX_MEMBERS {
        return Err(limit());
    }
    let projects=sqlx::query_as::<_,(i64,String,String,NaiveDateTime,bool)>("SELECT p.id,p.title,coalesce(p.hex_color,''),
       greatest(p.updated,(SELECT max(t.updated) FROM tasks t WHERE t.project_id=p.id AND t.deleted_at IS NULL)),
       NOT EXISTS (SELECT FROM project_ancestors a JOIN projects parent ON parent.id=a.ancestor_id WHERE a.project_id=p.id AND parent.is_archived)
       FROM projects p WHERE p.id=ANY($1)").bind(&visible).fetch_all(&mut *db).await?;
    for (id, title, color, modified, active) in projects {
        result.insert(
            id,
            Collection {
                id,
                title,
                color,
                writable: active && acl.permission(ProjectId(id))? > 0,
                modified,
                rule: None,
            },
        );
    }
    if pid.is_none_or(|id| id < -1) {
        let rows=sqlx::query_as::<_,(i64,String,NaiveDateTime,serde_json::Value)>(
          "SELECT id,title,updated,filters FROM saved_filters WHERE owner_id=$1 AND ($2::bigint IS NULL OR id=$2) LIMIT $3")
          .bind(user.id()).bind(pid.map(|v|-v-1)).bind(MAX_MEMBERS as i64+1).fetch_all(&mut *db).await?;
        for (f, title, modified, raw) in rows {
            let id = -f - 1;
            let rule = if pid.is_some() {
                Some(serde_json::from_value(raw).map_err(|_| invalid())?)
            } else {
                None
            };
            result.insert(
                id,
                Collection {
                    id,
                    title,
                    writable: false,
                    color: String::new(),
                    modified,
                    rule,
                },
            );
        }
    }
    if pid.is_none_or(|id| id == -1) {
        let latest: Option<NaiveDateTime> = sqlx::query_scalar(
            "SELECT max(t.updated) FROM tasks t
        JOIN favorites f ON f.kind=1 AND f.entity_id=t.id AND f.user_id=$1
        WHERE t.project_id=ANY($2) AND t.deleted_at IS NULL",
        )
        .bind(user.id())
        .bind(acl.ids())
        .fetch_one(db)
        .await?;
        if latest.is_some() || pid == Some(-1) {
            result.insert(
                -1,
                Collection {
                    id: -1,
                    title: "Favorites".into(),
                    writable: false,
                    color: String::new(),
                    modified: latest.unwrap_or(DateTime::UNIX_EPOCH.naive_utc()),
                    rule: None,
                },
            );
        }
    }
    if result.len() > MAX_MEMBERS {
        return Err(limit());
    }
    if pid.is_some_and(|id| !result.contains_key(&id)) {
        return Err(missing());
    }
    Ok(result)
}

pub(super) struct Selection<'a> {
    pub acl: &'a Access,
    pub user: &'a CalendarUser,
    pub calendar: &'a Collection,
    pub zone: &'a str,
}
impl Selection<'_> {
    pub async fn members(
        &self,
        db: &mut PgConnection,
        uids: Option<Vec<String>>,
        since: Option<NaiveDateTime>,
    ) -> Result<Vec<Member>> {
        let mut sql=QueryBuilder::<Postgres>::new("SELECT t.id,t.uid,t.updated AS modified,t.deleted_at IS NOT NULL AS deleted,
            (octet_length(coalesce(t.description,''))::bigint+octet_length(t.title)+octet_length(t.uid)) AS bytes FROM tasks t WHERE t.uid<>''");
        let p = self.calendar;
        if p.id > 0 {
            sql.push(" AND t.project_id=").push_bind(p.id);
        } else {
            sql.push(" AND t.project_id=ANY(")
                .push_bind(self.acl.ids())
                .push(")");
            if p.id == -1 {
                sql.push(" AND EXISTS (SELECT FROM favorites f WHERE f.entity_id=t.id AND f.kind=1 AND f.user_id=").push_bind(self.user.id()).push(")");
            } else {
                let stored: String =
                    sqlx::query_scalar("SELECT coalesce(timezone,'') FROM users WHERE id=$1")
                        .bind(self.user.id())
                        .fetch_one(&mut *db)
                        .await?;
                let site = self.zone.parse().map_err(|_| invalid())?;
                let zone = crate::tasks::account_zone(&stored, site);
                p.rule
                    .as_ref()
                    .ok_or_else(missing)?
                    .apply(&mut sql, None, zone.name())?;
            }
        }
        if let Some(keys) = uids {
            sql.push(" AND t.uid=ANY(").push_bind(keys).push(")");
        }
        if let Some(stamp) = since {
            sql.push(" AND ((t.deleted_at IS NULL AND greatest(t.updated,t.created)>=")
                .push_bind(stamp)
                .push(") OR t.deleted_at>=")
                .push_bind(stamp)
                .push(")");
        } else {
            sql.push(" AND t.deleted_at IS NULL");
        }
        // Some .81 databases have duplicate UIDs. Give live entries
        // precedence over removed predecessors and never repeat an href.
        let mut rows: Vec<Member> = sql
            .push(" ORDER BY t.deleted_at IS NOT NULL,t.id DESC LIMIT ")
            .push_bind(MAX_MEMBERS as i64 + 1)
            .build_query_as()
            .fetch_all(db)
            .await?;
        if rows.len() > MAX_MEMBERS {
            return Err(limit());
        }
        let mut seen = std::collections::BTreeSet::new();
        rows.retain(|t| seen.insert(t.uid.clone()));
        rows.reverse();
        Ok(rows)
    }
}

pub(super) async fn download(
    db: &mut PgConnection,
    acl: &Access,
    user: &CalendarUser,
    target: &Target,
    project: &Collection,
    headers: &HeaderMap,
    zone: &str,
) -> Result<Response> {
    let selection = Selection {
        acl,
        user,
        calendar: project,
        zone,
    };
    let keys = if let Target::Object(_, uid) = target {
        Some(vec![uid.clone()])
    } else {
        None
    };
    let one = keys.is_some();
    let members = selection.members(db, keys, None).await?;
    let tag = if one {
        members.first().ok_or_else(missing)?.tag()
    } else {
        project.tag()
    };
    if !condition(headers, Some(&tag), true)? {
        return Ok((StatusCode::NOT_MODIFIED, [(header::ETAG, tag)]).into_response());
    }
    let docs = calendar::contents(db, acl, &members, None).await?;
    let output = calendar::wrap(
        (!one).then_some(project),
        members
            .iter()
            .filter_map(|m| docs.get(&m.id).map(String::as_str)),
    )?;
    Ok((
        [
            (header::ETAG, tag),
            (header::CONTENT_TYPE, "text/calendar; charset=utf-8".into()),
        ],
        output,
    )
        .into_response())
}
