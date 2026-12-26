-- Additive to the .81 schema. Run once in a transaction before enabling jobs.
-- All times are UTC, matching the .81 timestamp-without-time-zone columns.
CREATE TABLE astering_reminder_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    through_at timestamp NOT NULL,
    swept_at timestamp NOT NULL
);
INSERT INTO astering_reminder_state(through_at,swept_at)
VALUES(date_trunc('minute',statement_timestamp() AT TIME ZONE 'UTC'),
       statement_timestamp() AT TIME ZONE 'UTC');

-- No task titles, recipient names, event bodies or credentials in the ledger.
-- Deliberately independent of user-cleared inboxes and editable reminders.
CREATE TABLE astering_reminder_receipts (
    reminder_id bigint NOT NULL CHECK (reminder_id>0),
    task_id bigint NOT NULL CHECK (task_id>0),
    trigger_at timestamp NOT NULL,
    trigger_minute timestamp GENERATED ALWAYS AS (date_trunc('minute',trigger_at)) STORED,
    PRIMARY KEY (reminder_id,trigger_at),
    UNIQUE (task_id,trigger_minute)
);
CREATE INDEX astering_reminders_gc ON astering_reminder_receipts(trigger_at);
CREATE INDEX astering_inbox_page ON notifications(notifiable_id,id DESC);
CREATE INDEX astering_inbox_subject ON notifications(notifiable_id,name,subject_id);
CREATE INDEX astering_routine_reminders ON task_reminders(id) WHERE relative_to='routine_period_end';
