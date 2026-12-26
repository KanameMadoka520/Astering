-- Run only against an isolated migration rehearsal database.
-- Read-only counts. Never export principals, titles, IDs or token material.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH bots AS (
    SELECT id,bot_owner_id FROM users WHERE bot_owner_id>0
), spaces AS (
    SELECT s.id,s.owner_id,s.background_file_id
    FROM compass_spaces s JOIN bots b ON b.id=s.owner_id
    WHERE s.team_id=0
)
SELECT
    (SELECT count(*) FROM bots) AS bots,
    (SELECT count(*) FROM bots b WHERE NOT EXISTS(
        SELECT FROM users u WHERE u.id=b.bot_owner_id AND COALESCE(u.bot_owner_id,0)=0
    )) AS bots_without_human_owner,
    (SELECT count(DISTINCT owner_id) FROM spaces) AS bots_with_private_spaces,
    (SELECT count(*) FROM spaces) AS private_spaces,
    (SELECT count(*) FROM spaces WHERE background_file_id>0) AS private_backgrounds,
    (SELECT count(*) FROM compass_entries e JOIN spaces s ON s.id=e.space_id) AS private_entries,
    (SELECT count(*) FROM compass_revisions r JOIN compass_entries e ON e.id=r.entry_id
      JOIN spaces s ON s.id=e.space_id) AS private_revisions,
    (SELECT count(*) FROM compass_media m JOIN spaces s ON s.id=m.space_id) AS private_mounts,
    (SELECT count(*) FROM bots b WHERE EXISTS(SELECT FROM projects WHERE owner_id=b.id)) AS owning_projects,
    (SELECT count(*) FROM bots b WHERE EXISTS(SELECT FROM team_members m WHERE m.user_id=b.id
        AND m.admin AND NOT EXISTS(SELECT FROM team_members k JOIN users u ON u.id=k.user_id
         WHERE k.team_id=m.team_id AND k.admin AND k.user_id<>b.id AND u.status=0
         AND COALESCE(u.bot_owner_id,0)=0))) AS missing_another_active_human_admin;
ROLLBACK;
