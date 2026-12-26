-- Stop all account workers first. Never discard an unfinished recovery marker.
LOCK astering_account_cleanup IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM astering_account_cleanup) THEN
        RAISE EXCEPTION 'Finish pending account cleanups before rollback';
    END IF;
END $$;
DROP INDEX astering_user_expiry;
DROP TABLE astering_account_cleanup;
