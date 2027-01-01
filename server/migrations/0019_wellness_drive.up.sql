-- A saved meal refers to an immutable personal original. The journal's UUID
-- and order are stable, and the staging area remains separate and private.
ALTER TABLE public.drive_files
    DROP CONSTRAINT drive_files_origin_kind_check,
    ADD CONSTRAINT drive_files_origin_kind_check CHECK (origin_kind IN (
        'unknown','drive','temporary','task','project','avatar','chat','compass',
        'import','copy','wellness'));
ALTER TABLE public.astering_wellness_photos
    ALTER COLUMN content DROP NOT NULL,
    ADD COLUMN file_id bigint,
    ADD COLUMN content_sha256 bytea;

-- ASTERING_MOVE_MEAL_ORIGINALS

-- The Rust migrator has published and verified each original under the same
-- transaction. Applying this script alone on a non-empty gallery fails here.
ALTER TABLE public.astering_wellness_photos
    ALTER COLUMN file_id SET NOT NULL,
    ALTER COLUMN content_sha256 SET NOT NULL,
    ADD CONSTRAINT aster_meal_file UNIQUE(file_id),
    ADD CONSTRAINT aster_meal_original FOREIGN KEY(file_id) REFERENCES public.drive_files(file_id),
    ADD CONSTRAINT aster_meal_digest CHECK (octet_length(content_sha256)=32),
    DROP COLUMN content;

-- This also checks ownership when replaying a native archive. Journal grants
-- must never turn a reference into access to another person's original.
CREATE FUNCTION public.astering_check_wellness_file() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM public.astering_wellness_entries e
        JOIN public.drive_files d ON d.owner_id=e.owner_id AND d.file_id=NEW.file_id
        JOIN public.files f ON f.id=d.file_id AND f.created_by_id=e.owner_id
        WHERE e.id=NEW.entry_id AND e.kind<>'water' AND d.origin_kind='wellness'
          AND NOT d.purging AND (d.trashed_at IS NULL OR d.trashed_at<TIMESTAMP '1971-01-01')
          AND f.size BETWEEN 1 AND 31457280
    ) THEN
        RAISE EXCEPTION 'Invalid meal photo owner or original' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER aster_meal_owner BEFORE INSERT OR UPDATE OF entry_id,file_id
    ON public.astering_wellness_photos
    FOR EACH ROW EXECUTE PROCEDURE public.astering_check_wellness_file();
