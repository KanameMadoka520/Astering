-- Send an invalidation to the recipient, including a user who just lost
-- access. A revoked project must not be looked up to decide who receives it.
-- NOTIFY is transactional and coalesces duplicate (channel, payload) pairs.
CREATE FUNCTION public.astering_project_access_signal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    old_team bigint;
    new_team bigint;
    old_parent bigint;
    new_parent bigint;
BEGIN
    IF TG_TABLE_NAME = 'projects' THEN
        -- Moving a branch does not change any sharing rows. Both the old
        -- and the new ancestor chains can affect the entire subtree. The
        -- subtree's own closure rows might already have been replaced.
        IF TG_OP = 'UPDATE' THEN
            IF OLD.owner_id IS DISTINCT FROM NEW.owner_id THEN
                IF NEW.owner_id > 0 THEN
                    PERFORM pg_notify('astering_live_v1','p:' || NEW.owner_id::text);
                END IF;
                IF OLD.owner_id > 0 THEN
                    PERFORM pg_notify('astering_live_v1','p:' || OLD.owner_id::text);
                END IF;
            END IF;
            IF OLD.parent_project_id IS NOT DISTINCT FROM NEW.parent_project_id THEN
                RETURN NULL;
            END IF;
        END IF;
        IF TG_OP <> 'INSERT' THEN
            old_parent := OLD.parent_project_id;
            IF TG_OP = 'DELETE' AND OLD.owner_id > 0 THEN
                PERFORM pg_notify('astering_live_v1','p:' || OLD.owner_id::text);
            END IF;
        END IF;
        IF TG_OP <> 'DELETE' THEN
            new_parent := NEW.parent_project_id;
        END IF;
        IF old_parent > 0 OR new_parent > 0 THEN
            PERFORM pg_notify('astering_live_v1','p:' || uid::text) FROM (
                WITH parents AS (
                    SELECT ancestor_id AS id FROM public.project_ancestors
                    WHERE project_id IN (old_parent,new_parent)
                )
                SELECT owner_id AS uid FROM public.projects JOIN parents USING(id)
                UNION SELECT user_id FROM public.users_projects u JOIN parents p ON u.project_id=p.id
                UNION SELECT user_id FROM public.team_projects t JOIN public.team_members USING(team_id)
                      JOIN parents p ON t.project_id=p.id
            ) recipients WHERE uid > 0;
        END IF;
    ELSIF TG_TABLE_NAME = 'team_projects' THEN
        IF TG_OP <> 'INSERT' THEN
            old_team := OLD.team_id;
        END IF;
        IF TG_OP <> 'DELETE' THEN
            new_team := NEW.team_id;
        END IF;
        PERFORM pg_notify('astering_live_v1','p:' || member.user_id::text)
        FROM public.team_members member
        WHERE member.team_id IN (old_team,new_team) AND member.user_id > 0;
    ELSE
        IF TG_OP <> 'INSERT' AND OLD.user_id > 0 THEN
            PERFORM pg_notify('astering_live_v1','p:' || OLD.user_id::text);
        END IF;
        IF TG_OP <> 'DELETE' AND NEW.user_id > 0 THEN
            PERFORM pg_notify('astering_live_v1','p:' || NEW.user_id::text);
        END IF;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER astering_access_direct
    AFTER INSERT OR DELETE OR UPDATE OF user_id,project_id,permission ON public.users_projects
    FOR EACH ROW EXECUTE FUNCTION public.astering_project_access_signal();
CREATE TRIGGER astering_access_members
    AFTER INSERT OR DELETE OR UPDATE OF user_id,team_id,admin ON public.team_members
    FOR EACH ROW EXECUTE FUNCTION public.astering_project_access_signal();
CREATE TRIGGER astering_access_teams
    AFTER INSERT OR DELETE OR UPDATE OF team_id,project_id,permission ON public.team_projects
    FOR EACH ROW EXECUTE FUNCTION public.astering_project_access_signal();
CREATE TRIGGER astering_access_branch
    AFTER INSERT OR DELETE OR UPDATE OF parent_project_id,owner_id ON public.projects
    FOR EACH ROW EXECUTE FUNCTION public.astering_project_access_signal();
