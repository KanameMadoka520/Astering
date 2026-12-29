-- All watches must fire after row-level INSERT, DELETE and UPDATE.
SELECT count(*) = 4
FROM pg_catalog.pg_trigger
WHERE tgfoid = to_regprocedure('public.astering_project_access_signal()')
  AND tgenabled IN ('O','A') AND tgtype = 29
  AND (tgname,tgrelid) IN (
    ('astering_access_branch','public.projects'::regclass),
    ('astering_access_direct','public.users_projects'::regclass),
    ('astering_access_members','public.team_members'::regclass),
    ('astering_access_teams','public.team_projects'::regclass))
