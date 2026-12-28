AND EXISTS (
    SELECT FROM users u WHERE u.id = l.created_by_id AND u.is_admin AND u.status = 0
    AND COALESCE(u.bot_owner_id,0) = 0
    AND NULLIF(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL
)
AND NOT EXISTS (
    SELECT FROM user_invite_link_teams it
    LEFT JOIN teams t ON t.id = it.team_id
    WHERE it.invite_link_id = l.id AND (
        t.id IS NULL OR COALESCE(t.external_id,'') <> ''
        OR NOT EXISTS (SELECT FROM team_members m WHERE m.team_id = it.team_id
            AND m.user_id = l.created_by_id AND m.admin)
    )
)
