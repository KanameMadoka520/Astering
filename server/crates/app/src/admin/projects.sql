-- Only project metadata and the restricted public owner shape belong in this
-- list. Archive state is explicit. No grant to tasks, files or comments.
SELECT jsonb_build_object(
   'id',p.id, 'title',p.title, 'description','',
   'identifier',COALESCE(p.identifier,''), 'hex_color',COALESCE(p.hex_color,''),
   'parent_project_id',COALESCE(p.parent_project_id,0),
   'owner',CASE WHEN u.id IS NOT NULL THEN jsonb_build_object(
     'id',u.id,'username',u.username,'name',COALESCE(u.name,''),
     'created',u.created AT TIME ZONE 'UTC','updated',u.updated AT TIME ZONE 'UTC') END,
   'is_archived',p.is_archived,'is_completed',p.is_completed,
   'completed_at',COALESCE(p.completed_at,TIMESTAMP '0001-01-01') AT TIME ZONE 'UTC',
   'background_information',NULL,'background_blur_hash','',
   'owner_default',COALESCE(u.default_project_id=p.id,false),'is_favorite',false,'position',COALESCE(p.position,0),'views',NULL,'max_permission',NULL,
   'created',p.created AT TIME ZONE 'UTC','updated',p.updated AT TIME ZONE 'UTC')
