-- Management controls must always reflect live identity and revocation state.
-- Credentials on a directly owned bot are also included in its owner's total.
WITH subjects AS (
    SELECT id AS uid,id FROM users WHERE id=ANY($1)
    UNION ALL SELECT bot_owner_id,id FROM users WHERE bot_owner_id=ANY($1)
), sessions_by_user AS (
    SELECT user_id,COUNT(*) AS n FROM sessions WHERE user_id IN(SELECT id FROM subjects) GROUP BY user_id
), tokens_by_user AS (
    SELECT owner_id,COUNT(*) AS n FROM api_tokens WHERE owner_id IN(SELECT id FROM subjects) GROUP BY owner_id
), totals AS (
    SELECT a.uid,COUNT(*) FILTER(WHERE a.uid<>a.id) AS bots,COALESCE(SUM(s.n),0)::bigint AS sessions,
           COALESCE(SUM(t.n),0)::bigint AS api_tokens
    FROM subjects a LEFT JOIN sessions_by_user s ON s.user_id=a.id
    LEFT JOIN tokens_by_user t ON t.owner_id=a.id GROUP BY a.uid
)
SELECT u.id,u.username,COALESCE(u.name,'') AS name,u.status,COALESCE(u.is_admin,false) AS is_admin,
       COALESCE(u.bot_owner_id,0) AS bot_owner_id,
       NULLIF(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') AS deletion_scheduled_at,
       t.bots,t.sessions,t.api_tokens FROM totals t JOIN users u ON u.id=t.uid
