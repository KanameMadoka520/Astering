-- Keep only an account-local request number and a live note reference. If
-- the note is deleted, the tombstone still blocks a delayed duplicate POST.
CREATE TABLE public.astering_note_creations (
    owner_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    request_id uuid NOT NULL,
    note_id bigint REFERENCES public.aster_notes(id) ON DELETE SET NULL,
    expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '15 minutes'),
    PRIMARY KEY (owner_id, request_id)
);
CREATE INDEX astering_note_creation_expiry ON public.astering_note_creations(expires_at);
CREATE INDEX astering_note_creation_note ON public.astering_note_creations(note_id);
