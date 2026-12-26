FROM projects p LEFT JOIN users u ON u.id=p.owner_id
WHERE ($1=0 OR p.owner_id=$1)
  AND (NOT $2 OR p.id IS DISTINCT FROM u.default_project_id)
  AND CASE WHEN cardinality($3::bigint[])>0 THEN p.id=ANY($3)
           ELSE ($4='' OR p.title ILIKE '%'||$4||'%' OR p.description ILIKE '%'||$4||'%'
                    OR p.identifier ILIKE '%'||$4||'%') END
