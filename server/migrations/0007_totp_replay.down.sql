-- The .81 process does not consult the shared ledger. Wait until none
-- of the consumed or quarantined steps remains valid before dropping it.
LOCK TABLE aster_totp_replay IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE
    now_step bigint := floor(extract(epoch FROM clock_timestamp())/30)::bigint;
BEGIN
    IF EXISTS (
        SELECT FROM aster_totp_replay
        WHERE last_step>now_step OR (now_step-1)<=ANY(used_steps)
    ) THEN
        RAISE EXCEPTION 'Stop sign-ins and wait for all TOTP steps to expire before rollback';
    END IF;
END $$;
DROP TABLE aster_totp_replay;
