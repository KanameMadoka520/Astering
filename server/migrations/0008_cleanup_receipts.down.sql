-- A previous application cannot recognize confirmations consumed by a peer.
LOCK TABLE astering_cleanup_receipts IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (
        SELECT FROM astering_cleanup_receipts
        WHERE expires_at > floor(extract(epoch FROM clock_timestamp()))::bigint
    ) THEN
        RAISE EXCEPTION 'Stop cleanup workers and wait for outstanding cleanup confirmations to expire before rollback';
    END IF;
END $$;
DROP TABLE astering_cleanup_receipts;
