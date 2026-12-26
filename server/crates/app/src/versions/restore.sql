-- view
INSERT INTO project_views(id,project_id,title,view_kind,filter,position,bucket_configuration_mode,
    bucket_configuration,default_bucket_id,done_bucket_id,created,updated)
SELECT x.id,x.project_id,x.title,array_position(ARRAY['list','gantt','table','kanban'],x.view_kind)-1,
    x.filter,x.position,array_position(ARRAY['none','manual','filter'],x.bucket_configuration_mode)-1,
    x.bucket_configuration,x.default_bucket_id,x.done_bucket_id,now(),now()
FROM jsonb_to_recordset($1::jsonb) AS x(id bigint,project_id bigint,title text,view_kind text,filter json,
    position double precision,bucket_configuration_mode text,bucket_configuration json,default_bucket_id bigint,done_bucket_id bigint)
ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,view_kind=EXCLUDED.view_kind,
    filter=EXCLUDED.filter,position=EXCLUDED.position,bucket_configuration_mode=EXCLUDED.bucket_configuration_mode,
    bucket_configuration=EXCLUDED.bucket_configuration,default_bucket_id=EXCLUDED.default_bucket_id,
    done_bucket_id=EXCLUDED.done_bucket_id,updated=clock_timestamp()
WHERE project_views.project_id=EXCLUDED.project_id
-- bucket
INSERT INTO buckets(id,title,project_view_id,"limit",position,created,updated,created_by_id)
SELECT id,title,project_view_id,"limit",position,now(),now(),$2
FROM jsonb_populate_recordset(NULL::buckets,$1::jsonb)
ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,project_view_id=EXCLUDED.project_view_id,
    "limit"=EXCLUDED."limit",position=EXCLUDED.position,updated=clock_timestamp()
-- task
INSERT INTO tasks(id,title,description,project_id,done,done_at,due_date,repeat_after,repeat_mode,priority,
    start_date,end_date,all_day,all_day_start,all_day_end,hex_color,percent_done,index,
    cover_image_attachment_id,created,created_by_id,uid,updated)
SELECT id,title,description,project_id,done,nullif(done_at,'0001-01-01'),nullif(due_date,'0001-01-01'),
    repeat_after,repeat_mode,priority,nullif(start_date,'0001-01-01'),nullif(end_date,'0001-01-01'),
    all_day,all_day_start,all_day_end,hex_color,percent_done,index,cover_image_attachment_id,
    coalesce(nullif(created,'0001-01-01'),now()),coalesce((SELECT id FROM users WHERE id=t.created_by_id),$2),uid,clock_timestamp()
FROM jsonb_populate_recordset(NULL::tasks,$1::jsonb) t
ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,description=EXCLUDED.description,
    done=EXCLUDED.done,done_at=EXCLUDED.done_at,due_date=EXCLUDED.due_date,
    repeat_after=EXCLUDED.repeat_after,repeat_mode=EXCLUDED.repeat_mode,priority=EXCLUDED.priority,
    start_date=EXCLUDED.start_date,end_date=EXCLUDED.end_date,all_day=EXCLUDED.all_day,
    all_day_start=EXCLUDED.all_day_start,all_day_end=EXCLUDED.all_day_end,hex_color=EXCLUDED.hex_color,
    percent_done=EXCLUDED.percent_done,cover_image_attachment_id=EXCLUDED.cover_image_attachment_id,
    deleted_at=NULL,updated=clock_timestamp()
WHERE tasks.project_id=EXCLUDED.project_id
-- attachment
INSERT INTO task_attachments(id,task_id,file_id,created_by_id,created)
SELECT id,task_id,file_id,created_by_id,now() FROM jsonb_populate_recordset(NULL::task_attachments,$1::jsonb)
ON CONFLICT(id) DO NOTHING
-- position
INSERT INTO task_positions(task_id,project_view_id,position)
SELECT task_id,view_id,position FROM jsonb_to_recordset($1::jsonb) AS x(task_id bigint,view_id bigint,position double precision)
-- placement
INSERT INTO task_buckets(task_id,project_view_id,bucket_id,repeat_return_mode,repeat_return_bucket_id)
SELECT task_id,view_id,bucket_id,repeat_return_mode,repeat_return_bucket_id
FROM jsonb_to_recordset($1::jsonb) AS x(task_id bigint,view_id bigint,bucket_id bigint,repeat_return_mode text,repeat_return_bucket_id bigint)
WHERE bucket_id>0
-- assignee
INSERT INTO task_assignees(task_id,user_id,created)
SELECT task_id,other_id,now() FROM jsonb_to_recordset($1::jsonb) AS x(task_id bigint,other_id bigint)
-- label
INSERT INTO label_tasks(task_id,label_id,created)
SELECT task_id,other_id,now() FROM jsonb_to_recordset($1::jsonb) AS x(task_id bigint,other_id bigint)
-- relation
INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
SELECT task_id,other_id,relation_kind,$2,now()
FROM jsonb_to_recordset($1::jsonb) AS x(task_id bigint,other_id bigint,relation_kind text)
-- reminder
INSERT INTO task_reminders(task_id,reminder,relative_period,relative_to,created)
SELECT task_id,reminder,relative_period,relative_to,now() FROM jsonb_populate_recordset(NULL::task_reminders,$1::jsonb)
-- routine
INSERT INTO task_routines(task_id,enabled,paused,timezone,period,reset_hour,reset_minute,
    week_start,month_day,target,unit,revision,created,updated)
SELECT task_id,enabled,paused,timezone,period,reset_hour,reset_minute,week_start,month_day,target,unit,1,now(),now()
FROM jsonb_populate_recordset(NULL::task_routines,$1::jsonb)
ON CONFLICT(task_id) DO UPDATE SET enabled=EXCLUDED.enabled,paused=EXCLUDED.paused,
    timezone=EXCLUDED.timezone,period=EXCLUDED.period,reset_hour=EXCLUDED.reset_hour,
    reset_minute=EXCLUDED.reset_minute,week_start=EXCLUDED.week_start,month_day=EXCLUDED.month_day,
    target=EXCLUDED.target,unit=EXCLUDED.unit,revision=task_routines.revision+1,updated=clock_timestamp()
-- announcement
INSERT INTO project_announcements(project_id,title,content,revision,updated_by_id,updated)
SELECT project_id,title,content,1,$2,now() FROM jsonb_populate_recordset(NULL::project_announcements,$1::jsonb)
ON CONFLICT(project_id) DO UPDATE SET title=EXCLUDED.title,content=EXCLUDED.content,
    revision=project_announcements.revision+1,updated_by_id=EXCLUDED.updated_by_id,updated=clock_timestamp()
