DROP TRIGGER astering_access_branch ON public.projects;
DROP TRIGGER astering_access_teams ON public.team_projects;
DROP TRIGGER astering_access_members ON public.team_members;
DROP TRIGGER astering_access_direct ON public.users_projects;
DROP FUNCTION public.astering_project_access_signal();
