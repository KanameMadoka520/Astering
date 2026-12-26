-- The .81 countdown is email-only. Preserve the last reminder time for a
-- compatible rollback and avoid signalling a cancelled or elapsed deadline.
WITH pending AS (
    SELECT id,email,deletion_scheduled_at,
       CASE WHEN deletion_scheduled_at<=$1::timestamp+interval '1 day' THEN 'deletion.1'
            WHEN deletion_scheduled_at<=$1+interval '2 days' THEN 'deletion.2'
            ELSE 'deletion.3' END AS kind
    FROM users WHERE id>$2 AND status=0 AND coalesce(bot_owner_id,0)=0 AND coalesce(email,'')<>''
      AND deletion_scheduled_at>$1 AND deletion_scheduled_at<=$1+interval '3 days'
      AND (deletion_last_reminder_sent IS NULL OR deletion_last_reminder_sent<=$1-interval '1 day')
    ORDER BY id LIMIT 256 FOR UPDATE SKIP LOCKED
), receipts AS (
    INSERT INTO astering_account_warnings(user_id,subject_id,kind,deadline,recipient)
    SELECT id,0,kind,deletion_scheduled_at,sha256(convert_to(email,'UTF8'))
    FROM pending ON CONFLICT DO NOTHING RETURNING user_id
), marked AS (
    UPDATE users SET deletion_last_reminder_sent=$1 WHERE id IN (SELECT user_id FROM receipts)
)
SELECT max(id) FROM pending
