-- Fail closed on a stale closure, newly transferred project, or a task moved
-- from somebody else's project while a snapshot still protects its facts.
SELECT EXISTS(SELECT FROM projects WHERE owner_id=ANY($1) AND id<>ALL($2))
 OR EXISTS(SELECT FROM projects p WHERE p.id=ANY($2) AND
      (p.id<=0 OR p.owner_id<>ALL($1) OR NOT EXISTS (
         SELECT FROM project_ancestors WHERE project_id=p.id AND ancestor_id=p.id AND depth=0)))
 OR EXISTS(SELECT FROM project_ancestors WHERE ancestor_id=ANY($2) AND project_id<>ALL($2))
 OR EXISTS(SELECT FROM project_ancestors WHERE project_id=ANY($2) AND ancestor_id<>ALL($2))
 OR EXISTS(SELECT FROM project_version_task_refs v JOIN tasks t ON t.id=v.task_id
     WHERE t.project_id=ANY($2) AND v.project_id<>ALL($2))
 OR EXISTS(SELECT FROM project_version_entities e JOIN project_versions v ON v.id=e.version_id
     JOIN tasks t ON t.id::text=e.entity_id AND t.project_id=ANY($2)
     WHERE e.kind='task' AND v.project_id<>ALL($2))
 OR EXISTS(SELECT FROM users WHERE default_project_id=ANY($2) AND id<>ALL($1))
