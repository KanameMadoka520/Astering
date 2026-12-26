-- Only the specified projection can leave PostgreSQL. Never include a
-- password hash, pending email, preferences, private keys or session IDs.
WITH selection AS (
    SELECT id,username,name,email,subject,issuer,status,is_admin,bot_owner_id,created,updated
    FROM users WHERE ($1=0 OR id=$1) AND
       ($2='' OR username ILIKE '%'||$2||'%' OR email ILIKE '%'||$2||'%')
    ORDER BY CASE WHEN $2='' OR lower(username)=lower($2) OR lower(email)=lower($2) THEN 0
                  WHEN username ILIKE $2||'%' OR email ILIKE $2||'%' THEN 1 ELSE 2 END,id
    LIMIT $3 OFFSET $4
)
SELECT jsonb_strip_nulls(jsonb_build_object(
   'id',id,'name',COALESCE(name,''),'username',username,
   'email',NULLIF(email,''),'is_admin',is_admin,'status',status,
   'issuer',COALESCE(issuer,''),'subject',NULLIF(subject,''),
   'auth_provider',CASE WHEN issuer='ldap' THEN 'LDAP' WHEN issuer NOT IN ('','local') THEN issuer END,
   'bot_owner_id',NULLIF(bot_owner_id,0),
   'created',created AT TIME ZONE 'UTC','updated',updated AT TIME ZONE 'UTC'))
FROM selection
