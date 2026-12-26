-- $1 and $2 are the bound task ID and project ID. The caller has already
-- locked this task or is projecting a due reminder within one SQL statement.
-- A stale subscription, assignment or explicit mention never confers access.
WITH ancestors AS (
    SELECT ancestor_id AS project_id, depth FROM project_ancestors WHERE project_id=$2
), direct AS (
    SELECT p.owner_id AS uid, a.depth, 2::bigint AS permission
    FROM projects p JOIN ancestors a ON a.project_id=p.id
    UNION ALL SELECT g.user_id, a.depth, g.permission FROM users_projects g JOIN ancestors a USING(project_id)
    UNION ALL SELECT m.user_id, a.depth, g.permission FROM team_projects g JOIN ancestors a USING(project_id)
        JOIN team_members m USING(team_id)
), ranked AS (
    SELECT uid, depth, max(permission) AS permission, row_number() OVER (PARTITION BY uid ORDER BY depth) AS nearest
    FROM direct GROUP BY uid,depth
), authorized AS (
    SELECT uid FROM ranked GROUP BY uid
    HAVING max(permission)=2 OR max(permission) FILTER (WHERE nearest=1) BETWEEN 0 AND 2
), nearest AS (
    SELECT DISTINCT ON (s.user_id) s.user_id,s.muted
    FROM subscriptions s JOIN ancestors a ON a.project_id=s.entity_id AND s.entity_type=2
    ORDER BY s.user_id,a.depth
), audience AS (
    SELECT u.id,u.username,NOT coalesce(task_sub.muted,nearest.muted,true) AS following
    FROM authorized a JOIN users u ON a.uid=u.id
    LEFT JOIN nearest ON nearest.user_id=u.id
    LEFT JOIN subscriptions task_sub ON task_sub.user_id=u.id AND task_sub.entity_type=3 AND task_sub.entity_id=$1
    WHERE u.id>0 AND u.status=0 AND coalesce(u.bot_owner_id,0)=0
), resource AS (
    SELECT t.id,t.project_id,t.created_by_id,
        jsonb_build_object('id',t.id,'project_id',t.project_id,'index',t.index,
          'identifier',coalesce(nullif(p.identifier,'') || '-', '#') || t.index,
          'title',t.title,'done',coalesce(t.done,false),'priority',coalesce(t.priority,0),
          'created',t.created AT TIME ZONE 'UTC','updated',t.updated AT TIME ZONE 'UTC',
          'due_date',t.due_date AT TIME ZONE 'UTC','start_date',t.start_date AT TIME ZONE 'UTC',
          'end_date',t.end_date AT TIME ZONE 'UTC') AS task,
        jsonb_build_object('id',p.id,'title',p.title,'identifier',coalesce(p.identifier,'')) AS project
    FROM tasks t JOIN projects p ON t.project_id=p.id WHERE t.id=$1 AND t.project_id=$2
)
