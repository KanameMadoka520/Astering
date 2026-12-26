-- Stop every authenticating process before changing this ledger. The old
-- process-local cache cannot be imported. Quarantine pre-existing factors
-- for the outstanding 30-second steps accepted with one step of clock skew.
CREATE TABLE aster_totp_replay (
    user_id bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_step bigint NOT NULL CHECK (last_step >= 0),
    used_steps bigint[] NOT NULL DEFAULT '{}' CHECK (cardinality(used_steps) <= 3),
    failures integer NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 10)
);
WITH epoch AS (
    SELECT floor(extract(epoch FROM clock_timestamp())/30)::bigint AS step
)
INSERT INTO aster_totp_replay(user_id,last_step,used_steps)
SELECT u.id,epoch.step,ARRAY[epoch.step-1,epoch.step,epoch.step+1]
FROM users u CROSS JOIN epoch
WHERE EXISTS (SELECT FROM totp t WHERE t.user_id=u.id AND t.enabled);
