use super::*;

const LIMIT: usize = 100;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Audience {
    member_ids: Vec<i64>,
    team_ids: Vec<i64>,
}

impl Audience {
    pub(super) fn normalize(&mut self) -> Result<()> {
        for ids in [&mut self.member_ids, &mut self.team_ids] {
            if ids.len() > LIMIT || ids.iter().any(|&id| id <= 0) {
                return Err(invalid("Invalid or too many audience recipients."));
            }
            ids.sort_unstable();
            ids.dedup();
        }
        Ok(())
    }

    pub(super) async fn validate(
        &self,
        db: &mut PgConnection,
        uid: i64,
        sid: i64,
        previous: Option<&Self>,
    ) -> Result<()> {
        let tid: i64 = sqlx::query_scalar("SELECT team_id FROM compass_spaces WHERE id=$1")
            .bind(sid)
            .fetch_one(&mut *db)
            .await?;
        if tid == 0 {
            return Err(invalid(
                "Entry audiences are only available in team spaces.",
            ));
        }
        for (kind, ids, old_ids) in [
            (
                Kind::Members,
                &self.member_ids,
                previous.map(|a| &a.member_ids),
            ),
            (Kind::Groups, &self.team_ids, previous.map(|a| &a.team_ids)),
        ] {
            let new_ids: Vec<_> = ids
                .iter()
                .copied()
                .filter(|id| old_ids.is_none_or(|old| !old.contains(id)))
                .collect();
            if new_ids.is_empty() {
                continue;
            }
            if matches!(kind, Kind::Groups) {
                sqlx::query(
                    "SELECT id FROM team_members WHERE user_id=$1 AND team_id=ANY($2)
                    ORDER BY team_id,id FOR SHARE",
                )
                .bind(uid)
                .bind(&new_ids)
                .fetch_all(&mut *db)
                .await?;
            }
            let (count, _): (i64, sqlx::types::Json<Value>) = sqlx::query_as(kind.query())
                .bind(tid)
                .bind(uid)
                .bind("")
                .bind(&new_ids)
                .bind(LIMIT as i64)
                .bind(0_i64)
                .fetch_one(&mut *db)
                .await?;
            if count != new_ids.len() as i64 {
                return Err(invalid("invalid_audience"));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum Kind {
    Members,
    Groups,
}

impl Kind {
    fn query(self) -> &'static str {
        const MEMBERS: &str = "SELECT DISTINCT u.id,COALESCE(NULLIF(u.name,''),u.username) AS name,
            u.username FROM team_members m JOIN users u ON u.id=m.user_id
            WHERE m.team_id=$1 AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0
                AND NULLIF(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL
                AND $2::bigint>0 AND (position(lower($3) IN lower(COALESCE(u.name,'')))>0
                    OR position(lower($3) IN lower(u.username))>0)";
        const GROUPS: &str = "SELECT t.id,t.name,NULL::text AS username FROM teams t
            WHERE t.id<>$1 AND position(lower($3) IN lower(t.name))>0
            AND EXISTS (SELECT FROM team_members m WHERE m.team_id=t.id AND m.user_id=$2)
            AND EXISTS (SELECT FROM team_members m JOIN team_members group_member USING(user_id)
                WHERE m.team_id=$1 AND group_member.team_id=t.id)";
        const PREFIX: &str = "WITH candidates AS (";
        const SUFFIX: &str = "), matching AS (
                SELECT * FROM candidates WHERE cardinality($4::bigint[])=0 OR id=ANY($4)
            ), selected AS (SELECT * FROM matching ORDER BY lower(name),id LIMIT $5 OFFSET $6)
            SELECT (SELECT count(*) FROM matching),COALESCE(
              (SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(s)) ORDER BY lower(name),id) FROM selected s),'[]'::jsonb)";
        match self {
            Self::Members => const_str::concat!(PREFIX, MEMBERS, SUFFIX),
            Self::Groups => const_str::concat!(PREFIX, GROUPS, SUFFIX),
        }
    }
}

pub(super) async fn options(
    State(app): State<Application>,
    actor: Actor,
    Path(sid): Path<i64>,
    RawQuery(q): RawQuery,
    headers: HeaderMap,
) -> Result<Response> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let kind = match page.get("kind") {
        "" | "members" => Kind::Members,
        "groups" => Kind::Groups,
        _ => return Err(Problem::invalid()),
    };
    let search = page.get("q");
    if search.chars().count() > 200 || search.contains('\0') {
        return Err(Problem::invalid());
    }
    let ids = page.get("ids");
    if ids.len() > LIMIT * 20 {
        return Err(Problem::invalid());
    }
    let ids: Vec<i64> = if ids.is_empty() {
        Vec::new()
    } else {
        ids.split(',')
            .map(str::parse::<i64>)
            .collect::<std::result::Result<_, _>>()
            .map_err(|_| Problem::invalid())?
    };
    if ids.len() > LIMIT || ids.iter().any(|&id| id <= 0) {
        return Err(Problem::invalid());
    }
    let mut tx = snapshot(&app, &actor).await?;
    access(&mut tx, actor.id(), sid, false).await?;
    let tid: i64 = sqlx::query_scalar("SELECT team_id FROM compass_spaces WHERE id=$1")
        .bind(sid)
        .fetch_one(&mut *tx)
        .await?;
    if tid == 0 {
        return Err(ABSENT);
    }
    let (total, items): (i64, sqlx::types::Json<Vec<Value>>) = sqlx::query_as(kind.query())
        .bind(tid)
        .bind(actor.id())
        .bind(search)
        .bind(&ids)
        .bind(page.size)
        .bind(page.offset)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    conditional(
        &headers,
        page.response(&app, "PaginatedCompassAudienceOption", items.0, total),
    )
}

/// The space membership check and optional write lock precede this entry check.
pub(super) async fn visible(
    db: &mut PgConnection,
    uid: i64,
    sid: i64,
    id: i64,
    write: bool,
) -> Result<()> {
    let direct = sqlx::query_scalar::<_, bool>(
        "SELECT a.entry_id IS NULL OR e.created_by_id=$3
            OR COALESCE((a.audience->'member_ids') @> jsonb_build_array($3::bigint),false)
        FROM compass_entries e LEFT JOIN astering_compass_audiences a ON a.entry_id=e.id
        WHERE e.id=$1 AND e.space_id=$2",
    )
    .bind(id)
    .bind(sid)
    .bind(uid)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(ABSENT)?;
    if direct {
        return Ok(());
    }
    // A group member may write only while their qualifying membership remains
    // active. Use the membership row lock so a concurrent revocation wins
    // before this write or waits until it commits.
    let member = sqlx::query_scalar::<_, i64>(if write {
        const_str::concat!(GROUP_MEMBERSHIP, " FOR SHARE OF m")
    } else {
        GROUP_MEMBERSHIP
    })
    .bind(id)
    .bind(uid)
    .fetch_optional(db)
    .await?;
    member.ok_or(ABSENT).map(|_| ())
}

const GROUP_MEMBERSHIP: &str = "SELECT m.id FROM team_members m JOIN teams t ON t.id=m.team_id
    JOIN astering_compass_audiences a ON a.entry_id=$1
    WHERE m.user_id=$2 AND (a.audience->'team_ids') @> jsonb_build_array(t.id)
    ORDER BY t.id,m.id LIMIT 1";
