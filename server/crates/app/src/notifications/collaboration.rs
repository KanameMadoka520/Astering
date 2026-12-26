//! Emit the .81 collaboration events inside the originating transaction.
//! Only the public actor shape is persisted, never contact or login details.
use super::*;
use crate::access::ProjectId;

pub(crate) async fn project(
    db: &mut PgConnection,
    actor: &dyn Subject,
    id: ProjectId,
) -> Result<()> {
    // At creation there is no direct subscription. A new subproject can
    // inherit subscriptions and grants from its parent at different depths.
    const INSERT:&str=concat!(include_str!("audience.sql"),
        " INSERT INTO notifications(notifiable_id,name,notification,project_id,created)
        SELECT a.id,'project.created',jsonb_build_object(
            'doer',jsonb_build_object('id',u.id,'username',u.username,'name',coalesce(u.name,'')),
            'project',jsonb_build_object('id',p.id,'title',p.title,'identifier',coalesce(p.identifier,''))),
            p.id,statement_timestamp() AT TIME ZONE 'UTC'
        FROM audience a JOIN projects p ON p.id=$2 JOIN users u ON u.id=$3
        WHERE a.following AND a.id<>$3");
    sqlx::query(INSERT)
        .bind(0i64)
        .bind(id)
        .bind(actor.id())
        .execute(db)
        .await?;
    Ok(())
}
pub(crate) async fn joined(
    db: &mut PgConnection,
    actor: &dyn Subject,
    team: i64,
    uid: i64,
) -> Result<()> {
    if actor.id() == uid {
        return Ok(());
    }
    sqlx::query("INSERT INTO notifications(notifiable_id,name,notification,created)
        SELECT m.id,'team.member.added',jsonb_build_object(
            'doer',jsonb_build_object('id',u.id,'username',u.username,'name',coalesce(u.name,'')),
            'team',jsonb_build_object('id',t.id,'name',t.name),
            'member',jsonb_build_object('id',m.id,'username',m.username,'name',coalesce(m.name,''))),
            statement_timestamp() AT TIME ZONE 'UTC'
        FROM team_members a JOIN users m ON m.id=a.user_id JOIN teams t ON t.id=a.team_id
        JOIN users u ON u.id=$3 WHERE a.user_id=$1 AND a.team_id=$2 AND m.status=0
        AND coalesce(m.bot_owner_id,0)=0")
        .bind(uid).bind(team).bind(actor.id()).execute(db).await?;
    Ok(())
}
