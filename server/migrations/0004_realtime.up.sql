-- Commit-time invalidations only. No raw SID, JWT, document, key, title or
-- share identifier may be present in a PostgreSQL NOTIFY payload.
CREATE FUNCTION astering_realtime_signal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_TABLE_NAME = 'notifications' THEN
        IF NEW.notifiable_id > 0 THEN
            PERFORM pg_notify('astering_live_v1','n:' || NEW.notifiable_id::text || ':' || NEW.id::text);
        END IF;
    ELSIF TG_TABLE_NAME = 'ai_connection_shares' THEN
        IF TG_OP <> 'INSERT' THEN
            PERFORM pg_notify('astering_live_v1','a:' || OLD.recipient_id::text);
        END IF;
        IF TG_OP <> 'DELETE' THEN
            PERFORM pg_notify('astering_live_v1','a:' || NEW.recipient_id::text);
        END IF;
    ELSIF TG_TABLE_NAME = 'sessions' THEN
        -- Each connection rechecks its own session. Other devices stay live.
        PERFORM pg_notify('astering_live_v1','s:' || OLD.user_id::text);
    ELSIF TG_TABLE_NAME = 'users' THEN
        PERFORM pg_notify('astering_live_v1','s:' || OLD.id::text);
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER astering_live_notifications AFTER INSERT ON notifications
    FOR EACH ROW EXECUTE FUNCTION astering_realtime_signal();
CREATE TRIGGER astering_live_grants AFTER INSERT OR UPDATE OR DELETE ON ai_connection_shares
    FOR EACH ROW EXECUTE FUNCTION astering_realtime_signal();
CREATE TRIGGER astering_live_sessions AFTER DELETE OR UPDATE OF id,user_id ON sessions
    FOR EACH ROW EXECUTE FUNCTION astering_realtime_signal();
CREATE TRIGGER astering_live_users AFTER DELETE OR UPDATE OF status,bot_owner_id ON users
    FOR EACH ROW EXECUTE FUNCTION astering_realtime_signal();
