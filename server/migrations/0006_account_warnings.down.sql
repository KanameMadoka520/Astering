LOCK TABLE astering_account_warnings IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS (SELECT FROM astering_account_warnings)
        THEN RAISE EXCEPTION 'Reconcile outstanding account warnings and deduplication receipts before rollback';
    END IF;
END $$;
DROP TABLE astering_account_warnings;
