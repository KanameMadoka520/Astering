SELECT jsonb_build_object(
   'users',(SELECT count(*) FROM users),
   'projects',(SELECT count(*) FROM projects),
   'tasks',(SELECT count(*) FROM tasks WHERE deleted_at IS NULL),
   'teams',(SELECT count(*) FROM teams),
   'shares',jsonb_build_object(
       'link_shares',(SELECT count(*) FROM link_shares),
       'team_shares',(SELECT count(*) FROM team_projects),
       'user_shares',(SELECT count(*) FROM users_projects)))
