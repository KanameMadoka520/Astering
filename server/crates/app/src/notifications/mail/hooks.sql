-- .81 publishes one task.overdue per recipient/task and one private
-- tasks.overdue aggregate. The two event types are independent of SMTP.
WITH hooks AS (
    SELECT id,created_by_id,project_id,user_id,events::jsonb AS events FROM webhooks
    WHERE events::jsonb ?| ARRAY['task.overdue','tasks.overdue'] AND
        ((user_id=$1 AND created_by_id=$1 AND coalesce(project_id,0)=0) OR
         (coalesce(user_id,0)=0 AND project_id>0 AND events::jsonb ? 'task.overdue'))
), items AS (
    SELECT p.id pid,i.ord,
        jsonb_build_object('id',p.id,'title',p.title,'identifier',coalesce(p.identifier,''),
            'parent_project_id',coalesce(p.parent_project_id,0)) AS project,
        jsonb_build_object('id',t.id,'project_id',p.id,'index',t.index,'title',t.title,
            'done',false,'priority',coalesce(t.priority,0),'percent_done',coalesce(t.percent_done,0),
            'created',t.created AT TIME ZONE 'UTC','updated',t.updated AT TIME ZONE 'UTC',
            'due_date',t.due_date AT TIME ZONE 'UTC','start_date',t.start_date AT TIME ZONE 'UTC',
            'end_date',t.end_date AT TIME ZONE 'UTC') AS task
    FROM unnest($2::bigint[]) WITH ORDINALITY AS i(id,ord)
    JOIN tasks t ON t.id=i.id JOIN projects p ON t.project_id=p.id
    WHERE EXISTS(SELECT FROM hooks)
), deliveries AS (
    SELECT h.id,h.created_by_id,i.pid,i.ord,'task.overdue' AS name,
        jsonb_build_object('task',i.task,'project',i.project) AS data
    FROM hooks h JOIN items i ON h.user_id=$1 OR EXISTS(
        SELECT FROM project_ancestors WHERE project_id=i.pid AND ancestor_id=h.project_id
    ) WHERE h.events ? 'task.overdue'
    UNION ALL
    SELECT h.id,h.created_by_id,min(i.pid),max(i.ord)+1,'tasks.overdue',
        jsonb_build_object('tasks',jsonb_agg(i.task ORDER BY i.ord),
            'projects',jsonb_object_agg(i.pid::text,i.project))
    FROM hooks h CROSS JOIN items i WHERE h.user_id=$1 AND h.events ? 'tasks.overdue'
    GROUP BY h.id,h.created_by_id
)
INSERT INTO astering_webhook_outbox(hook_id,owner_id,project_id,event_name,payload)
    SELECT id,created_by_id,pid,name,jsonb_build_object(
        'time',$3::timestamp AT TIME ZONE 'UTC','event_name',name,
        'data',data||jsonb_build_object('user',astering_hook_person($1)))
    FROM deliveries ORDER BY id,ord
