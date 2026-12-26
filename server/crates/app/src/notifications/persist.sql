-- Continue audience.sql. $3 is the actor, $4 the action, $5 and $6 mention
-- names and quote IDs, $7 the comment, $8 the newly assigned users.
, mentioned AS (
    SELECT id FROM audience WHERE username=ANY($5::text[])
    UNION SELECT author_id FROM task_comments
        WHERE task_id=$1 AND id=ANY($6::bigint[]) AND author_id>0 AND author_id<>$3
), recipients AS (
    SELECT a.id AS uid, m.id IS NOT NULL AS tagged
    FROM audience a LEFT JOIN mentioned m ON m.id=a.id
    WHERE (m.id IS NOT NULL OR (a.following AND a.id<>$3 AND $4 NOT IN ('edit','description')))
), changes AS (
    SELECT r.uid,r.tagged,
        CASE WHEN $4 IN ('created','description') AND r.tagged THEN 'task.mentioned'
             WHEN $4 IN ('comment','edit') THEN 'task.comment'
             ELSE 'task.'||$4 END AS event,
        CASE WHEN $4 IN ('created','description') AND r.tagged THEN $1
             WHEN $4 IN ('comment','edit') THEN $7::bigint
             ELSE 0 END AS subject
    FROM recipients r
), origin AS (
    SELECT resource.*,
        jsonb_build_object('id',$3,'username',coalesce(u.username,'link-share'),
            'name',coalesce(u.name,'')) AS doer
    FROM resource LEFT JOIN users u ON u.id=$3
), extras AS (
    SELECT jsonb_build_object('assignee',jsonb_build_object(
        'id',u.id,'username',u.username,'name',coalesce(u.name,''))) AS fields
    FROM users u WHERE $4='assigned' AND u.id=ANY($8::bigint[])
    UNION ALL SELECT jsonb_build_object('comment',jsonb_build_object(
        'id',c.id,'task_id',c.task_id,'comment',c.comment,
        'created',c.created AT TIME ZONE 'UTC','updated',c.updated AT TIME ZONE 'UTC'))
    FROM task_comments c WHERE $4 IN ('comment','edit') AND c.id=$7 AND c.task_id=$1
    UNION ALL SELECT '{}'::jsonb WHERE $4 NOT IN ('comment','edit','assigned')
), unread AS (
    INSERT INTO task_unread_statuses(task_id,user_id)
    SELECT $1,id FROM audience WHERE $4='comment' AND id<>$3 ON CONFLICT DO NOTHING
)
INSERT INTO notifications(notifiable_id,name,notification,subject_id,project_id,created)
SELECT c.uid,c.event,
       jsonb_build_object('task',o.task,'project',o.project,'doer',o.doer) || x.fields
       || CASE WHEN c.event='task.comment' THEN jsonb_build_object('mentioned',c.tagged)
               WHEN c.event='task.mentioned' THEN jsonb_build_object('is_new',$4='created')
               ELSE '{}'::jsonb END,
       c.subject,o.project_id,statement_timestamp() AT TIME ZONE 'UTC'
FROM changes c CROSS JOIN origin o CROSS JOIN extras x
WHERE NOT c.tagged OR NOT EXISTS (
    SELECT FROM notifications prior WHERE prior.notifiable_id=c.uid AND prior.name=c.event
        AND prior.subject_id=c.subject
)
