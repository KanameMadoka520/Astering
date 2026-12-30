LOCK TABLE public.astering_wellness_entries,
    public.astering_wellness_photos,
    public.astering_wellness_settings,
    public.astering_wellness_shares,
    public.astering_wellness_comments IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT FROM public.astering_wellness_entries)
        OR EXISTS (SELECT FROM public.astering_wellness_photos)
        OR EXISTS (SELECT FROM public.astering_wellness_settings)
        OR EXISTS (SELECT FROM public.astering_wellness_shares)
        OR EXISTS (SELECT FROM public.astering_wellness_comments)
    THEN
        RAISE EXCEPTION 'Cannot remove Wellness tables while user data exists' USING ERRCODE = 'AW014';
    END IF;
END
$$;

DROP TABLE public.astering_wellness_comments, public.astering_wellness_photos,
    public.astering_wellness_shares, public.astering_wellness_settings, public.astering_wellness_entries;
