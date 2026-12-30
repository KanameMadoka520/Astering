-- Only a newly upgraded, still quiesced instance can be rolled back.
DO $$ BEGIN
    IF EXISTS (SELECT FROM public.astering_note_members)
        OR EXISTS (SELECT FROM public.astering_note_activity WHERE kind <> 'created')
        OR EXISTS (SELECT FROM public.aster_note_segments s JOIN public.aster_notes n ON n.id=s.note_id WHERE s.author_id<>n.owner_id)
        OR EXISTS (SELECT FROM public.compass_revisions WHERE actions IS NOT NULL)
    THEN RAISE EXCEPTION 'Keep collaboration data and attribution' USING ERRCODE = 'AW016';
    END IF;
END $$;
ALTER TABLE public.compass_revisions DROP CONSTRAINT compass_revision_attribution_valid,
    DROP COLUMN restored_from_revision, DROP COLUMN source, DROP COLUMN actions;
DROP FUNCTION public.astering_note_role(bigint,bigint,bigint);
DROP TABLE public.astering_note_activity;
DROP TABLE public.astering_note_members;
ALTER TABLE public.aster_note_segments DROP COLUMN author_id;
ALTER TABLE public.aster_notes DROP COLUMN last_editor_id, DROP COLUMN collab_version;
