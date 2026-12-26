-- Stop writers and consumers first. The normal migration runner wraps this
-- entire script in a transaction. Preserve dispatches and daily deduplication
-- evidence until they have been explicitly archived and reconciled.
DROP TRIGGER astering_mail ON notifications;
LOCK TABLE astering_notification_outbox,astering_overdue_state,astering_overdue_receipts IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS (SELECT FROM astering_notification_outbox) OR EXISTS (SELECT FROM astering_overdue_receipts)
        THEN RAISE EXCEPTION 'Archive and reconcile outstanding mail and overdue receipts before rollback';
    END IF;
END $$;
DROP FUNCTION astering_notification_mail();
DROP TABLE astering_notification_outbox,astering_overdue_receipts,astering_overdue_state;
