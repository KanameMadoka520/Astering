CREATE TABLE public.astering_compass_audiences (
    entry_id bigint PRIMARY KEY REFERENCES public.compass_entries(id) ON DELETE CASCADE,
    audience jsonb NOT NULL
);

CREATE FUNCTION public.astering_compass_entry_visible(entry bigint, author bigint, viewer bigint)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
    SELECT author=viewer OR NOT EXISTS (
        SELECT FROM public.astering_compass_audiences a
        WHERE a.entry_id=entry
            AND NOT COALESCE((a.audience->'member_ids') @> jsonb_build_array(viewer),false)
            AND NOT EXISTS (
                SELECT FROM public.team_members m JOIN public.teams t ON t.id=m.team_id
                WHERE m.user_id=viewer AND (a.audience->'team_ids') @> jsonb_build_array(t.id)
            )
    )
$$;
