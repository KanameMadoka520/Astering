WITH candidate AS (
    SELECT o.id FROM astering_webhook_outbox o
    WHERE o.available_at<=now() AND NOT EXISTS (
        SELECT FROM astering_webhook_outbox earlier WHERE earlier.hook_id=o.hook_id AND earlier.id<o.id
    ) ORDER BY o.available_at,o.id LIMIT 1 FOR UPDATE SKIP LOCKED
), claimed AS (
    UPDATE astering_webhook_outbox o SET attempts=attempts+1,
        available_at=now()+make_interval(secs=>$2),lease=$1::text::uuid
    FROM candidate c WHERE o.id=c.id RETURNING o.*
)
SELECT o.id,o.owner_id,o.project_id,o.attempts,o.event_name,o.payload::text AS body,
    coalesce(w.project_id,0) AS hook_project,w.target_url,coalesce(w.secret,'') AS secret,
    coalesce(w.basic_auth_user,'') AS username,coalesce(w.basic_auth_password,'') AS password,
    (o.payload#>>'{data,relation,other_task_id}')::bigint AS related,
    coalesce(w.created_by_id=o.owner_id AND w.events::jsonb ? o.event_name AND u.status=0
        AND coalesce(u.bot_owner_id,0)=0
        AND nullif(u.deletion_scheduled_at,timestamp '0001-01-01') IS NULL
        AND o.created_at > now()-interval '24 hours'
        AND ((coalesce(w.project_id,0)=0 AND w.user_id=o.owner_id AND
             o.event_name IN ('task.overdue','task.reminder.fired','tasks.overdue'))
            OR (coalesce(w.user_id,0)=0 AND w.project_id>0 AND EXISTS(
              SELECT FROM project_ancestors WHERE project_id=o.project_id AND ancestor_id=w.project_id
            ))),false) AS valid
FROM claimed o JOIN webhooks w ON w.id=o.hook_id LEFT JOIN users u ON u.id=o.owner_id
