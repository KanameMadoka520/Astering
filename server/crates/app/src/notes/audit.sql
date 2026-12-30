-- Aggregate-only comparison before/after an isolated .81 restore.
-- This query emits no user IDs, titles, article text, segments or session IDs.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT to_regclass('public.astering_note_members') IS NOT NULL AS has_collaboration \gset
WITH observed AS (
    SELECT note_id, count(*) AS amount, sum(octet_length(text)) AS bytes
    FROM aster_note_segments GROUP BY note_id
), nav AS (
    SELECT count(*) AS notes,
           count(*) FILTER (WHERE u.id IS NULL OR n.id < 1 OR n.revision < 1) AS broken_owner_or_id,
           count(*) FILTER (WHERE n.title_bytes <> octet_length(n.title)
               OR n.content_bytes <> octet_length(n.content)
               OR n.segment_count <> coalesce(o.amount, 0)
               OR n.transcript_bytes <> coalesce(o.bytes, 0)) AS broken_counters,
           coalesce(sum(n.title_bytes + n.content_bytes + n.transcript_bytes), 0) AS text_bytes
    FROM aster_notes n LEFT JOIN observed o ON o.note_id=n.id LEFT JOIN users u ON n.owner_id=u.id
), speech AS (
    SELECT count(*) AS segments,
           count(*) FILTER (WHERE n.id IS NULL OR s.start_ms < 0 OR s.end_ms < s.start_ms
              OR s.recording_offset_ms < 0 OR (s.article_appended AND NOT s.append_to_article)
              OR (s.recording_started_at IS NULL AND s.recording_offset_ms <> 0)
              OR (s.recording_started_at IS NOT NULL AND
                  (s.captured_at IS NULL OR
                      extract(epoch FROM (s.captured_at-s.recording_started_at))*1000 <> s.recording_offset_ms)))
              AS broken_captures
    FROM aster_note_segments s LEFT JOIN aster_notes n ON s.note_id=n.id
), jobs AS (
    SELECT count(*) AS jobs, count(*) FILTER (WHERE n.id IS NULL OR (n.owner_id<>j.owner_id
\if :has_collaboration
              AND NOT EXISTS (SELECT 1 FROM astering_note_members m
                              WHERE m.note_id=n.id AND m.user_id=j.owner_id AND m.role='editor')
\endif
           )) AS broken_jobs,
           coalesce(sum(j.storage_bytes), 0) AS job_bytes
    FROM aster_note_organizations j LEFT JOIN aster_notes n ON n.id=j.note_id
)
SELECT * FROM nav CROSS JOIN speech CROSS JOIN jobs;
COMMIT;
