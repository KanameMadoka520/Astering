"""Private, synthetic-only link compatibility. No share URLs, keys or bodies in logs."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
import secrets
import time

drive = runpy.run_path(str(Path(__file__).resolve().parents[1] / "drive/interop.py"))
identity, sql, client = drive["identity"], drive["sql"], drive["client"]


def exchange(server, share, *, password=None, code=200):
    body = {"password": password} if password is not None else None
    r = client(server, None)("/shares/"+share["hash"]+"/auth", method="POST", body=body, code=None)
    assert r.status_code == code, (r.status_code, code)
    assert "Set-Cookie" not in r.headers
    if code == 404:
        return None
    data = r.json()
    if code != 200:
        assert not data.get("token")
        return data["code"]
    assert data["id"] == share["id"] and data["hash"] == share["hash"]
    assert not data.get("password")
    return data["token"]


def checks(go, base, root, accounts):
    (uid, _, token, _), (_, reader_login, reader_token, _) = accounts
    owner, reader, old = client(base, token), client(base, reader_token), client(go, token)
    assert owner("/info").json()["link_sharing_enabled"]
    pid = owner("/projects", body={"title": "工序"}, code=201).json()["id"]
    child = owner("/projects", body={"title": "私有", "parent_project_id": pid}, code=201).json()["id"]
    project = f"/projects/{pid}"
    path = project + "/shares"
    owner(project+"/users", body={"username": reader_login["username"], "permission": 1}, code=201)
    reader(path, code=403)
    reader(path, body={"permission": 0}, code=403)
    client(base, None)(path, code=401)
    for malformed in ({"permission": 3}, {"hash": 1}, {"password": "x"*73}):
        owner(path, body=malformed, code=422)
    for level in (-1, None):
        assert owner(path, body={"permission": level}, code=400).json()["code"] == 9001
    password = secrets.token_hex(2)
    first = owner(path, body={"name":"资料", "permission": 0, "hash":"supplied"}, code=201).json()
    assert first["hash"] and first["hash"] != "supplied"
    second = old(path, body={"name":"团队", "permission": 1, "password": password}, code=201).json()
    third = owner(path, body={"name":"经理", "permission": 2, "password": password}, code=201).json()
    assert first["sharing_type"] == 1 and third["sharing_type"] == 2
    assert len({link["hash"] for link in (first,second,third)}) == 3
    page = owner(path + "?page=2&per_page=2").json()
    assert page["total"] == 3 and [s["id"] for s in page["items"]] == [third["id"]]
    result = owner(path+"?q=团队").json()
    assert result["total"] == len(result["items"]) == 1
    assert result["items"][0]["id"] == second["id"]
    assert not result["items"][0]["password"] and not result["items"][0]["shared_by"].get("email")
    assert len(old(path).json()["items"]) == 3
    detail = path + "/" + str(third["id"])
    found = owner(detail)
    etag = {"If-None-Match": found.headers["ETag"]}
    owner(detail, code=304, **etag)
    reader(detail, code=403, **etag)
    reader(detail, method="DELETE", code=403)
    for method in ["GET","DELETE"]:
        owner(f"/projects/{child}/shares/{third['id']}", method=method, code=404)
    assert not old(detail).json().get("password")
    print("ok • human-only administration, ownership, strict input, scoped read/delete, ETag and pagination")

    assert exchange(base, second, code=412) == 13001
    assert exchange(base, second, password="incorrect", code=403) == 13002
    exchange(base, {"hash":secrets.token_hex(20)}, code=404)
    reader_jwt = exchange(base, first)
    guest_jwt = exchange(base, second, password=password)
    admin_jwt = exchange(go, third, password=password)
    readonly = client(base, reader_jwt)
    guest = client(base, guest_jwt)
    admin = client(base, admin_jwt)
    for server, link, jwt in ((go, second, guest_jwt),(base, first, reader_jwt),
                              (go, first, reader_jwt),(base, third, admin_jwt)):
        get = client(server, jwt)
        profile = get("/user").json()
        assert profile["id"] == -link["id"] and not profile.get("email") and not profile.get("is_admin")
        assert profile["username"] == "link-share-"+str(link["id"])
        assert get(project).json()["max_permission"] == link["permission"]
    for visitor in [readonly, guest, admin]:
        visitor("/token/test")
        for restricted in (path, "/user/settings/general", "/user/sessions", "/drive/files", "/notes",
                           "/teams", project+"/users", "/user/storage"):
            visitor(restricted, code=401)
        visitor(path, body={"name":"x"}, code=401)
        visitor(detail, method="DELETE", code=401)
        visitor("/projects",body={"title":"guest"},code=401)
    print("ok • .81 ↔ Rust plain/password links, no refresh credentials, virtual guest and human isolation")

    with drive["local_server"](uid, links=False) as (disabled, _):
        assert not client(disabled,token)("/info").json()["link_sharing_enabled"]
        client(disabled,token)(path,code=404)
        exchange(disabled,first,code=404)
        client(disabled,guest_jwt)(project,code=401)
        client(disabled,guest_jwt)("/user",code=401)
    print("ok • disabled feature removes management and exchange and refuses previously issued guests")

    tid = owner(project+"/tasks",body={"title":"公开"},code=201).json()["id"]
    hidden = owner(f"/projects/{child}/tasks",body={"title":"隐私"},code=201).json()["id"]
    task = f"/tasks/{tid}"
    other = f"/tasks/{hidden}"
    patch = [{"op":"replace","path":"/title","value":"修订"}]
    readonly(project+"/tasks", body={"title":"无权"}, code=403)
    readonly(task, method="PATCH", body=patch, code=403)
    created = guest(project+"/tasks", body={"title":"链接工作"}, code=201).json()
    assert created["created_by"]["id"] == -second["id"]
    assert old("/tasks/"+str(created["id"])).json()["created_by"]["id"] == -second["id"]
    assert guest(task, method="PATCH", body=patch).json()["title"] == "修订"
    guest(task, method="PATCH", body=[{"op":"replace","path":"/is_favorite","value":True}], code=403)
    for visitor in [readonly, guest, admin]:
        assert [p["id"] for p in visitor("/projects").json()["items"]] == [pid]
        assert {t["id"] for t in visitor("/tasks").json()["items"]} == {tid, created["id"]}
        assert visitor(task).json()["title"] == "修订"
        visitor(f"/projects/{child}", code=403)
        visitor(f"/projects/{child}/tasks", code=403)
        visitor(other, code=403)
        visitor(other, method="PATCH", body=patch, code=403)
    assert owner(other).json()["title"] == "隐私"
    print("ok • single-project task ACL, no inheritance, no private favorites, negative attribution shared with .81")

    views = readonly(project+"/views").json()["items"]
    kanban = next(v for v in views if v["view_kind"]=="kanban")
    buckets = project+f"/views/{kanban['id']}/buckets"
    readonly(buckets, body={"title":"禁止"}, code=403)
    lane = guest(buckets, body={"title":"工位"}, code=201).json()
    assert lane["created_by"]["id"] == -second["id"]
    dest = buckets+f"/{lane['id']}/tasks"
    readonly(dest, method="PUT", body={"task_id":tid},code=403)
    guest(dest, method="PUT", body={"task_id":hidden},code=403)
    guest(dest, method="PUT", body={"task_id":tid})
    data = readonly(buckets+"/tasks").json()["items"]
    assert next(b for b in data if b["id"]==lane["id"])["tasks"][0]["id"] == tid
    print("ok • shared board listing, lane creation, task moves and denial of foreign cards")

    image = drive["png"]()
    attachments = task + "/attachments"
    readonly(attachments, files={"files": ("test.png",image)}, code=403)
    item = guest(attachments, files={"files": ("test.png",image)}, code=201).json()["success"][0]
    linked = attachments + f"/{item['id']}"
    original = int(item["file"]["id"])
    assert item["created_by"]["id"] == -second["id"]
    assert sql(f"SELECT created_by_id FROM files WHERE id={original}") == str(-second["id"])
    assert sql(f"SELECT count(*) FROM drive_files WHERE file_id={original}") == "0"
    cache = drive["assert_revalidate"](readonly,linked,"image/png",image)
    readonly(linked,method="DELETE",code=403)
    guest(other+"/attachments", code=403)
    print("ok • guest attachments are never personal Drive entries, read-only sharing and private revalidation")

    def hold():
        sql(f"BEGIN; SELECT id FROM projects WHERE id={pid} FOR UPDATE; SELECT pg_sleep(1.5); "
            f"UPDATE link_shares SET permission=0 WHERE id={int(second['id'])}; COMMIT;")
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(hold)
        for _ in range(10):
            if sql(f"SELECT count(*) FROM pg_stat_activity WHERE state='active' AND wait_event='PgSleep' "
                   f"AND query LIKE 'BEGIN; SELECT id FROM projects WHERE id={pid} %'") == "1":
                break
            time.sleep(.05)
        else:
            raise AssertionError("fixture did not acquire the project lock")
        guest(task, method="PATCH",body=[{"op":"replace","path":"/title","value":"不得保存"}],code=403)
        future.result()
    assert guest(task).json()["title"] == "修订" and guest(project).json()["max_permission"] == 0
    guest(linked, method="DELETE",code=403)
    owner(path+f"/{first['id']}", method="DELETE",code=204)
    exchange(base,first,code=404)
    for loc in ("/user","/token/test",task,linked):
        assert readonly(loc,code=400,**cache).json()["code"] == 13003
    admin(linked,method="DELETE",code=204)
    assert not (root/str(original)).exists()
    old(detail,method="DELETE",code=204)
    admin(project,code=400)
    owner(detail,method="DELETE",code=404)
    print("ok • downgrade while waiting for project lock, .81 and Rust revocations win over stale JWT and 304")


if __name__ == "__main__":
    with identity["servers"]() as (go, server):
        accounts = [drive["acl"]["register"](server) for _ in range(2)]
        with drive["local_server"](accounts[0][0]) as (rust, root):
            checks(go, rust, root, accounts)
