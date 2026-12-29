-- project
SELECT id AS key, title, coalesce(description,'') AS description,coalesce(identifier,'') AS identifier,
    coalesce(hex_color,'') AS hex_color, coalesce(background_file_id,0) AS background_file_id,
    coalesce(background_blur_hash,'') AS background_blur_hash
FROM projects WHERE id=$1 AND ($2::bigint=0 OR id=$2)
-- announcement
SELECT project_id AS key, project_id, title,coalesce(content,'') AS content
FROM project_announcements WHERE project_id=$1 AND ($2::bigint=0 OR project_id=$2)
-- task
SELECT id AS key,id,title,coalesce(description,'') AS description,project_id,coalesce(done,false) AS done,
    coalesce(done_at,'0001-01-01')::timestamptz AS done_at,coalesce(due_date,'0001-01-01')::timestamptz AS due_date,
    coalesce(repeat_after,0) AS repeat_after,repeat_mode,coalesce(priority,0) AS priority,
    coalesce(start_date,'0001-01-01')::timestamptz AS start_date,coalesce(end_date,'0001-01-01')::timestamptz AS end_date,
    all_day, all_day_start, all_day_end, coalesce(hex_color,'') AS hex_color,coalesce(percent_done,0) AS percent_done,
    "index", coalesce(cover_image_attachment_id,0) AS cover_image_attachment_id,created::timestamptz AS created,
    created_by_id AS creator_id,coalesce(uid,'') AS calendar_uid
FROM tasks WHERE project_id=$1 AND deleted_at IS NULL AND ($2::bigint=0 OR id=$2)
-- view
SELECT id AS key,id,project_id,title,
    (ARRAY['list','gantt','table','kanban'])[view_kind+1] AS view_kind,filter,coalesce(position,0) AS position,
    (ARRAY['none','manual','filter'])[coalesce(bucket_configuration_mode,0)+1] AS bucket_configuration_mode,
    bucket_configuration,coalesce(default_bucket_id,0) AS default_bucket_id,coalesce(done_bucket_id,0) AS done_bucket_id
FROM project_views WHERE project_id=$1 AND ($2::bigint=0 OR id=$2)
-- bucket
SELECT b.id AS key,b.id,b.project_view_id,b.title,coalesce(b."limit",0) AS "limit",coalesce(b.position,0) AS position
FROM buckets b JOIN project_views v ON b.project_view_id=v.id WHERE v.project_id=$1 AND ($2::bigint=0 OR b.id=$2)
-- position
WITH authorized AS (
    SELECT id FROM tasks WHERE project_id=$1 AND deleted_at IS NULL AND ($2::bigint=0 OR id=$2)
), placements AS(
    SELECT task_id,project_view_id,tb.bucket_id,tp.position,tb.repeat_return_mode,tb.repeat_return_bucket_id
    FROM (SELECT * FROM task_positions WHERE task_id IN (SELECT id FROM authorized)) AS tp
    FULL JOIN (SELECT * FROM task_buckets WHERE task_id IN (SELECT id FROM authorized)) tb USING (task_id, project_view_id)
)
SELECT p.task_id || ':' || p.project_view_id AS key,p.task_id,p.project_view_id AS view_id,
    coalesce(p.bucket_id,0) AS bucket_id,coalesce(p.position,0) AS position,coalesce(p.repeat_return_mode,'') AS repeat_return_mode,
    coalesce(p.repeat_return_bucket_id,0) AS repeat_return_bucket_id
FROM placements p JOIN project_views v ON p.project_view_id=v.id AND v.project_id=$1
-- attachment
SELECT a.id AS key,a.id,a.task_id,a.file_id,coalesce(f.name,'') AS "name",coalesce(f.mime,'') AS mime,
    f.size,a.created_by_id,coalesce(a.created,'0001-01-01')::timestamptz AS created
FROM task_attachments a JOIN tasks t ON a.task_id=t.id LEFT JOIN files f ON f.id=a.file_id
WHERE t.project_id=$1 AND t.deleted_at IS NULL AND ($2::bigint=0 OR a.id=$2)
-- routine
SELECT r.task_id AS key,r.task_id,r.enabled,r.paused,r.timezone,r.period,r.reset_hour,r.reset_minute,
    r.week_start,r.month_day,r.target,r.unit
FROM task_routines r JOIN tasks t ON t.id=r.task_id WHERE t.project_id=$1 AND t.deleted_at IS NULL AND ($2::bigint=0 OR t.id=$2)
-- assignee
SELECT a.task_id || ':' || a.user_id AS key,a.task_id,a.user_id AS other_id
FROM task_assignees a JOIN tasks t ON t.id=a.task_id WHERE t.project_id=$1 AND t.deleted_at IS NULL AND ($2::bigint=0 OR t.id=$2)
-- label
SELECT a.task_id || ':' || a.label_id AS key,a.task_id,a.label_id AS other_id
FROM label_tasks a JOIN tasks t ON t.id=a.task_id WHERE t.project_id=$1 AND t.deleted_at IS NULL AND ($2::bigint=0 OR t.id=$2)
-- reminder
SELECT r.id AS key,r.task_id,r.reminder::timestamptz AS reminder,coalesce(r.relative_period,0) AS relative_period,
    coalesce(r.relative_to,'') AS relative_to
FROM task_reminders r JOIN tasks t ON t.id=r.task_id WHERE t.project_id=$1 AND t.deleted_at IS NULL AND ($2::bigint=0 OR r.id=$2)
-- relation
SELECT r.task_id || ':' || r.other_task_id || ':' || r.relation_kind AS key,r.task_id,r.other_task_id AS other_id,r.relation_kind
FROM task_relations r JOIN tasks t ON t.id=r.task_id AND t.project_id=$1 AND t.deleted_at IS NULL
    JOIN tasks o ON o.id=r.other_task_id AND o.project_id=$1 AND o.deleted_at IS NULL
WHERE ($2::bigint=0 OR t.id=$2)
