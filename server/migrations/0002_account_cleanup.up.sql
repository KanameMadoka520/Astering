-- Additive to .81. A row is the post-commit recovery marker, never a request
-- to remove an existing account. Do not copy it separately from its database.
CREATE TABLE astering_account_cleanup (
    owner_id bigint PRIMARY KEY CHECK (owner_id>0),
    queued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    retry_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    attempts bigint NOT NULL DEFAULT 0 CHECK (attempts>=0),
    file_ids bigint[] NOT NULL DEFAULT '{}',
    CHECK (array_position(file_ids,NULL) IS NULL)
);
CREATE INDEX astering_account_cleanup_due ON astering_account_cleanup(retry_at,owner_id);
CREATE INDEX astering_user_expiry ON users(deletion_scheduled_at,id)
    WHERE deletion_scheduled_at IS NOT NULL AND deletion_scheduled_at>TIMESTAMP '0001-01-01';
