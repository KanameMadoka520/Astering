-- Aggregate before joining. Never select business content, credentials, or emails.
WITH p AS (
    SELECT owner_id, COUNT(*) AS projects_owned,
           COUNT(*) FILTER(WHERE is_archived) AS projects_archived,
           COUNT(*) FILTER(WHERE created BETWEEN $1::timestamp-INTERVAL '24h' AND $1) AS projects_created_24h,
           COUNT(*) FILTER(WHERE created BETWEEN $1::timestamp-INTERVAL '7 days' AND $1) AS projects_created_7d
    FROM projects GROUP BY owner_id
), t AS (
    SELECT p.owner_id, COUNT(*) AS tasks_owned
    FROM tasks JOIN projects p ON p.id=tasks.project_id
    WHERE tasks.deleted_at IS NULL GROUP BY p.owner_id
), tc AS (
    SELECT created_by_id, COUNT(*) AS tasks_created FROM tasks
    WHERE deleted_at IS NULL GROUP BY created_by_id
), f AS (
    SELECT created_by_id, COUNT(*) AS files_uploaded, SUM(size)::bigint AS file_bytes
    FROM files GROUP BY created_by_id
), d AS (
    SELECT owner_id, COUNT(*) AS drive_files, SUM(size)::bigint AS drive_file_bytes,
        COUNT(*) FILTER(WHERE trashed_at>TIMESTAMP '1971-01-01') AS drive_trashed_files,
        (SUM(size) FILTER(WHERE trashed_at>TIMESTAMP '1971-01-01'))::bigint AS drive_trashed_bytes
    FROM drive_files JOIN files ON files.id=drive_files.file_id GROUP BY owner_id
), c AS (
    SELECT s.owner_id, COUNT(DISTINCT s.id) AS compass_spaces_owned, COUNT(e.id) AS compass_entries_owned
    FROM compass_spaces s LEFT JOIN compass_entries e ON e.space_id=s.id GROUP BY s.owner_id
)
SELECT u.id,u.username,COALESCE(u.name,'') AS name,u.created,u.status,
       COALESCE(u.is_admin,false) AS is_admin,COALESCE(u.bot_owner_id,0) AS bot_owner_id,
       NULLIF(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') AS deletion_scheduled_at,
       COALESCE(p.projects_owned,0) AS projects_owned, COALESCE(p.projects_archived,0) AS projects_archived,
       COALESCE(p.projects_created_24h,0) AS projects_created_24h, COALESCE(p.projects_created_7d,0) AS projects_created_7d,
       COALESCE(t.tasks_owned,0) AS tasks_owned, COALESCE(tc.tasks_created,0) AS tasks_created,
       COALESCE(f.files_uploaded,0) AS files_uploaded, COALESCE(f.file_bytes,0) AS file_bytes,
       COALESCE(d.drive_files,0) AS drive_files, COALESCE(d.drive_file_bytes,0) AS drive_file_bytes,
       COALESCE(d.drive_trashed_files,0) AS drive_trashed_files, COALESCE(d.drive_trashed_bytes,0) AS drive_trashed_bytes,
       COALESCE(c.compass_spaces_owned,0) AS compass_spaces_owned, COALESCE(c.compass_entries_owned,0) AS compass_entries_owned
FROM users u
LEFT JOIN p ON p.owner_id=u.id LEFT JOIN t ON t.owner_id=u.id LEFT JOIN tc ON tc.created_by_id=u.id
LEFT JOIN f ON f.created_by_id=u.id LEFT JOIN d ON d.owner_id=u.id LEFT JOIN c ON c.owner_id=u.id
ORDER BY u.id LIMIT 100001
