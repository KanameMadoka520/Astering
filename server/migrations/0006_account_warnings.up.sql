-- A cleared inbox must not cause another warning on the next hourly tick.
-- No title, digest of an access token, cleartext key or destination is kept.
CREATE TABLE astering_account_warnings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject_id bigint NOT NULL,
    kind text NOT NULL CHECK(kind IN ('api_token.expiring.week','api_token.expiring.day',
                                     'deletion.3','deletion.2','deletion.1')),
    deadline timestamp NOT NULL,
    recipient bytea NOT NULL,
    queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    attempts integer NOT NULL DEFAULT 0,
    sending_at timestamptz,
    finished_at timestamptz,
    UNIQUE (user_id,subject_id,kind,deadline),
    CHECK ((kind LIKE 'deletion.%')=(subject_id=0))
);
CREATE INDEX astering_warning_pending ON astering_account_warnings(available_at,id)
    WHERE sending_at IS NULL AND finished_at IS NULL;
CREATE INDEX astering_warning_deadline ON astering_account_warnings(deadline);
