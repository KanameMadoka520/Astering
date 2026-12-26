-- All identifiers are reserved once per row. Only source project views
-- participate, excluding placements in other people's saved filters.
WITH
vt AS MATERIALIZED (
    SELECT id AS old, nextval(pg_get_serial_sequence('project_views','id')) AS new
    FROM project_views WHERE project_id=$1 ORDER BY position,id
), bt AS MATERIALIZED (
    SELECT b.id AS old, nextval(pg_get_serial_sequence('buckets','id')) AS new,
           v.old AS old_view,v.new AS new_view
    FROM buckets b JOIN vt v ON b.project_view_id=v.old ORDER BY b.id
), tt AS MATERIALIZED (
    SELECT id AS old, nextval(pg_get_serial_sequence('tasks','id')) AS new,
           row_number() OVER (ORDER BY "index",id) AS num
    FROM tasks WHERE project_id=$1 AND deleted_at IS NULL
), atts AS MATERIALIZED (
    SELECT a.id AS old, nextval(pg_get_serial_sequence('task_attachments','id')) AS new,
           tt.old AS old_task, tt.new AS new_task, f.dest
    FROM task_attachments a JOIN tt ON a.task_id=tt.old
    JOIN unnest($4::bigint[],$5::bigint[]) AS f(src,dest) ON f.src=a.file_id
), views AS (
    INSERT INTO project_views(id,title,project_id,view_kind,filter,position,bucket_configuration_mode,
        bucket_configuration,default_bucket_id,done_bucket_id,updated,created)
    SELECT vt.new,v.title,$2,v.view_kind,v.filter,v.position,v.bucket_configuration_mode,
        v.bucket_configuration,COALESCE(d.new,0),COALESCE(done.new,0),now(),now()
    FROM vt JOIN project_views v ON v.id=vt.old
    LEFT JOIN bt d ON d.old=v.default_bucket_id AND d.old_view=v.id
    LEFT JOIN bt done ON done.old=v.done_bucket_id AND done.old_view=v.id
), lanes AS (
    INSERT INTO buckets(id,title,project_view_id,"limit",position,created,updated,created_by_id)
    SELECT bt.new,b.title,bt.new_view,b."limit",b.position,now(),now(),$3
    FROM bt JOIN buckets b ON b.id=bt.old
), copied AS (
    INSERT INTO tasks(id,title,description,project_id,done,done_at,due_date,repeat_after,
        repeat_mode,priority,start_date,end_date,all_day,all_day_start,all_day_end,
        hex_color,percent_done,"index",uid,cover_image_attachment_id,created,updated,created_by_id)
    SELECT tt.new,t.title,t.description,$2,t.done,t.done_at,t.due_date,t.repeat_after,
        t.repeat_mode,t.priority,t.start_date,t.end_date,t.all_day,t.all_day_start,t.all_day_end,
        t.hex_color,t.percent_done,tt.num,gen_random_uuid()::text,COALESCE(atts.new,0),now(),now(),$3
    FROM tasks t JOIN tt ON tt.old=t.id
    LEFT JOIN atts ON atts.old_task=t.id AND atts.old=t.cover_image_attachment_id
), counters AS (
    UPDATE project_task_counters SET last_index=(SELECT count(*) FROM tt) WHERE project_id=$2
), slots AS (
    INSERT INTO task_positions(task_id,project_view_id,position)
    SELECT tt.new,vt.new,p.position FROM task_positions p
    JOIN tt ON tt.old=p.task_id JOIN vt ON vt.old=p.project_view_id
), places AS (
    INSERT INTO task_buckets(bucket_id,task_id,project_view_id,repeat_return_mode,repeat_return_bucket_id)
    SELECT b.new,tt.new,b.new_view,
           CASE WHEN p.repeat_return_bucket_id>0 AND r.new IS NULL THEN 'default' ELSE p.repeat_return_mode END,
           COALESCE(r.new,0) FROM task_buckets p
    JOIN tt ON tt.old=p.task_id JOIN bt b ON b.old=p.bucket_id AND b.old_view=p.project_view_id
    LEFT JOIN bt r ON r.old=p.repeat_return_bucket_id AND r.old_view=p.project_view_id
), media AS (
    INSERT INTO task_attachments(id,task_id,file_id,created_by_id,created)
    SELECT new,new_task,dest,$3,now() FROM atts
), routines AS (
    INSERT INTO task_routines(task_id,enabled,paused,timezone,period,reset_hour,reset_minute,
        week_start,month_day,target,unit,revision,created,updated)
    SELECT tt.new,r.enabled,r.paused,r.timezone,r.period,r.reset_hour,r.reset_minute,
        r.week_start,r.month_day,r.target,r.unit,1,now(),now()
    FROM task_routines r JOIN tt ON tt.old=r.task_id
), reminders AS (
    INSERT INTO task_reminders(task_id,reminder,created,relative_period,relative_to)
    SELECT tt.new,r.reminder,now(),r.relative_period,r.relative_to
    FROM task_reminders r JOIN tt ON tt.old=r.task_id
), labels AS (
    INSERT INTO label_tasks(task_id,label_id,created)
    SELECT tt.new,l.label_id,now() FROM label_tasks l JOIN tt ON tt.old=l.task_id
), ancestors AS (
    SELECT ancestor_id AS project_id FROM project_ancestors WHERE project_id=$2
), eligible AS (
    SELECT p.owner_id uid FROM projects p JOIN ancestors a ON a.project_id=p.id
    UNION SELECT user_id FROM users_projects JOIN ancestors USING(project_id) WHERE permission BETWEEN 0 AND 2
    UNION SELECT tm.user_id FROM team_projects tp JOIN ancestors USING(project_id)
        JOIN team_members tm USING(team_id) WHERE tp.permission BETWEEN 0 AND 2
), assignees AS (
    INSERT INTO task_assignees(task_id,user_id,created)
    SELECT tt.new,a.user_id,now() FROM task_assignees a JOIN tt ON tt.old=a.task_id
    JOIN eligible e ON e.uid=a.user_id JOIN users u ON u.id=e.uid
), comments AS (
    INSERT INTO task_comments(comment,author_id,task_id,created,updated)
    SELECT c.comment,c.author_id,tt.new,c.created,c.updated FROM task_comments c JOIN tt ON tt.old=c.task_id ORDER BY c.id
), relations AS (
    INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
    SELECT t.new,u.new,r.relation_kind,$3,now() FROM task_relations r
    JOIN tt t ON t.old=r.task_id JOIN tt u ON u.old=r.other_task_id
), announcement AS (
    INSERT INTO project_announcements(project_id,title,content,revision,updated,updated_by_id)
    SELECT $2,title,content,1,now(),$3 FROM project_announcements
    WHERE project_id=$1 AND (title<>'' OR content<>'')
)
SELECT old_task,old,new_task,new FROM atts
