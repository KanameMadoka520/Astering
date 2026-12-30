-- The .81 article and segment identifiers stay stable. Before this revision
-- only the owner could write a note. No sharing is inferred from team roles.
ALTER TABLE public.aster_notes
    ADD COLUMN collab_version bigint NOT NULL DEFAULT 1 CHECK (collab_version > 0),
    ADD COLUMN last_editor_id bigint NOT NULL DEFAULT 0;
ALTER TABLE public.aster_note_segments ADD COLUMN author_id bigint NOT NULL DEFAULT 0;
UPDATE public.aster_note_segments s SET author_id = n.owner_id
FROM public.aster_notes n WHERE n.id = s.note_id;
CREATE INDEX astering_recording_author ON public.aster_note_segments(note_id, author_id, recording_id, id DESC);

CREATE TABLE public.astering_note_members (
    note_id bigint NOT NULL REFERENCES public.aster_notes(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('editor','viewer')),
    joined_at timestamp NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC'),
    joined_revision bigint NOT NULL CHECK (joined_revision > 0),
    joined_activity_id bigint NOT NULL CHECK (joined_activity_id > 0),
    PRIMARY KEY (note_id,user_id)
);
CREATE INDEX astering_incoming_notes ON public.astering_note_members(user_id,note_id);

-- Keep a compact attribution log. Patch bodies are a short, bounded replay
-- window. Actor numbers survive account removal, never copied credentials.
CREATE TABLE public.astering_note_activity (
    id bigserial PRIMARY KEY,
    note_id bigint NOT NULL REFERENCES public.aster_notes(id) ON DELETE CASCADE,
    author_id bigint NOT NULL,
    revision bigint NOT NULL,
    created timestamp NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC'),
    kind text NOT NULL CHECK (kind IN ('created','edit','voice','import','assistant','grant','revoke','leave')),
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    patch jsonb,
    patch_bytes integer NOT NULL DEFAULT 0 CHECK (patch_bytes >= 0),
    client_id uuid,
    request_hash bytea
);
CREATE INDEX astering_note_history ON public.astering_note_activity(note_id,id DESC);
CREATE UNIQUE INDEX astering_note_request ON public.astering_note_activity(note_id,author_id,client_id) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX astering_note_deltas ON public.astering_note_activity(note_id,revision) WHERE patch IS NOT NULL;
INSERT INTO public.astering_note_activity(note_id,author_id,revision,created,kind)
    SELECT id,owner_id,1,created,'created' FROM public.aster_notes;

-- A suspended or retired owner's shared documents stop being discoverable.
CREATE FUNCTION public.astering_note_role(document bigint, owner_account bigint, reader bigint)
RETURNS text LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
    SELECT CASE WHEN reader=owner_account THEN 'owner' ELSE (
        SELECT m.role FROM public.astering_note_members m
        JOIN public.users u ON u.id=owner_account
        WHERE m.note_id=document AND m.user_id=reader AND u.status=0
        AND coalesce(u.bot_owner_id,0)=0
        AND nullif(u.deletion_scheduled_at, TIMESTAMP '0001-01-01') IS NULL
    ) END
$$;

-- Older Compass records already have actor IDs. Leave unknown actions and
-- sources unknown, including records that did not retain a previous revision.
ALTER TABLE public.compass_revisions
    ADD COLUMN actions text[],
    ADD COLUMN source text,
    ADD COLUMN restored_from_revision bigint,
    ADD CONSTRAINT compass_revision_attribution_valid CHECK (
        (actions IS NULL AND source IS NULL AND restored_from_revision IS NULL)
        OR (actions IS NOT NULL AND source IS NOT NULL AND cardinality(actions)>0
            AND array_position(actions,NULL::text) IS NULL
            AND actions <@ ARRAY['created','edited','archived','trashed','restored_to_library',
                'pinned','unpinned','audience_changed','restored_revision']::text[]
            AND source IN ('account','api_token','arona')
            AND ((restored_from_revision IS NOT NULL) = ('restored_revision'=ANY(actions)))
            AND (restored_from_revision IS NULL OR (restored_from_revision>0
                AND restored_from_revision<revision AND actions=ARRAY['restored_revision']::text[])))
    );
