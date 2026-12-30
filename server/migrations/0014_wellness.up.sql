CREATE TABLE public.astering_wellness_entries (
    id bigserial PRIMARY KEY,
    owner_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    client_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('breakfast', 'lunch', 'dinner', 'snack', 'water')),
    description text NOT NULL DEFAULT '',
    water_ml integer NOT NULL DEFAULT 0,
    kcal integer,
    logged_at timestamptz NOT NULL,
    local_day date NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, client_id),
    CHECK (
        (kind = 'water' AND water_ml BETWEEN 1 AND 5000 AND kcal IS NULL)
        OR (kind <> 'water' AND water_ml = 0 AND (kcal IS NULL OR kcal BETWEEN 1 AND 99999))
    )
);

CREATE INDEX astering_wellness_entries_owner_day
    ON public.astering_wellness_entries (owner_id, local_day, logged_at DESC, id DESC);
CREATE INDEX astering_wellness_entries_owner_feed
    ON public.astering_wellness_entries (owner_id, logged_at DESC, id DESC);

CREATE TABLE public.astering_wellness_photos (
    entry_id bigint PRIMARY KEY REFERENCES public.astering_wellness_entries(id) ON DELETE CASCADE,
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 2097152)
);

CREATE TABLE public.astering_wellness_settings (
    user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    water_goal integer NOT NULL DEFAULT 0 CHECK (water_goal = 0 OR water_goal BETWEEN 100 AND 10000),
    preset text NOT NULL DEFAULT 'balanced' CHECK (preset IN ('balanced', 'energy', 'protein', 'variety', 'custom')),
    preference text NOT NULL DEFAULT '',
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0)
);

CREATE TABLE public.astering_wellness_shares (
    owner_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    viewer_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    allow_analysis boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, viewer_id),
    CHECK (owner_id <> viewer_id)
);

CREATE INDEX astering_wellness_shares_viewer
    ON public.astering_wellness_shares (viewer_id, owner_id);

CREATE TABLE public.astering_wellness_comments (
    id bigserial PRIMARY KEY,
    entry_id bigint NOT NULL REFERENCES public.astering_wellness_entries(id) ON DELETE CASCADE,
    initiator_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    client_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('arona', 'text')),
    body text NOT NULL,
    suggestion text NOT NULL DEFAULT '',
    model text NOT NULL DEFAULT '',
    used_image boolean NOT NULL DEFAULT false,
    kcal_low integer CHECK (kcal_low BETWEEN 0 AND 99999),
    kcal_high integer CHECK (kcal_high BETWEEN 0 AND 99999),
    entry_revision bigint NOT NULL CHECK (entry_revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (initiator_id, client_id),
    CHECK ((kcal_low IS NULL) = (kcal_high IS NULL) AND kcal_low <= kcal_high)
);

CREATE INDEX astering_wellness_comments_entry
    ON public.astering_wellness_comments (entry_id, id);
CREATE INDEX astering_wellness_comments_mine
    ON public.astering_wellness_comments (initiator_id, id DESC);
