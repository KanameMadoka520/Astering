-- Run only against an isolated, restored copy. Counts and byte totals only.
-- Verifies canonical manifests and database reachability. Object decompression,
-- readable originals and permissions also require point reads / previews.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH item AS (
    SELECT e.version_id,count(*) AS entity_count,
        count(*) FILTER(WHERE e.kind='task') AS task_count,
        count(*) FILTER(WHERE e.kind='view') AS view_count,
        count(*) FILTER(WHERE e.kind='bucket') AS bucket_count,
        count(*) FILTER(WHERE e.kind='attachment') AS attachment_count,
        count(*) FILTER(WHERE o.id IS NULL OR e.hash<>o.hash OR o.encoding<>'gzip' OR
            o.content_bytes NOT BETWEEN 1 AND 268435456 OR octet_length(o.payload)=0) AS invalid,
        coalesce(sum(o.content_bytes),0) AS raw_size,
        encode(sha256(convert_to('astering-project-version:1'||chr(10),'UTF8') ||
            string_agg(convert_to(e.kind||'/'||e.entity_id,'UTF8') || decode('00','hex') ||
                convert_to(e.hash||chr(10),'UTF8'),''::bytea ORDER BY (e.kind||'/'||e.entity_id) COLLATE "C")),'hex') AS manifest
    FROM project_version_entities e
        LEFT JOIN project_versions v ON v.id=e.version_id
        LEFT JOIN project_version_objects o ON o.id=e.object_id AND o.project_id=v.project_id
    GROUP BY e.version_id
), refs AS (
    SELECT r.version_id,count(*) AS file_count,coalesce(sum(f.size),0) AS bytes,
        count(*) FILTER (WHERE f.id IS NULL OR d.purging OR v.id IS NULL) AS missing
    FROM project_version_file_refs r
        LEFT JOIN project_versions v ON v.id=r.version_id AND v.project_id=r.project_id
        LEFT JOIN files f ON f.id=r.file_id LEFT JOIN drive_files d ON d.file_id=r.file_id
    GROUP BY r.version_id
), task AS (
    SELECT r.version_id,count(*) AS task_count,
        count(*) FILTER(WHERE e.id IS NULL OR v.id IS NULL) AS invalid
    FROM project_version_task_refs r
        LEFT JOIN project_versions v ON v.id=r.version_id AND v.project_id=r.project_id
        LEFT JOIN project_version_entities e ON e.version_id=r.version_id AND e.kind='task' AND e.entity_id=r.task_id::text
    GROUP BY r.version_id
), inventory AS (
    SELECT count(v.id) AS checkpoints,
        count(*) FILTER (WHERE v.id IS NULL OR p.id IS NULL OR c.sequence IS NULL OR c.sequence<v.sequence) AS invalid_heads,
        count(*) FILTER (WHERE v.schema_version<>1 OR i.manifest IS DISTINCT FROM v.content_hash
            OR i.raw_size<>v.content_bytes OR v.task_count<>i.task_count OR v.view_count<>i.view_count OR
            v.bucket_count<>i.bucket_count OR v.attachment_count<>i.attachment_count) AS invalid_manifests,
        count(*) FILTER(WHERE v.file_count<>coalesce(r.file_count,0) OR v.referenced_file_bytes<>coalesce(r.bytes,0)
            OR v.task_count<>coalesce(t.task_count,0) OR t.invalid>0 OR r.missing>0) AS invalid_reference_sets,
        coalesce(sum(i.invalid),0) AS invalid_object_links,
        count(*) FILTER(WHERE i.raw_size>268435456 OR i.entity_count>500000) AS needs_larger_snapshot_limit,
        count(*) FILTER(WHERE v.kind='restored' AND coalesce(v.restore_receipt,'')='') AS missing_receipts
    FROM project_versions v
        FULL JOIN item i ON i.version_id=v.id
        FULL JOIN refs r ON r.version_id=v.id
        FULL JOIN task t ON t.version_id=v.id
        LEFT JOIN projects p ON p.id=v.project_id
        LEFT JOIN project_version_counters c ON c.project_id=v.project_id
), objects AS (
    SELECT count(*) AS stored_objects,coalesce(sum(octet_length(payload)),0) AS stored_bytes,
        count(*) FILTER(WHERE NOT EXISTS(SELECT FROM project_version_entities e WHERE e.object_id=o.id)) AS unlinked_objects
    FROM project_version_objects o
), schedules AS (
    SELECT count(*) AS schedules,count(*) FILTER(WHERE p.id IS NULL) AS orphan_schedules
    FROM project_version_schedules s LEFT JOIN projects p ON p.id=s.project_id
)
SELECT * FROM inventory CROSS JOIN objects CROSS JOIN schedules;
COMMIT;
