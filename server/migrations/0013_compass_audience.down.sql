LOCK TABLE public.astering_compass_audiences IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM public.astering_compass_audiences) THEN
        RAISE EXCEPTION 'Cannot remove Compass audiences while restricted entries exist';
    END IF;
END
$$;
DROP FUNCTION public.astering_compass_entry_visible(bigint,bigint,bigint);
DROP TABLE public.astering_compass_audiences;
