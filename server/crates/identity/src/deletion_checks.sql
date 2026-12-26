-- Applies both to new requests and to imported legacy schedules. Do not
-- implicitly promote a reader, abandon a team or delete a collaborator's
-- branch. Only rows of this account and its own bots can be private.
WITH people AS (
    SELECT id FROM users WHERE id=$1 OR bot_owner_id=$1
), owned AS (
    SELECT p.id,p.parent_project_id FROM projects p JOIN people u ON u.id=p.owner_id
)
SELECT CASE
    WHEN EXISTS (SELECT FROM users WHERE bot_owner_id=$1 AND is_admin) THEN 1050
    WHEN EXISTS (SELECT FROM owned o JOIN users_projects s ON s.project_id=o.id
                  WHERE s.user_id NOT IN (SELECT id FROM people))
      OR EXISTS (SELECT FROM owned o JOIN team_projects s ON s.project_id=o.id)
      OR EXISTS (SELECT FROM owned o JOIN link_shares s ON s.project_id=o.id)
    THEN 1051
    WHEN EXISTS (SELECT FROM owned o WHERE o.parent_project_id>0
                    AND o.parent_project_id NOT IN (SELECT id FROM owned))
      OR EXISTS (SELECT FROM projects p JOIN owned o ON o.id=p.parent_project_id
                    WHERE p.id NOT IN (SELECT id FROM owned))
    THEN 1052
    WHEN EXISTS (
        SELECT FROM team_members m JOIN people p ON m.user_id=p.id
        WHERE m.admin AND NOT EXISTS (
            SELECT FROM team_members other JOIN users u ON u.id=other.user_id
            WHERE other.team_id=m.team_id AND other.admin AND u.status=0
              AND COALESCE(u.bot_owner_id,0)=0
              AND NULLIF(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL
              AND u.id NOT IN (SELECT id FROM people)))
    THEN 1053
    ELSE 0 END
