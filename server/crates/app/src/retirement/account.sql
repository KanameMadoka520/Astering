-- This set contains only locked, eligible accounts and their own bots.
-- Shared task descriptions, historical authors, team spaces and actual
-- check-ins survive. Remove account access and personal documents only.
WITH
filter_ids AS (SELECT -1-id AS id FROM saved_filters WHERE owner_id=ANY($1)),
filter_views AS (SELECT id FROM project_views WHERE project_id IN (SELECT id FROM filter_ids)),
removed_buckets AS (DELETE FROM buckets WHERE project_view_id IN (SELECT id FROM filter_views)),
lanes AS (DELETE FROM task_buckets WHERE project_view_id IN (SELECT id FROM filter_views)),
positions AS (DELETE FROM task_positions WHERE project_view_id IN (SELECT id FROM filter_views)),
views AS (DELETE FROM project_views WHERE id IN (SELECT id FROM filter_views)),
filters AS (DELETE FROM saved_filters WHERE owner_id=ANY($1)),
-- Private project tasks are gone. Keep labels used by other tasks (even
-- soft-deleted ones) or by a surviving .81 snapshot's task:label pair.
private_labels AS (
    DELETE FROM labels l WHERE l.created_by_id=ANY($1)
      AND NOT EXISTS (SELECT FROM label_tasks a WHERE a.label_id=l.id)
      AND NOT EXISTS (SELECT FROM project_version_entities v
                      WHERE v.kind='label' AND split_part(v.entity_id,':',2)=l.id::text)
),
tasks AS (DELETE FROM task_assignees WHERE user_id=ANY($1)),
removed_subscriptions AS (DELETE FROM subscriptions WHERE user_id=ANY($1)),
members AS (DELETE FROM team_members WHERE user_id=ANY($1)),
shares AS (DELETE FROM users_projects WHERE user_id=ANY($1)),
removed_reactions AS (DELETE FROM reactions WHERE user_id=ANY($1)),
stars AS (DELETE FROM favorites WHERE user_id=ANY($1)),
unread AS (DELETE FROM task_unread_statuses WHERE user_id=ANY($1)),
keys AS (DELETE FROM api_tokens WHERE owner_id=ANY($1)),
removed_totp AS (DELETE FROM totp WHERE user_id=ANY($1)),
oauth AS (DELETE FROM oauth_codes WHERE user_id=ANY($1)),
proofs AS (DELETE FROM user_tokens WHERE user_id=ANY($1)),
accounts AS (DELETE FROM aster_remembered_accounts WHERE session_id IN
    (SELECT id FROM sessions WHERE user_id=ANY($1))),
removed_sessions AS (DELETE FROM sessions WHERE user_id=ANY($1)),
hooks AS (DELETE FROM webhooks WHERE created_by_id=ANY($1) OR user_id=ANY($1)),
links AS (DELETE FROM link_shares WHERE shared_by_id=ANY($1)),
invited AS (DELETE FROM user_invite_link_teams WHERE invite_link_id IN
    (SELECT id FROM user_invite_links WHERE created_by_id=ANY($1))),
invites AS (DELETE FROM user_invite_links WHERE created_by_id=ANY($1)),
messages AS (DELETE FROM notifications WHERE notifiable_id=ANY($1)),
models AS (DELETE FROM ai_connection_shares WHERE owner_id=ANY($1) OR recipient_id=ANY($1)),
organizers AS (DELETE FROM aster_note_organizations WHERE owner_id=ANY($1) OR note_id IN (SELECT id FROM aster_notes WHERE owner_id=ANY($1))),
transcripts AS (DELETE FROM aster_note_segments WHERE note_id IN (SELECT id FROM aster_notes WHERE owner_id=ANY($1))),
notes AS (DELETE FROM aster_notes WHERE owner_id=ANY($1)),
personal_spaces AS (SELECT id FROM compass_spaces WHERE team_id=0 AND owner_id=ANY($1)),
revisions AS (DELETE FROM compass_revisions WHERE entry_id IN
    (SELECT id FROM compass_entries WHERE space_id IN(SELECT id FROM personal_spaces))),
entry_media AS (DELETE FROM compass_entry_media WHERE space_id IN (SELECT id FROM personal_spaces)),
entries AS (DELETE FROM compass_entries WHERE space_id IN (SELECT id FROM personal_spaces)),
media AS (DELETE FROM compass_media WHERE space_id IN (SELECT id FROM personal_spaces) RETURNING file_id),
spaces AS (DELETE FROM compass_spaces WHERE id IN (SELECT id FROM personal_spaces) RETURNING background_file_id),
imports AS (DELETE FROM migration_status WHERE user_id=ANY($1) RETURNING upload_file_id),
removed AS (DELETE FROM users WHERE id=ANY($1)
    RETURNING id,export_file_id,avatar_provider,avatar_file_id)
SELECT ARRAY(SELECT id FROM removed ORDER BY id),
       ARRAY(SELECT export_file_id FROM removed WHERE export_file_id>0
             UNION SELECT avatar_file_id FROM removed WHERE avatar_provider='upload' AND avatar_file_id>0
             UNION SELECT upload_file_id FROM imports WHERE upload_file_id>0
             UNION SELECT file_id FROM media WHERE file_id>0
             UNION SELECT background_file_id FROM spaces WHERE background_file_id>0)
