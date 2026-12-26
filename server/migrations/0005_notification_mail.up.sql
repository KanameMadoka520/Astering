-- Only writers with explicit capture emit outbox entries. Original .81
-- notification rows remain the sole source of collaboration event details.
CREATE TABLE astering_notification_outbox (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient bytea NOT NULL,
    notification_id bigint UNIQUE REFERENCES notifications(id) ON DELETE CASCADE,
    trigger_at timestamp NOT NULL,
    task_ids bigint[],
    available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    sending_at timestamptz,
    attempts integer NOT NULL DEFAULT 0,
    CHECK ((notification_id IS NOT NULL AND task_ids IS NULL) OR
           (notification_id IS NULL AND cardinality(task_ids)>0 AND task_ids IS NOT NULL))
);
CREATE INDEX astering_notification_recipient ON astering_notification_outbox(user_id,id);
CREATE INDEX astering_notification_ready ON astering_notification_outbox(available_at,id) WHERE sending_at IS NULL;
CREATE INDEX astering_notification_expiry ON astering_notification_outbox(trigger_at);

CREATE FUNCTION astering_notification_mail() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF current_setting('astering.capture_mail',true) IS DISTINCT FROM 'on'
        OR NEW.name NOT IN ('task.created','task.deleted','task.assigned','task.mentioned',
                           'task.comment','task.reminder','project.created','team.member.added')
        THEN RETURN NULL;
    END IF;
    INSERT INTO astering_notification_outbox(user_id,notification_id,trigger_at,recipient)
    SELECT id,NEW.id,NEW.created,sha256(convert_to(email,'UTF8')) FROM users
    WHERE id=NEW.notifiable_id AND status=0 AND coalesce(bot_owner_id,0)=0
      AND nullif(deletion_scheduled_at,timestamp '0001-01-01') IS NULL
      AND coalesce(email,'')<>''
      AND (NEW.name<>'task.reminder' OR (email_reminders_enabled
            AND current_setting('astering.mail_reminders',true)='on'))
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END $$;
CREATE TRIGGER astering_mail AFTER INSERT ON notifications
    FOR EACH ROW EXECUTE FUNCTION astering_notification_mail();

-- Separate calendar-day receipts keep a daily summary out of the web inbox.
-- No title, task content, recipient address or transport secret is persisted.
CREATE TABLE astering_overdue_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    through_at timestamp NOT NULL,
    swept_at timestamp NOT NULL
);
INSERT INTO astering_overdue_state(through_at,swept_at)
VALUES(date_trunc('minute',statement_timestamp() AT TIME ZONE 'UTC')-interval '1 minute',
       statement_timestamp() AT TIME ZONE 'UTC'-interval '1 hour');
CREATE TABLE astering_overdue_receipts (
    user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    local_day date NOT NULL,
    trigger_at timestamp NOT NULL,
    mail boolean NOT NULL,
    hooks boolean NOT NULL,
    processed boolean NOT NULL DEFAULT false,
    PRIMARY KEY (user_id,local_day)
);
CREATE INDEX astering_overdue_ready ON astering_overdue_receipts(trigger_at,user_id) WHERE NOT processed;
CREATE INDEX astering_overdue_expiry ON astering_overdue_receipts(trigger_at);
