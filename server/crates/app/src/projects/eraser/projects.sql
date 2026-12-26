-- The scope is a locked set of project IDs, never a project title or a user ID.
-- Delete checkpoint pins in this scope only: another project may still reference
-- an attachment, or hold the last checkpoint of a task which changed projects.
WITH
owned_views AS (SELECT id FROM project_views WHERE project_id=ANY($1)),
counter AS (DELETE FROM project_version_counters WHERE project_id=ANY($1)),
objects AS (DELETE FROM project_version_objects WHERE project_id=ANY($1)),
plans AS (DELETE FROM project_version_schedules WHERE project_id=ANY($1)),
entries AS (DELETE FROM project_version_entities WHERE version_id IN(
    SELECT id FROM project_versions WHERE project_id=ANY($1))),
pins AS (DELETE FROM project_version_task_refs WHERE project_id=ANY($1)),
media AS (DELETE FROM project_version_file_refs WHERE project_id=ANY($1) RETURNING file_id),
checkpoints AS (DELETE FROM project_versions WHERE project_id=ANY($1)),
prefs AS (UPDATE users SET default_project_id=0 WHERE default_project_id=ANY($1)),
positions AS (DELETE FROM task_positions WHERE project_view_id IN(SELECT id FROM owned_views)),
lanes AS (DELETE FROM task_buckets WHERE project_view_id IN(SELECT id FROM owned_views)),
buckets AS (DELETE FROM buckets WHERE project_view_id IN(SELECT id FROM owned_views)),
views AS (DELETE FROM project_views WHERE project_id=ANY($1)),
favs AS (DELETE FROM favorites WHERE entity_id=ANY($1) AND kind=2),
subs AS (DELETE FROM subscriptions WHERE entity_id=ANY($1) AND entity_type=2),
hooks AS (DELETE FROM webhooks WHERE project_id=ANY($1)),
links AS (DELETE FROM link_shares WHERE project_id=ANY($1)),
members AS (DELETE FROM users_projects WHERE project_id=ANY($1)),
teams AS (DELETE FROM team_projects WHERE project_id=ANY($1)),
tree AS (DELETE FROM project_ancestors WHERE project_id=ANY($1) OR ancestor_id=ANY($1)),
aliases AS (DELETE FROM task_index_aliases WHERE project_id=ANY($1)),
seq AS (DELETE FROM project_task_counters WHERE project_id=ANY($1)),
life AS (DELETE FROM project_lifecycle_events WHERE project_id=ANY($1)),
announcements AS (DELETE FROM project_announcements WHERE project_id=ANY($1)),
removed AS (DELETE FROM projects WHERE id=ANY($1) RETURNING id,background_file_id)
SELECT ARRAY(SELECT id FROM removed ORDER BY id),
       ARRAY(SELECT file_id FROM media WHERE file_id>0
             UNION SELECT background_file_id FROM removed WHERE background_file_id>0 ORDER BY 1)
