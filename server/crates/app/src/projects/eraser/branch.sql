WITH RECURSIVE descendants(id) AS (
    SELECT id FROM projects WHERE id=$1
    UNION
    SELECT p.id FROM projects p JOIN descendants d ON p.parent_project_id=d.id
), ancestors(id,parent) AS (
    SELECT id,parent_project_id FROM projects WHERE id=$1
    UNION
    SELECT p.id,p.parent_project_id FROM projects p JOIN ancestors a ON p.id=a.parent
), scope AS (
    SELECT id FROM descendants UNION SELECT id FROM ancestors
)
SELECT ARRAY(SELECT id FROM descendants ORDER BY id) AS descendants,
    ARRAY(SELECT id FROM scope ORDER BY id) AS scope,
    ARRAY(SELECT id FROM descendants ORDER BY id)=
        ARRAY(SELECT project_id FROM project_ancestors WHERE ancestor_id=$1 ORDER BY 1)
    AND ARRAY(SELECT id FROM ancestors ORDER BY id)=
        ARRAY(SELECT ancestor_id FROM project_ancestors WHERE project_id=$1 ORDER BY 1)
    AND NOT EXISTS(SELECT FROM scope WHERE id<=0)
    AND EXISTS(SELECT FROM ancestors WHERE coalesce(parent,0)=0)
    AS valid
