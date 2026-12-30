-- Limit binary animation originals by file size. Still photos are resized
-- before storage, independent of the model's smaller input budget.
ALTER TABLE public.astering_wellness_photos
    DROP CONSTRAINT astering_wellness_photos_content_check,
    ADD CONSTRAINT astering_wellness_photos_content_check CHECK (octet_length(content) BETWEEN 1 AND 31457280);

-- Sleep and retrospective journals are private even when the owner shares
-- meals. No grant links these records to wellness_shares.
CREATE TABLE public.astering_wellness_sleep (
    id bigserial PRIMARY KEY,
    owner_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    client_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('night', 'nap', 'other')),
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL,
    timezone text NOT NULL,
    local_day date NOT NULL,
    quality smallint CHECK (quality BETWEEN 1 AND 5),
    description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(owner_id, client_id),
    CHECK (end_at - start_at BETWEEN interval '1 minute' AND interval '48 hours')
);
CREATE INDEX astering_wellness_sleep_day ON public.astering_wellness_sleep(owner_id, local_day, end_at DESC, id DESC);
CREATE INDEX astering_wellness_sleep_start ON public.astering_wellness_sleep(owner_id, start_at);

CREATE TABLE public.astering_wellness_reviews (
    id bigserial PRIMARY KEY,
    owner_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    client_id uuid NOT NULL,
    period text NOT NULL CHECK (period IN ('day', 'week', 'month', 'quarter', 'year', 'custom')),
    date_from date NOT NULL,
    date_until date NOT NULL,
    model text NOT NULL,
    source_digest text NOT NULL,
    facts jsonb NOT NULL,
    report jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(owner_id, client_id),
    CHECK (date_until - date_from BETWEEN 0 AND 3659)
);
CREATE INDEX astering_wellness_reviews_owner ON public.astering_wellness_reviews(owner_id, id DESC);

-- Retain the operation identifier without a copy of the user's journal.
-- A lost response must never recreate a record the owner has since deleted.
CREATE TABLE public.astering_wellness_operations (
    owner_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    operation_id uuid NOT NULL,
    PRIMARY KEY(owner_id, operation_id)
);
