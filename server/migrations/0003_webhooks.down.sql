DO $$ BEGIN
    IF EXISTS (SELECT FROM astering_webhook_outbox) THEN
        RAISE EXCEPTION 'Webhook queue must be drained or archived before rollback';
    END IF;
END $$;
DROP TRIGGER astering_hooks ON tasks;
DROP TRIGGER astering_hooks ON task_assignees;
DROP TRIGGER astering_hooks ON task_comments;
DROP TRIGGER astering_hooks ON task_attachments;
DROP TRIGGER astering_hooks ON task_relations;
DROP TRIGGER astering_hooks ON projects;
DROP TRIGGER astering_hooks ON users_projects;
DROP TRIGGER astering_hooks ON team_projects;
DROP TRIGGER astering_hooks ON notifications;
DROP FUNCTION astering_hook_change();
DROP FUNCTION astering_hook_person(bigint);
DROP TABLE astering_webhook_outbox;
