LOCK TABLE public.astering_wellness_uploads, public.astering_wellness_photos IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM public.astering_wellness_uploads)
        OR EXISTS (SELECT FROM public.astering_wellness_photos WHERE position <> 0)
    THEN
        RAISE EXCEPTION 'Cannot downgrade with staged uploads or multi-photo meals' USING ERRCODE = 'AW017';
    END IF;
END
$$;
DROP TABLE public.astering_wellness_uploads;
ALTER TABLE public.astering_wellness_photos
    DROP COLUMN photo_id,
    DROP COLUMN position,
    ADD PRIMARY KEY (entry_id);
