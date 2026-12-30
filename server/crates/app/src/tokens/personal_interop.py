"""Verify old Compass, Drive, background and SID-only behavior using synthetic users."""
from pathlib import Path
import runpy
import secrets
import uuid

keys = runpy.run_path(str(Path(__file__).with_name("interop.py")))
identity, drive, client, issue, sql = (keys[k] for k in ("identity", "drive", "client", "issue", "sql"))
entry = runpy.run_path(str(Path(__file__).resolve().parents[1] / "compass/interop.py"))["entry"]
GRANTS = {
    "compass": ["entries_revisions_restore", "spaces_topics"],
    "compass_entries": ["read_one", "update", "delete"],
    "compass_entries_revisions": ["read_all", "read_one"],
    "compass_spaces": ["read_all", "create", "read_one", "update"],
    "compass_spaces_entries": ["create", "read_all"],
    "drive": ["files", "files_download", "files_attach", "files_cover",
              "files_create", "files_preview", "files_usages"],
    "projects": ["background_delete", "backgrounds_upload"],
}
SPACES = "/compass/spaces"
FILES = "/drive/files"


def check(go, rust, accounts):
    (uid, _, first, _), (_, second, token, _) = accounts
    old, owner, reader = client(go, first), client(rust, first), client(rust, token)
    for service in (old, owner):
        supported = service("/routes").json()
        for group, actions in GRANTS.items():
            missing = set(actions) - set(supported.get(group, {}))
            assert not missing, (group, missing)
    issued = {
        (group, action): issue(old, {group: [action]})
        for group, actions in GRANTS.items() for action in actions
    }
    assert len(issued) == 22
    limited = client(rust, issue(owner, {"tasks": ["read_one"]})["token"])
    outsider = client(rust, issue(reader, GRANTS)["token"])
    complete = issue(owner, GRANTS)
    account, back = (client(s, complete["token"]) for s in (rust, go))
    checked = set()

    def invoke(group, action, path, *, code=200, **args):
        actor = client(rust, issued[group, action]["token"])
        limited(path, code=401, **args)
        response = actor(path, code=code, **args)
        checked.add((group, action))
        return response

    settings = "/showcase/settings"
    legacy = list(old("/routes").json()["showcase"])
    assert "showcase" not in owner("/routes").json() and len(legacy) == 5
    issue(owner, {"showcase": legacy}, code=400)
    scoped = issue(old, {"showcase": legacy})
    draft = {**old(settings).json()["draft"], "slug": "hold"}
    for server, status in ((go, 403), (rust, 401)):
        caller = client(server, scoped["token"])
        caller(settings, code=status)
        for endpoint in (settings, "/showcase/preview", "/showcase/publish", "/showcase/unpublish"):
            caller(endpoint, body=draft, code=status)
    for endpoint in ("/notes", "/user", "/tokens", "/system/accounts", "/user/settings/avatar/provider"):
        account(endpoint, code=401)
    print("ok • 22 independent .81 keys, 5 SID-only Showcase operations stay inaccessible on both engines")

    data = invoke("compass_spaces", "create", SPACES, body={"title": "Archive"}, code=201).json()
    sid = data["id"]
    path = f"{SPACES}/{sid}"
    library = path+"/entries"
    assert invoke("compass_spaces", "read_all", SPACES).json()["items"][0]["id"] == sid
    assert invoke("compass_spaces", "read_one", path).json()["owner_id"] == uid
    outsider(path, code=403)
    assert invoke("compass_spaces", "update", path, method="PATCH",
                  body={"revision": 1, "motto": "Start"}).json()["revision"] == 2
    data = back(path).json()
    assert data["motto"] == "Start"
    invoke("compass_spaces", "update", path, method="PUT", body={**data, "title": "Working"})
    e = entry("Essays", content="<p>Archive</p>", tags=["Book"])
    article = invoke("compass_spaces_entries", "create", library, body=e, code=201).json()
    item = "/compass/entries/"+str(article["id"])
    assert invoke("compass", "spaces_topics", path+"/topics").json()["tags"]
    assert invoke("compass_spaces_entries", "read_all", library).json()["total"] == 1
    assert invoke("compass_entries", "read_one", item).json()["title"] == "Essays"
    outsider(item, code=403)
    invoke("compass_entries", "update", item, method="PUT", body={**article, "title": "Other"})
    assert invoke("compass_entries_revisions", "read_all", item+"/revisions").json()["total"] == 2
    assert invoke("compass_entries_revisions", "read_one", item+"/revisions/2").json()["title"] == "Other"
    outsider(item+"/revisions/2", code=403)
    assert invoke("compass", "entries_revisions_restore", item+"/revisions/1/restore",
                  body={"expected_revision": 2}).json()["title"] == "Essays"
    invoke("compass_entries", "update", item, method="PATCH", body={"revision": 3, "state": "trashed"})
    invoke("compass_entries", "delete", item+"?revision=4", method="DELETE", code=204)
    back(item, code=404)
    print("ok • space and article rights, metadata, revisions, restore, soft-then-permanent delete and reverse reads")

    image = drive["png"]()
    card = invoke("drive", "files_create", FILES, files={"file": ("sample.png", image)}).json()
    fid = card["file_id"]
    f = f"{FILES}/{fid}"
    assert invoke("drive", "files", FILES).json()["files"][0]["file_id"] == fid
    assert invoke("drive", "files_download", f+"/download").content == image
    assert invoke("drive", "files_preview", f+"/preview").headers["Content-Type"] == "image/jpeg"
    account(f, method="PATCH", body={"action": "trash", "revision": 1}, code=401)
    assert not outsider(FILES).json()["files"]
    for url in ("/download", "/preview", "/usages"):
        outsider(f+url, code=404)
    pin = uuid.uuid4()
    sql(f"INSERT INTO drive_chat_refs(owner_id,conversation_id,file_id,created) VALUES({uid},'{pin}',{fid},NOW())")
    try:
        protected = [{"kind": "chat", "restricted": True, "title": "", "url": ""}]
        assert invoke("drive", "files_usages", f+"/usages").json() == protected
        assert back(f+"/usages").json() == protected
    finally:
        sql(f"DELETE FROM drive_chat_refs WHERE owner_id={uid} AND file_id={fid} AND conversation_id='{pin}'")
    print("ok • authenticated data and previews, hidden chat pin, metadata and unsupported Drive mutation denied")

    pid = owner("/projects", body={"title": "Album"}, code=201).json()["id"]
    project = f"/projects/{pid}"
    tid = owner(project+"/tasks", body={"title": "Portrait"}, code=201).json()["id"]
    owner(project+"/users", body={"username": second["username"], "permission": 0}, code=201)
    outsider(f+"/attach", body={"revision": 1, "task_id": tid}, code=403)
    invoke("drive", "files_attach", f+"/attach", body={"revision": 1, "task_id": tid})
    invoke("drive", "files_cover", f+"/cover", body={"revision": 2, "project_id": pid})
    assert {u["kind"] for u in account(f+"/usages").json()} == {"project_cover", "attachment"}
    upload = project+"/backgrounds/upload"
    outsider(upload, method="PUT", files={"background": ("test.png", image)}, code=403)
    invoke("projects", "backgrounds_upload", upload, method="PUT", files={"background": ("test.png", image)})
    invoke("projects", "background_delete", project+"/background", method="DELETE")
    assert set(issued) == checked
    print("ok • 22 operations reached, task and project ACL, background methods and file revision checks")

    team = owner("/teams", body={"name": "Writers"}, code=201).json()["id"]
    owner(f"/teams/{team}/members", body={"username": second["username"]}, code=201)
    shared = account(SPACES, body={"title": "Shared", "team_id": team}, code=201).json()["id"]
    space = f"{SPACES}/{shared}"
    paper = entry("Picture", content=f'<img data-compass-image="{fid}">')
    key = client(rust, issued["compass_spaces_entries", "create"]["token"])
    key(space+"/entries", body=paper, code=403)
    account(space+"/entries", body=paper, code=201)
    key(space+"/entries", body=paper, code=201)
    image_url = space+f"/images/{fid}"
    assert reader(image_url).content == image
    account(image_url, code=401)
    outsider(space+"/entries")
    owner(f"/teams/{team}/members/{second['username']}", method="DELETE", code=204)
    outsider(space+"/entries", code=403)
    outsider(image_url, code=401)
    owner(f"/tokens/{complete['id']}", method="DELETE", code=204)
    account(SPACES, code=401)
    print("ok • no implicit Drive publication or SID image access, reuse within a team, grant loss and key revocation")

    bot = old("/user/bots", body={
        "username": "bot-"+secrets.token_hex(7), "name": "Lab", "status": 0
    }, code=201).json()
    key = issue(owner, GRANTS, owner_id=bot["id"])
    bot_actor, legacy_bot = (client(s, key["token"]) for s in (rust, go))
    bot_actor(path, code=403)
    assert not bot_actor(FILES).json()["files"]
    bot_actor(SPACES, body={"title": "No new private spaces"}, code=403)
    old_space = legacy_bot(SPACES, body={"title": "Legacy"}, code=201).json()["id"]
    assert bot_actor(f"{SPACES}/{old_space}").json()["owner_id"] == bot["id"]
    account_path = "/user/bots/"+str(bot["id"])
    owner(account_path, method="DELETE", code=409)
    bot_actor(f"{SPACES}/{old_space}")
    print("ok • .81 bot private spaces survive guarded account deletion, no new private silo or inherited files")

    with drive["local_server"](0, links=False, backgrounds=False, attachments=False) as (service, _):
        off = client(service, first)
        catalog = off("/routes").json()
        assert "projects_shares" not in catalog
        for group, permission in [
            ("drive", "files_attach"), ("drive", "files_cover"),
            ("projects", "background_delete"), ("projects", "backgrounds_upload"),
        ]:
            assert permission not in catalog[group]
            issue(off, {group: [permission]}, code=400)
    print("ok • deployment switches hide and deny disabled operations")


if __name__ == "__main__":
    with identity["servers"](compass_schema=True) as (go, rust):
        check(go, rust, [drive["acl"]["register"](rust) for _ in range(2)])
