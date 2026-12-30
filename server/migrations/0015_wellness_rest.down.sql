LOCK TABLE public.astering_wellness_sleep, public.astering_wellness_reviews,
    public.astering_wellness_operations, public.astering_wellness_photos IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM public.astering_wellness_sleep)
        OR EXISTS (SELECT FROM public.astering_wellness_reviews)
        OR EXISTS (SELECT FROM public.astering_wellness_operations)
        OR EXISTS (SELECT FROM public.astering_wellness_photos WHERE octet_length(content)>2097152)
    THEN
        RAISE EXCEPTION 'Cannot downgrade with sleep journals, reviews, tool receipts or large photos present' USING ERRCODE = 'AW015';
    END IF;
END
$$;
ALTER TABLE public.astering_wellness_photos
    DROP CONSTRAINT astering_wellness_photos_content_check,
    ADD CONSTRAINT astering_wellness_photos_content_check CHECK (octet_length(content) BETWEEN 1 AND 2097152);
DROP TABLE public.astering_wellness_reviews, public.astering_wellness_sleep,
    public.astering_wellness_operations;
