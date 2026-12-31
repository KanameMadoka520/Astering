-- Keep the original entry_id and bytea verbatim. Existing pictures are
-- always the first picture when an older client reads the meal.
ALTER TABLE public.astering_wellness_photos
    DROP CONSTRAINT astering_wellness_photos_pkey,
    ADD COLUMN photo_id uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
    ADD PRIMARY KEY (photo_id),
    ADD UNIQUE (entry_id, position) DEFERRABLE INITIALLY DEFERRED;

-- Staged data has no public read route and can only be consumed by its owner.
CREATE TABLE public.astering_wellness_uploads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 31457280),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX astering_wellness_uploads_owner ON public.astering_wellness_uploads(owner_id);
CREATE INDEX astering_wellness_uploads_age ON public.astering_wellness_uploads(created_at);
