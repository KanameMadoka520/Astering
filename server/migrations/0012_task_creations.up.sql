-- actor_id follows the existing task attribution convention: positive
-- account, negative link. Deleting a task must not open its retry slot.
CREATE TABLE public.astering_task_creations (
    actor_id bigint NOT NULL CHECK (actor_id <> 0),
    request_id uuid NOT NULL,
    project_id bigint NOT NULL CHECK (project_id > 0),
    submission bytea NOT NULL CHECK (octet_length(submission) = 32),
    task_ids bigint[],
    snapshot bytea,
    expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '15 minutes'),
    PRIMARY KEY (actor_id, request_id),
    CHECK ((task_ids IS NULL AND snapshot IS NULL) OR
           (task_ids IS NOT NULL AND cardinality(task_ids) BETWEEN 1 AND 100
            AND snapshot IS NOT NULL AND octet_length(snapshot) = 32))
);
CREATE INDEX astering_task_creation_expiry ON public.astering_task_creations(expires_at);
