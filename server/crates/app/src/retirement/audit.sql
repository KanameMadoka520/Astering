-- Aggregate-only preflight for an isolated .81 copy. No .0002 schema needed.
-- A pending schedule requires review before permitting the .81 cron to run.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
WITH pending AS (
  SELECT id,status,is_admin,bot_owner_id,deletion_scheduled_at
    FROM users WHERE deletion_scheduled_at > TIMESTAMP '0001-01-01'
), affected AS (
  SELECT id FROM pending UNION SELECT u.id FROM users u JOIN pending p ON p.id=u.bot_owner_id
), owned AS (
  SELECT id,parent_project_id FROM projects WHERE owner_id IN (SELECT id FROM affected)
), orphan_drive AS (
  SELECT owner_id FROM drive_files d WHERE d.owner_id>0 AND NOT EXISTS (SELECT FROM users WHERE id=d.owner_id)
  UNION SELECT owner_id FROM drive_chat_refs d WHERE d.owner_id>0 AND NOT EXISTS (SELECT FROM users WHERE id=d.owner_id)
)
SELECT
 (SELECT count(*) FROM pending) AS scheduled,
 (SELECT count(*) FROM pending WHERE deletion_scheduled_at < statement_timestamp() AT TIME ZONE 'UTC') AS due_now,
 (SELECT count(*) FROM pending WHERE status<>0 OR COALESCE(bot_owner_id,0)>0) AS pending_not_active_human,
 (SELECT count(*) FROM pending WHERE is_admin) AS pending_instance_admins,
 (SELECT count(*) FROM users u WHERE u.is_admin AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0
  AND u.id NOT IN (SELECT id FROM affected)) AS remaining_active_admins,
 (SELECT count(*) FROM owned WHERE EXISTS (SELECT FROM users_projects s WHERE s.project_id=owned.id)
                        OR EXISTS (SELECT FROM team_projects s WHERE s.project_id=owned.id)
                        OR EXISTS (SELECT FROM link_shares s WHERE s.project_id=owned.id)) AS shares_to_review,
 (SELECT count(*) FROM projects p LEFT JOIN projects root ON root.id=p.parent_project_id
  WHERE p.parent_project_id>0 AND p.owner_id IS DISTINCT FROM root.owner_id
   AND (p.id IN (SELECT id FROM owned) OR root.id IN (SELECT id FROM owned))) AS mixed_ownership_edges,
 (SELECT count(DISTINCT m.team_id) FROM team_members m
   WHERE m.admin AND m.user_id IN (SELECT id FROM affected) AND NOT EXISTS (
     SELECT FROM team_members a JOIN users u ON u.id=a.user_id
      WHERE a.team_id=m.team_id AND a.admin AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0
        AND u.id NOT IN (SELECT id FROM affected))) AS teams_at_risk,
 (SELECT count(*) FROM orphan_drive) AS missing_owners_for_review;
COMMIT;
