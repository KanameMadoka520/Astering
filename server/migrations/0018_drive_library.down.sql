LOCK TABLE public.drive_files IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM public.drive_files WHERE origin_kind <> 'unknown' OR temporary) THEN
        RAISE EXCEPTION 'Drive provenance or temporary files must be retained';
    END IF;
END $$;
DROP FUNCTION public.astering_drive_kind(text,text);
DROP INDEX public.aster_drive_attachment_files, public.aster_drive_task_files,
           public.aster_drive_project_covers, public.aster_drive_avatars,
           public.aster_drive_exports, public.aster_drive_space_covers,
           public.aster_drive_imports;
ALTER TABLE public.drive_files DROP CONSTRAINT aster_drive_origin_target,
    DROP COLUMN origin_kind, DROP COLUMN origin_target, DROP COLUMN temporary;
