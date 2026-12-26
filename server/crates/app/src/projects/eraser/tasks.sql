-- All data-modifying expressions see the same pre-delete snapshot in PostgreSQL.
-- Keep real time entries and inbox history as in .81; these do not grant access.
WITH
checkins AS (DELETE FROM task_routine_checkins WHERE task_id=ANY($1)),
progress AS (DELETE FROM task_routine_progress WHERE task_id=ANY($1)),
routines AS (DELETE FROM task_routines WHERE task_id=ANY($1)),
assignees AS (DELETE FROM task_assignees WHERE task_id=ANY($1)),
favs AS (DELETE FROM favorites WHERE entity_id=ANY($1) AND kind=1),
labels AS (DELETE FROM label_tasks WHERE task_id=ANY($1)),
media AS (DELETE FROM task_attachments WHERE task_id=ANY($1) RETURNING file_id),
emoji AS (DELETE FROM reactions WHERE (entity_kind=0 AND entity_id=ANY($1))
    OR (entity_kind=1 AND entity_id IN(SELECT id FROM task_comments WHERE task_id=ANY($1)))),
comments AS (DELETE FROM task_comments WHERE task_id=ANY($1)),
unread AS (DELETE FROM task_unread_statuses WHERE task_id=ANY($1)),
relations AS (DELETE FROM task_relations WHERE task_id=ANY($1) OR other_task_id=ANY($1)),
reminders AS (DELETE FROM task_reminders WHERE task_id=ANY($1)),
subs AS (DELETE FROM subscriptions WHERE entity_type=3 AND entity_id=ANY($1)),
positions AS (DELETE FROM task_positions WHERE task_id=ANY($1)),
buckets AS (DELETE FROM task_buckets WHERE task_id=ANY($1)),
aliases AS (DELETE FROM task_index_aliases WHERE task_id=ANY($1)),
removed AS (DELETE FROM tasks WHERE id=ANY($1) RETURNING id)
SELECT ARRAY(SELECT id FROM removed ORDER BY id),
       ARRAY(SELECT DISTINCT file_id FROM media WHERE file_id>0 ORDER BY file_id)
