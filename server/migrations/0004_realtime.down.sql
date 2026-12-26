-- Stop candidate WebSocket listeners before removing commit signals.
DROP TRIGGER astering_live_users ON users;
DROP TRIGGER astering_live_sessions ON sessions;
DROP TRIGGER astering_live_grants ON ai_connection_shares;
DROP TRIGGER astering_live_notifications ON notifications;
DROP FUNCTION astering_realtime_signal();
