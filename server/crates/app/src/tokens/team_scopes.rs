//! .81 issued the original operation names against v1 paths. Only expose
//! the corresponding v2 operations here. Neither directory query confers an
//! account-management grant, and grants never substitute for resource ACLs.
pub(super) const ROUTES: &[(&str, &str, &str, &str)] = &[
    ("other", "users", "GET", "/users"),
    (
        "projects",
        "users_search",
        "GET",
        "/projects/{project}/users/search",
    ),
    (
        "projects_users",
        "read_all",
        "GET",
        "/projects/{project}/users",
    ),
    (
        "projects_users",
        "create",
        "POST",
        "/projects/{project}/users",
    ),
    (
        "projects_users",
        "update",
        "PUT",
        "/projects/{project}/users/{username}",
    ),
    (
        "projects_users",
        "delete",
        "DELETE",
        "/projects/{project}/users/{username}",
    ),
    (
        "projects_teams",
        "read_all",
        "GET",
        "/projects/{project}/teams",
    ),
    (
        "projects_teams",
        "create",
        "POST",
        "/projects/{project}/teams",
    ),
    (
        "projects_teams",
        "update",
        "PUT",
        "/projects/{project}/teams/{team}",
    ),
    (
        "projects_teams",
        "delete",
        "DELETE",
        "/projects/{project}/teams/{team}",
    ),
    (
        "projects_shares",
        "read_all",
        "GET",
        "/projects/{project}/shares",
    ),
    (
        "projects_shares",
        "create",
        "POST",
        "/projects/{project}/shares",
    ),
    (
        "projects_shares",
        "read_one",
        "GET",
        "/projects/{project}/shares/{share}",
    ),
    (
        "projects_shares",
        "delete",
        "DELETE",
        "/projects/{project}/shares/{share}",
    ),
    ("teams", "read_all", "GET", "/teams"),
    ("teams", "create", "POST", "/teams"),
    ("teams", "read_one", "GET", "/teams/{id}"),
    ("teams", "update", "PUT", "/teams/{id}"),
    ("teams", "delete", "DELETE", "/teams/{id}"),
    ("teams_members", "create", "POST", "/teams/{id}/members"),
    (
        "teams_members",
        "delete",
        "DELETE",
        "/teams/{id}/members/{username}",
    ),
    (
        "teams",
        "members_admin",
        "POST",
        "/teams/{id}/members/{username}/admin",
    ),
];
