-- Only a digest of a short-lived, authenticated cleanup confirmation.
-- No filenames, resource IDs, session IDs, message content or raw confirmations.
CREATE TABLE astering_cleanup_receipts (
    digest bytea PRIMARY KEY CHECK (octet_length(digest)=32),
    user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at bigint NOT NULL,
    completed boolean NOT NULL DEFAULT false
);
CREATE INDEX astering_cleanup_expiry ON astering_cleanup_receipts(expires_at);
CREATE INDEX astering_cleanup_owner ON astering_cleanup_receipts(user_id);
