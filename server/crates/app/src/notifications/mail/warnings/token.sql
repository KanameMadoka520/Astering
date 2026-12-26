-- Legacy .81 warning rows are receipts too. Only the more urgent threshold
-- is selected, even when the previous scan was more than a day ago.
WITH pending AS (
    SELECT key.id,key.owner_id,key.title,key.expires_at,key.created,
        u.username,u.name,u.email,
        CASE WHEN key.expires_at<=$1::timestamp+interval '1 day'
             THEN 'api_token.expiring.day' ELSE 'api_token.expiring.week' END AS kind
    FROM api_tokens key JOIN users u ON u.id=key.owner_id
    WHERE key.id>$2 AND key.expires_at>$1 AND key.expires_at<=$1+interval '7 days'
      AND u.status=0 AND coalesce(u.bot_owner_id,0)=0
      AND nullif(u.deletion_scheduled_at,timestamp '0001-01-01') IS NULL
      AND coalesce(u.email,'')<>''
    ORDER BY key.id LIMIT 256 FOR SHARE OF key,u SKIP LOCKED
), receipts AS (
    INSERT INTO astering_account_warnings(user_id,subject_id,kind,deadline,recipient,finished_at)
    SELECT p.owner_id,p.id,p.kind,p.expires_at,sha256(convert_to(p.email,'UTF8')),
      CASE WHEN EXISTS(SELECT FROM notifications n WHERE n.notifiable_id=p.owner_id
          AND n.subject_id=p.id AND n.name=p.kind) THEN clock_timestamp() END
    FROM pending p ORDER BY p.id ON CONFLICT DO NOTHING
    RETURNING subject_id,kind,finished_at
), messages AS (
    INSERT INTO notifications(notifiable_id,name,subject_id,notification,created)
    SELECT p.owner_id,p.kind,p.id,jsonb_build_object(
        'user',jsonb_build_object('id',p.owner_id,'username',p.username,'name',coalesce(p.name,'')),
        'api_token',jsonb_build_object('id',p.id,'title',p.title,'owner_id',p.owner_id,
          'created',p.created AT TIME ZONE 'UTC','expires_at',p.expires_at AT TIME ZONE 'UTC')),
        $1
    FROM receipts r JOIN pending p ON p.id=r.subject_id AND p.kind=r.kind WHERE r.finished_at IS NULL
)
SELECT max(id) FROM pending
