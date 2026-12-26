-- Only 3.0 writers explicitly opting into capture emit events. Receivers,
-- passwords and signing keys remain in .81 webhooks, never in the outbox.
CREATE TABLE astering_webhook_outbox (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    hook_id bigint NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    owner_id bigint NOT NULL,
    project_id bigint NOT NULL,
    event_name text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    attempts integer NOT NULL DEFAULT 0,
    lease uuid
);
CREATE INDEX astering_webhook_due ON astering_webhook_outbox (available_at,id);
CREATE INDEX astering_webhook_stream ON astering_webhook_outbox (hook_id,id);

CREATE FUNCTION astering_hook_person(uid bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT jsonb_build_object('id',id,'name',coalesce(name,''),'username',username)
    FROM users WHERE id=uid AND status=0
$$;

CREATE FUNCTION astering_hook_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
    r record;
    t tasks%ROWTYPE;
    p projects%ROWTYPE;
    pid bigint; tid bigint; recipient bigint; uid bigint;
    event text;
    data jsonb := '{}'::jsonb;
    action text := CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'DELETE' THEN 'deleted' ELSE 'updated' END;
BEGIN
    IF current_setting('astering.capture_hooks',true) IS DISTINCT FROM 'on'
       OR NOT EXISTS (SELECT FROM webhooks) THEN RETURN NULL; END IF;
    IF TG_OP='DELETE' THEN r:=OLD; ELSE r:=NEW; END IF;
    CASE TG_TABLE_NAME
    WHEN 'tasks' THEN
        t:=r;
        IF TG_OP='UPDATE' AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at AND
            NULLIF(NEW.deleted_at, timestamp '0001-01-01') IS NOT NULL THEN action:='deleted';
        ELSIF TG_OP='DELETE' AND NULLIF(OLD.deleted_at, timestamp '0001-01-01') IS NOT NULL THEN
            RETURN NULL; -- already dispatched at soft delete
        END IF;
        event:='task.'||action;
    WHEN 'task_assignees' THEN
        tid:=r.task_id; event:='task.assignee.'||action;
        data:=jsonb_build_object('assignee',astering_hook_person(r.user_id));
    WHEN 'task_comments' THEN
        tid:=r.task_id; event:='task.comment.'||CASE WHEN TG_OP='UPDATE' THEN 'edited' ELSE action END;
        data:=jsonb_build_object('comment',jsonb_build_object('id',r.id,'comment',r.comment,
            'author',astering_hook_person(r.author_id),'created',r.created AT TIME ZONE 'UTC',
            'updated',r.updated AT TIME ZONE 'UTC'));
    WHEN 'task_attachments' THEN
        tid:=r.task_id; event:='task.attachment.'||action;
        data:=jsonb_build_object('attachment',jsonb_build_object('id',r.id,'task_id',tid,
            'file',jsonb_build_object('id',r.file_id),'created',r.created AT TIME ZONE 'UTC'));
    WHEN 'task_relations' THEN
        tid:=r.task_id; event:='task.relation.'||action;
        data:=jsonb_build_object('relation',jsonb_build_object('id',r.id,'task_id',tid,
            'other_task_id',r.other_task_id,'relation_kind',r.relation_kind));
    WHEN 'projects' THEN
        p:=r; event:='project.'||action;
    WHEN 'users_projects' THEN
        pid:=r.project_id; event:='project.shared.user';
        data:=jsonb_build_object('user',astering_hook_person(r.user_id));
    WHEN 'team_projects' THEN
        pid:=r.project_id; event:='project.shared.team';
        data:=jsonb_build_object('team',(SELECT jsonb_build_object('id',id,'name',name) FROM teams WHERE id=r.team_id));
    WHEN 'notifications' THEN
        IF r.name NOT IN ('task.reminder','task.overdue') THEN RETURN NULL; END IF;
        tid:=(r.notification->'task'->>'id')::bigint; recipient:=r.notifiable_id;
        event:=CASE WHEN r.name='task.reminder' THEN 'task.reminder.fired' ELSE 'task.overdue' END;
        data:=jsonb_build_object('user',astering_hook_person(recipient));
        IF r.name='task.reminder' THEN
            data:=data||jsonb_build_object('reminder',jsonb_build_object(
                'reminder',r.notification->'reminder_trigger_at',
                'id',split_part(r.notification->>'reminder_key',':',2)));
        END IF;
    END CASE;
    IF tid IS NOT NULL THEN SELECT * INTO t FROM tasks WHERE id=tid; END IF;
    IF p.id IS NULL THEN SELECT * INTO p FROM projects WHERE id=coalesce(pid,t.project_id); END IF;
    IF p.id IS NULL THEN RETURN NULL; END IF;
    IF NOT EXISTS(SELECT FROM webhooks w WHERE w.events::jsonb ? event AND
         (w.project_id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id=p.id)
           OR (w.user_id=recipient AND coalesce(w.project_id,0)=0))) THEN RETURN NULL; END IF;
    data:=data||jsonb_build_object('project',jsonb_build_object('id',p.id,'title',p.title,
        'identifier',coalesce(p.identifier,''),'parent_project_id',coalesce(p.parent_project_id,0)));
    IF t.id IS NOT NULL THEN
        data:=data||jsonb_build_object('task',jsonb_build_object(
            'id',t.id,'project_id',p.id,'index',t.index,'title',t.title,'description',coalesce(t.description,''),
            'done',coalesce(t.done,false),'priority',coalesce(t.priority,0),'percent_done',coalesce(t.percent_done,0),
            'created',t.created AT TIME ZONE 'UTC','updated',t.updated AT TIME ZONE 'UTC',
            'due_date',t.due_date AT TIME ZONE 'UTC','start_date',t.start_date AT TIME ZONE 'UTC',
            'end_date',t.end_date AT TIME ZONE 'UTC'));
    END IF;
    uid:=nullif(current_setting('astering.actor_id',true),'')::bigint;
    IF uid>0 AND recipient IS NULL THEN data:=data||jsonb_build_object('doer',astering_hook_person(uid)); END IF;
    INSERT INTO astering_webhook_outbox(hook_id,owner_id,project_id,event_name,payload)
        SELECT w.id,w.created_by_id,p.id,event,jsonb_build_object('time',statement_timestamp(),'event_name',event,'data',data)
        FROM webhooks w JOIN users u ON u.id=w.created_by_id AND u.status=0
        WHERE w.events::jsonb ? event AND (
            (w.project_id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id=p.id)
             AND coalesce(w.user_id,0)=0)
            OR (w.user_id=recipient AND w.created_by_id=recipient AND coalesce(w.project_id,0)=0))
        ORDER BY w.id;
    RETURN NULL;
END $$;

CREATE TRIGGER astering_hooks AFTER INSERT OR UPDATE OR DELETE ON tasks
    FOR EACH ROW EXECUTE FUNCTION astering_hook_change();
CREATE TRIGGER astering_hooks AFTER INSERT OR DELETE ON task_assignees
    FOR EACH ROW EXECUTE FUNCTION astering_hook_change();
CREATE TRIGGER astering_hooks AFTER INSERT OR UPDATE OR DELETE ON task_comments
    FOR EACH ROW EXECUTE FUNCTION astering_hook_change();
CREATE TRIGGER astering_hooks AFTER INSERT OR DELETE ON task_attachments
    FOR EACH ROW EXECUTE FUNCTION astering_hook_change();
CREATE TRIGGER astering_hooks AFTER INSERT OR DELETE ON task_relations
    FOR EACH ROW EXECUTE FUNCTION astering_hook_change();
CREATE TRIGGER astering_hooks AFTER UPDATE OR DELETE ON projects
    FOR EACH ROW EXECUTE FUNCTION astering_hook_change();
CREATE TRIGGER astering_hooks AFTER INSERT ON users_projects
    FOR EACH ROW EXECUTE FUNCTION astering_hook_change();
CREATE TRIGGER astering_hooks AFTER INSERT ON team_projects
    FOR EACH ROW EXECUTE FUNCTION astering_hook_change();
CREATE TRIGGER astering_hooks AFTER INSERT ON notifications
    FOR EACH ROW WHEN (NEW.name IN ('task.reminder','task.overdue')) EXECUTE FUNCTION astering_hook_change();
