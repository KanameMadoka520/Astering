-- Continue audience.sql. $3 is the persistent reminder ID and $4 its
-- effective trigger (including a routine's current calendar projection).
, claimed AS (
    INSERT INTO astering_reminder_receipts(reminder_id,task_id,trigger_at)
    SELECT $3,id,$4 FROM resource ON CONFLICT DO NOTHING RETURNING task_id
), destinations AS (
    SELECT a.id AS uid FROM audience a CROSS JOIN resource t
    WHERE a.following OR t.created_by_id=a.id OR EXISTS(
        SELECT FROM task_assignees x WHERE x.user_id=a.id AND x.task_id=t.id)
)
INSERT INTO notifications(notifiable_id,name,notification,project_id,created)
SELECT d.uid,'task.reminder',jsonb_build_object(
        'task',t.task,'project',t.project,'reminder_key','reminder:'||$3::bigint,
        'reminder_trigger_at',$4::timestamp AT TIME ZONE 'UTC'),
        t.project_id,statement_timestamp() AT TIME ZONE 'UTC'
FROM claimed c JOIN resource t ON t.id=c.task_id CROSS JOIN destinations d
-- An .81 worker can have already announced the first minute at cutover.
WHERE NOT EXISTS (
    SELECT FROM notifications prior WHERE prior.notifiable_id=d.uid
        AND prior.name='task.reminder' AND prior.project_id=t.project_id
        AND prior.notification->>'reminder_key'='reminder:'||$3::bigint
        AND left(prior.notification->>'reminder_trigger_at',19)=to_char($4::timestamp,'YYYY-MM-DD"T"HH24:MI:SS')
)
