"""Exercise each cooperation credential independently. Disposable identity lab only."""
from pathlib import Path
import runpy
import secrets

keys = runpy.run_path(str(Path(__file__).with_name("interop.py")))
identity, drive, client, issue, sql = (keys[k] for k in ("identity", "drive", "client", "issue", "sql"))

GRANTS = {
    "other": ["users"],
    "projects": ["users_search"],
    "projects_users": ["read_all", "create", "update", "delete"],
    "projects_teams": ["read_all", "create", "update", "delete"],
    "projects_shares": ["read_all", "create", "read_one", "delete"],
    "teams": ["read_all", "create", "read_one", "update", "delete", "members_admin"],
    "teams_members": ["create", "delete"],
}


def check(go, rust, accounts):
    (uid, _, first, _), (other, profile, second, _), (_, third, _, _) = accounts
    old, owner, reader = client(go, first), client(rust, first), client(rust, second)
    name = profile["username"]
    for service in (old, owner):
        supported = service("/routes").json()
        for group, actions in GRANTS.items():
            missing = set(actions) - set(supported.get(group, {}))
            assert not missing, (group, missing)
    # One real .81 token per operation catches operations authorized by a
    # broader sibling, and verifies the grant works on the new handler.
    issued = {
        (group, action): issue(old, {group: [action]})
        for group, actions in GRANTS.items() for action in actions
    }
    assert len(issued) == 22
    limited = client(rust, issue(owner, {"projects": ["read_one"]})["token"])
    account = client(rust, issue(reader, GRANTS)["token"])
    back = client(go, issue(owner, GRANTS)["token"])
    checked = set()

    def invoke(group, action, path, *, code=200, **args):
        actor = client(rust, issued[group, action]["token"])
        limited(path, code=401, **args)
        response = actor(path, code=code, **args)
        checked.add((group, action))
        return response

    for path in ["/tokens", "/user", "/user/sessions", "/system/accounts",
                 "/system/accounts/access", "/system/usage/users", "/user/bots", "/notes"]:
        account(path, code=401)
    for service in (back, owner):
        assert service("/users?q="+name).json()["items"][0]["id"] == other
    found = invoke("other", "users", "/users?q="+name).json()["items"]
    assert len(found) == 1 and found[0]["id"] == other and "email" not in found[0]
    assert not account("/users").json()["items"]
    print("ok • 22 independent .81 keys, reverse lookup, private profile and control-plane isolation")

    team = invoke("teams", "create", "/teams", body={"name": "Interop"}, code=201).json()
    tid = team["id"]
    link = f"/teams/{tid}"
    entry = link+"/members/"+name
    assert invoke("teams", "read_all", "/teams").json()["items"][0]["id"] == tid
    assert invoke("teams", "read_one", link).json()["max_permission"] == 2
    account(link, code=403)
    account(link, method="DELETE", code=403)
    invoke("teams", "update", link, method="PUT", body={"name": "Lab"})
    invoke("teams", "update", link, method="PATCH", body={"description": "update"})
    invoke("teams_members", "create", link+"/members", body={"username": name}, code=201)
    assert account(link).json()["max_permission"] == 0
    account(link, method="PATCH", body={"name": "No"}, code=403)
    account(entry+"/admin", body={}, code=403)
    assert invoke("teams", "members_admin", entry+"/admin", body={}).json()["admin"]
    assert account(link).json()["max_permission"] == 2
    assert not back(entry+"/admin", body={}).json()["admin"]
    account(link, method="DELETE", code=403)
    print("ok • team CRUD, PATCH alias, member addition, immediate two-way role transitions and no self escalation")

    pid = owner("/projects", body={"title": "Shared"}, code=201).json()["id"]
    project = f"/projects/{pid}"
    users = project+"/users"
    teams = project+"/teams"
    shares = project+"/shares"
    account(users+"/search", code=403)
    account(teams, code=403)
    invite = {"username": name, "permission": 0}
    assert invoke("projects_users", "create", users, body=invite, code=201).json()["permission"] == 0
    assert invoke("projects_users", "read_all", users).json()["items"][0]["id"] == other
    assert {u["id"] for u in invoke("projects", "users_search", users+"/search").json()["items"]} == {uid, other}
    account(users+"/"+name, method="PUT", body={"permission": 2}, code=403)
    invoke("projects_users", "update", users+"/"+name, method="PUT", body={"permission": 1})
    account(shares, code=403)
    account(shares, body={"name": "No"}, code=403)
    assert reader(project).json()["max_permission"] == 1
    print("ok • independent directory, search and member grants with live project-admin checks")

    invoke("projects_teams", "create", teams, body={"team_id": tid, "permission": 2}, code=201)
    assert invoke("projects_teams", "read_all", teams).json()["items"][0]["id"] == tid
    assert reader(project).json()["max_permission"] == 2
    assert account(shares).json()["items"] == []
    share = invoke("projects_shares", "create", shares, body={"name": "Lab", "permission": 0}, code=201).json()
    sid = share["id"]
    assert invoke("projects_shares", "read_all", shares).json()["items"][0]["id"] == sid
    assert invoke("projects_shares", "read_one", shares+f"/{sid}").json()["id"] == sid
    assert back(shares+f"/{sid}").json()["id"] == sid
    invoke("projects_teams", "update", teams+f"/{tid}", method="PUT", body={"permission": 0})
    account(shares+f"/{sid}", method="DELETE", code=403)
    invoke("projects_shares", "delete", shares+f"/{sid}", method="DELETE", code=204)
    invoke("projects_users", "delete", users+"/"+name, method="DELETE", code=204)
    assert reader(project).json()["max_permission"] == 0
    invoke("projects_teams", "delete", teams+f"/{tid}", method="DELETE", code=204)
    reader(project, code=403)
    account(users, code=403)
    invoke("teams_members", "delete", entry, method="DELETE", code=204)
    account(link, code=403)
    invoke("teams", "delete", link, method="DELETE", code=204)
    assert checked == set(issued)
    print("ok • all 22 corresponding Rust handlers; inherited team and sharing ACL, revocation after loss of access")

    bot = old("/user/bots", body={
        "username": "bot-"+secrets.token_hex(7), "name": "Lab", "status": 0
    }, code=201).json()
    bot_key = issue(owner, GRANTS, owner_id=bot["id"])
    bot_actor = client(rust, bot_key["token"])
    bot_actor(users, code=403)
    owner(users, body={"username": bot["username"], "permission": 0}, code=201)
    bot_actor(users)
    bot_actor(users, body={"username": third["username"], "permission": 1}, code=403)
    bot_actor(shares, code=403)
    owner("/tokens/"+str(bot_key["id"]), method="DELETE", code=204)
    bot_actor(users, code=401)
    sql(f"UPDATE users SET status=2 WHERE id={other}")
    try:
        account("/teams", code=401)
    finally:
        sql(f"UPDATE users SET status=0 WHERE id={other}")
    print("ok • no inherited owner identity, bot requires its own grants, credential revoked or account suspended")


if __name__ == "__main__":
    with identity["servers"]() as (go, rust):
        check(go, rust, [drive["acl"]["register"](rust) for _ in range(3)])
