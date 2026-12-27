-- These checks never dereference historical authors or archived task IDs.
-- A departed author or a deleted task may legitimately occur in a snapshot.
SELECT 'active_imports',count(*) FROM migration_status WHERE active_user_id IS NOT NULL AND active_user_id>0
UNION ALL SELECT 'pending_note_jobs',count(*) FROM aster_note_organizations WHERE status IN ('queued','running')
UNION ALL SELECT 'purges_in_progress',count(*) FROM drive_files WHERE purging
UNION ALL SELECT 'missing_attachment_tasks',count(*) FROM task_attachments a WHERE NOT EXISTS (SELECT FROM tasks t WHERE t.id=a.task_id)
UNION ALL SELECT 'invalid_task_covers',count(*) FROM tasks t WHERE t.cover_image_attachment_id>0
  AND NOT EXISTS (SELECT FROM task_attachments a WHERE a.id=t.cover_image_attachment_id AND a.task_id=t.id)
UNION ALL SELECT 'missing_task_projects',count(*) FROM tasks t WHERE NOT EXISTS (SELECT FROM projects p WHERE p.id=t.project_id)
UNION ALL SELECT 'missing_attachment_files',count(*) FROM task_attachments a WHERE NOT EXISTS (SELECT FROM files f WHERE f.id=a.file_id)
UNION ALL SELECT 'missing_drive_files',count(*) FROM drive_files d WHERE NOT EXISTS (SELECT FROM files f WHERE f.id=d.file_id)
UNION ALL SELECT 'missing_history_files',count(*) FROM project_version_file_refs r WHERE NOT EXISTS (SELECT FROM files f WHERE f.id=r.file_id)
UNION ALL SELECT 'missing_note_parents',count(*) FROM aster_note_segments s WHERE NOT EXISTS (SELECT FROM aster_notes n WHERE n.id=s.note_id)
UNION ALL SELECT 'invalid_note_job_owners',count(*) FROM aster_note_organizations o WHERE NOT EXISTS (SELECT FROM aster_notes n WHERE n.id=o.note_id AND n.owner_id=o.owner_id)
UNION ALL SELECT 'missing_space_files',count(*) FROM compass_media m WHERE NOT EXISTS (SELECT FROM files f WHERE f.id=m.file_id)
UNION ALL SELECT 'missing_entry_media',count(*) FROM compass_entry_media e WHERE NOT EXISTS (SELECT FROM compass_media m WHERE m.space_id=e.space_id AND m.file_id=e.file_id)
UNION ALL SELECT 'invalid_share_accounts',count(*) FROM ai_connection_shares s WHERE s.owner_id=s.recipient_id
  OR NOT EXISTS (SELECT FROM users u WHERE u.id=s.owner_id) OR NOT EXISTS (SELECT FROM users u WHERE u.id=s.recipient_id)
UNION ALL SELECT 'missing_project_backgrounds',count(*) FROM projects p WHERE p.background_file_id>0 AND NOT EXISTS (SELECT FROM files f WHERE f.id=p.background_file_id)
UNION ALL SELECT 'missing_avatars',count(*) FROM users u WHERE u.avatar_file_id>0 AND NOT EXISTS (SELECT FROM files f WHERE f.id=u.avatar_file_id)
