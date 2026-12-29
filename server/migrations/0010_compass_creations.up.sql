-- Keep only an account-local request number and a live entry reference. If
-- the entry is deleted, the tombstone still blocks a delayed duplicate POST.
CREATE TABLE public.astering_compass_creations (
    owner_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    request_id uuid NOT NULL,
    entry_id bigint REFERENCES public.compass_entries(id) ON DELETE SET NULL,
    expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '15 minutes'),
    PRIMARY KEY (owner_id, request_id)
);
CREATE INDEX astering_compass_creation_expiry ON public.astering_compass_creations(expires_at);
CREATE INDEX astering_compass_creation_entry ON public.astering_compass_creations(entry_id);
