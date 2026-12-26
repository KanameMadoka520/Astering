WITH task_totals AS (
  SELECT project_id,count(*) AS n,
         encode(sha256(convert_to(string_agg(id::text || '/' || coalesce(updated::text,''),',' ORDER BY id),'UTF8')),'hex') AS revision
  FROM tasks WHERE project_id=ANY($1) GROUP BY project_id
), version_totals AS (
  SELECT project_id,count(*) AS n,
         encode(sha256(convert_to(string_agg(id::text,',' ORDER BY id),'UTF8')),'hex') AS revision
  FROM project_versions WHERE project_id=ANY($1) GROUP BY project_id
)
SELECT jsonb_build_object('id',p.id,'title',p.title,
  'parent',coalesce(p.parent_project_id,0),'archived',p.is_archived,
  'tasks',coalesce(t.n,0),'versions',coalesce(v.n,0),
  'project_revision',p.updated,'task_revision',t.revision,'version_revision',v.revision)
FROM projects p LEFT JOIN task_totals t ON t.project_id=p.id
LEFT JOIN version_totals v ON v.project_id=p.id
WHERE p.id=ANY($1) ORDER BY p.id
