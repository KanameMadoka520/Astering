-- A normal downgrade may not erase or detach a user's published originals.
LOCK TABLE public.astering_wellness_photos, public.drive_files IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM public.astering_wellness_photos)
        OR EXISTS (SELECT FROM public.drive_files WHERE origin_kind='wellness')
    THEN
        RAISE EXCEPTION 'Preserve the journal and its originals' USING ERRCODE='AW019';
    END IF;
END $$;
DROP TRIGGER aster_meal_owner ON public.astering_wellness_photos;
DROP FUNCTION public.astering_check_wellness_file();
ALTER TABLE public.astering_wellness_photos
    DROP COLUMN file_id,
    DROP COLUMN content_sha256,
    ADD COLUMN content bytea NOT NULL
        CONSTRAINT astering_wellness_photos_content_check CHECK (octet_length(content) BETWEEN 1 AND 31457280);
ALTER TABLE public.drive_files
    DROP CONSTRAINT drive_files_origin_kind_check,
    ADD CONSTRAINT drive_files_origin_kind_check CHECK (origin_kind IN (
        'unknown','drive','temporary','task','project','avatar','chat','compass','import','copy'));
