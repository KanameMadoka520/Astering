-- Personal metadata belongs to the original. Never copy a private label, pin
-- or staging flag onto a project attachment. An origin is historical context,
-- not a live reference and never a grant. Old rows have no reliable provenance.
ALTER TABLE public.drive_files
    ADD COLUMN origin_kind text NOT NULL DEFAULT 'unknown'
        CHECK (origin_kind IN ('unknown','drive','temporary','task','project','avatar',
                               'chat','compass','import','copy')),
    ADD COLUMN origin_target bigint,
    ADD COLUMN temporary boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT aster_drive_origin_target CHECK (
        (origin_kind IN ('task','project') AND origin_target IS NOT NULL AND origin_target > 0)
        OR (origin_kind NOT IN ('task','project') AND origin_target IS NULL));

-- The .81 schema has no index in either direction on the attachment relation.
CREATE INDEX aster_drive_attachment_files ON public.task_attachments(file_id,task_id);
CREATE INDEX aster_drive_task_files ON public.task_attachments(task_id,file_id);
CREATE INDEX aster_drive_project_covers ON public.projects(background_file_id) WHERE background_file_id > 0;
CREATE INDEX aster_drive_avatars ON public.users(avatar_file_id) WHERE avatar_file_id > 0;
CREATE INDEX aster_drive_exports ON public.users(export_file_id) WHERE export_file_id > 0;
CREATE INDEX aster_drive_space_covers ON public.compass_spaces(background_file_id) WHERE background_file_id > 0;
CREATE INDEX aster_drive_imports ON public.migration_status(upload_file_id) WHERE upload_file_id > 0;

-- A display taxonomy, never an allow-list for previewing or parsing bytes.
-- Office/OpenDocument containers commonly arrive as ZIP, and Markdown, HEIC
-- or a binary archive may arrive as generic text or octet-stream.
CREATE FUNCTION public.astering_drive_kind(mime text, filename text) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
    m text := lower(split_part(coalesce(mime,''), ';', 1));
    ext text := CASE WHEN strpos(filename,'.')>0 THEN lower(reverse(split_part(reverse(filename),'.',1))) END;
BEGIN
    RETURN CASE
        WHEN m LIKE 'image/%' THEN 'image'
        WHEN m LIKE 'video/%' THEN 'video'
        WHEN m LIKE 'audio/%' THEN 'audio'
        WHEN m IN ('application/pdf','application/rtf','application/msword')
            OR m LIKE 'application/vnd.openxmlformats-officedocument.%'
            OR m LIKE 'application/vnd.oasis.opendocument.%'
            OR m LIKE 'application/vnd.ms-%'
            OR ext IN ('doc','docx','xls','xlsx','ppt','pptx','odt','odp','ods','epub','pages','numbers','key')
            THEN 'document'
        WHEN m IN ('application/zip','application/gzip','application/x-zip-compressed',
                   'application/x-rar-compressed','application/vnd.rar','application/x-7z-compressed',
                   'application/x-tar','application/x-bzip2','application/x-xz','application/zstd')
            OR ext IN ('zip','7z','rar','gz','bz','bz2','xz','zst','tar','tgz','tbz','tbz2','txz','lz4','cab')
            THEN 'archive'
        WHEN ext IN ('jpg','jpeg','jfif','png','gif','bmp','webp','avif','heic','heif','tif','tiff','svg','ico','dng')
            THEN 'image'
        WHEN ext IN ('mp4','m4v','mov','webm','mkv','avi','flv','wmv','mpeg','mpg','3gp') THEN 'video'
        WHEN ext IN ('mp3','m4a','aac','wav','ogg','flac','opus','wma','amr','aiff') THEN 'audio'
        WHEN m LIKE 'text/%' OR m IN ('application/json','application/xml')
            OR ext IN ('pdf','txt','md','rtf','csv','tsv','log','json','xml','yaml','yml','html','htm')
            THEN 'document'
        ELSE 'other'
    END;
END;
$$;
