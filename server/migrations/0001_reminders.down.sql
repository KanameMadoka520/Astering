-- Stop all reminder workers first. Removing the cursor/receipts destroys
-- replay history. The .81 inbox, tasks and reminder definitions are retained.
DROP INDEX astering_routine_reminders;
DROP INDEX astering_inbox_subject;
DROP INDEX astering_inbox_page;
DROP TABLE astering_reminder_receipts;
DROP TABLE astering_reminder_state;
