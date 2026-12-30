"""Private, synthetic-only integration checks. Run with tools/rewrite/lab run."""
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import runpy
import socket
import struct
import subprocess
import tempfile
import uuid
import zlib

import requests

acl = runpy.run_path(str(Path(__file__).resolve().parents[1] / "collaboration/interop.py"))
identity = acl["identity"]
sql = acl["sql"]
DRIVE = "/drive/files"


@contextmanager
def local_server(operator, *, links=True, attachments=True, backgrounds=True, modules=None):
    # Caller enters identity.servers() to verify DB, internal network and app.
    assert sql("SELECT current_database()") == "identity"
    binary = identity["ROOT"] / "server/target" / os.environ.get(
        "ASTERING_TEST_PROFILE", "debug") / "astering"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        listen = f"127.0.0.1:{sock.getsockname()[1]}"
    with tempfile.TemporaryDirectory() as temp:
        env = {
            "DATABASE_URL": f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/identity",
            "ASTERING_SERVICE_SECRET": os.environ["LAB_SECRET"],
            "ASTERING_FILES_BASEPATH": temp,
            "ASTERING_FILES_MAXSIZE": "1MB",
            "ASTERING_SERVICE_INTERFACE": listen,
            "ASTERING_SERVICE_PUBLICURL": identity['ORIGIN'] + "/",
            "ASTERING_SUPERADMIN_IDS": str(operator),
            "ASTERING_SERVICE_ENABLELINKSHARING": str(links).lower(),
            "ASTERING_SERVICE_ENABLETASKATTACHMENTS": str(attachments).lower(),
            "ASTERING_BACKGROUNDS_ENABLED": str(backgrounds).lower(),
        }
        if modules is not None:
            env["ASTERING_MODULES"] = modules
        server = subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL)
        try:
            base = f"http://{listen}/api"
            identity["wait_for_service"](base)
            assert server.poll() is None
            yield base, Path(temp)
        finally:
            server.terminate()
            server.wait(timeout=15)


def png():
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag+data))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 200, 1, 8, 2, 0, 0, 0)) +
            chunk(b"IDAT", zlib.compress(b"\0" + b"\xff\xee\xdd" * 200)) + chunk(b"IEND", b""))


def client(base, token):
    def call(path, *, method=None, body=None, code=200, files=None, **headers):
        if not method:
            method = "POST" if body is not None or files else "GET"
        if token:
            headers["Authorization"] = "Bearer " + token
        headers["Origin"] = identity["ORIGIN"]
        with requests.Session() as session:
            session.trust_env = False
            reply = session.request(method, base + "/v2" + path, headers=headers,
                                    json=body, files=files, timeout=12, allow_redirects=False)
        if code and code != reply.status_code:
            reason = reply.json().get("detail") if 'json' in reply.headers.get("Content-Type","") else ""
            raise RuntimeError(f"{path} expected {code}, received {reply.status_code} {str(reason)[:130]}")
        return reply
    return call


def assert_revalidate(call, path, mime, content=None):
    response = call(path)
    assert response.headers["Content-Type"] == mime
    if content is not None:
        assert response.content == content
    headers = {"If-None-Match": response.headers["ETag"]}
    again = call(path, code=304, **headers)
    assert not again.content
    for result in (response, again):
        assert result.headers["Cache-Control"] == "private, no-cache"
        assert {"authorization", "cookie"} <= set(result.headers["Vary"].lower().replace(",", " ").split())
    return headers


def checks(go, base, root, accounts):
    (uid, _, token, _), (_, reader_login, reader_token, _), (_, _, op_token, _) = accounts
    owner, reader, operator, old = (client(base, token), client(base, reader_token),
                                    client(base, op_token), client(go, token))
    client(base, None)(DRIVE, code=401)
    pid = owner("/projects", body={"title": "工序"}, code=201).json()["id"]
    project = f"/projects/{pid}"
    tid, second = [owner(project+"/tasks", body={"title": f"私密工序{i}"}, code=201).json()["id"]
                   for i in [1, 2]]
    attachments = f"/tasks/{tid}/attachments"
    share = project + "/users/" + reader_login["username"]
    owner(project+"/users", body={"username": reader_login["username"], "permission": 0}, code=201)

    image = png()
    fake = owner(DRIVE, files={"file": ("sample.png", b"<html>not an image", "image/png")}).json()
    fake_path = DRIVE + "/" + str(fake["file_id"])
    not_image = owner(fake_path+"/download")
    assert not_image.headers["Content-Disposition"].startswith("attachment")
    assert "no-store" in not_image.headers["Cache-Control"]
    assert owner(fake_path+"/preview", code=422).json()["code"] == 4038
    owner(fake_path+"/cover", body={"revision": 1, "project_id": pid}, code=422)
    big = b"x" * (1024*1024+1)
    original_names = set(root.iterdir())
    owner(DRIVE, files={"file": ("oversize", big)}, code=413)
    assert set(root.iterdir()) == original_names
    original = owner(DRIVE, files={"file": ("test.png", image, "text/plain")}).json()
    file_id = original["file_id"]
    path = f"{DRIVE}/{file_id}"
    numeric = root / str(file_id)
    assert original["revision"] == 1 and original["file"]["mime"] == "image/png"
    assert numeric.read_bytes() == image and numeric.stat().st_mode & 0o777 == 0o600
    for get in (old, owner):
        data = get(DRIVE+"?images=true").json()
        assert len(data["files"]) == data["total"] == 1
        assert data["files"][0]["file_id"] == file_id
    for get in (operator, reader):
        for suffix in ["/usages", "/download", "/preview"]:
            get(path+suffix, code=404)
        assert not get(f"{DRIVE}?file_id={file_id}").json()["files"]
        get(path, method="PATCH", body={"action": "trash", "revision": 1}, code=404)
    print("ok • durable 0600 uploads, oversized cleanup, MIME sniffing, .81 list and owner isolation")

    def change(rev, action, code=200, **extra):
        return owner(path, method="PATCH", code=code, body={"action": action, "revision": rev, **extra}).json()

    title = "画面.png"
    assert change(1, "edit", name=title, category="目录", pinned=True)["revision"] == 2
    assert change(1, "trash", 409)["detail"] == "drive_changed"
    assert owner(DRIVE+"?pinned=true&category=目录&search=画面").json()["total"] == 1
    assert owner(DRIVE+"?page=2").json()["files"] == []
    original_headers = assert_revalidate(owner, path+"/download", "image/png", image)
    small = assert_revalidate(owner, path+"/preview", "image/jpeg")
    large = assert_revalidate(owner, path+"/preview?size=lg", "image/jpeg")
    assert small != large
    owner(path+"/preview?size=oversize", code=422)
    assert owner(path+"/download", Range="bytes=2-6", code=206).content == image[2:7]
    owner(path+"/download", Range="bytes=9999-", code=416)
    print("ok • revisions, pinning, categories, pagination, ranges and authenticated revalidation")

    reader(path+"/attach", body={"revision": 2, "task_id": tid}, code=403)
    def attach(_):
        return owner(path+"/attach", body={"revision": 2, "task_id": tid}, code=None)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(attach, range(2)))
    assert sorted(r.status_code for r in results) == [200, 409]
    aid = next(r.json()["id"] for r in results if r.status_code == 200)
    link = attachments + f"/{aid}"
    assert owner(path+"/attach", body={"revision": 3, "task_id": tid}).json()["id"] == aid
    for get in (old, owner):
        assert len(get(attachments).json()["items"]) == 1
    owner(f"/tasks/{second}/attachments/{aid}", code=404)
    reader(link, method="DELETE", code=403)
    reader(attachments, files={"files": ("test.png", image)}, code=403)
    etag = assert_revalidate(reader, link, "image/png", image)
    thumb = assert_revalidate(reader, link+"/preview?size=sm", "image/jpeg")
    owner(share, method="DELETE", code=204)
    reader(link, code=403, **etag)
    reader(link+"/preview?size=sm", code=403, **thumb)
    assert owner(path+"/usages").json()[0]["url"] == f"/tasks/{tid}"
    print("ok • idempotent and concurrent attachment, task binding, revoke beats 304, read-only sharing")

    batch = owner(attachments, files=[("files", ("ok.png", image)), ("files", ("large", big))], code=201).json()
    assert len(batch["success"]) == 1 and batch["errors"][0]["code"] == 4012
    other_id = batch["success"][0]["file"]["id"]
    assert owner(f"{DRIVE}/{other_id}/download").content == image
    owner(attachments+"/"+str(batch["success"][0]["id"]), method="DELETE", code=204)
    assert owner(f"{DRIVE}/{other_id}/download").content == image
    assert change(4, "trash", 409)["detail"] == "drive_confirm"
    assert change(4, "trash", confirm=True)["revision"] == 5
    assert owner(link).content == image
    owner(path+"/attach", body={"revision": 5, "task_id": second}, code=409)
    def purge(rev=5, code=409):
        return change(rev, "purge", code, confirm=True, confirm_name=title)

    assert purge()["detail"] == "drive_in_use"
    assert change(5, "purge", 409, confirm=True, confirm_name="wrong")["detail"] == "drive_confirm"
    clean = f'<p>保留</p><img src="https://else.example/api/v2{link}">'
    dirty = clean + f'<img src="/api/v1{link}"><img data-src="/api/v2{link}/preview?size=sm">'
    sql(f"""UPDATE tasks SET cover_image_attachment_id={aid}, description='{dirty}' WHERE id={tid};
        INSERT INTO task_comments(author_id,comment,task_id,created,updated)
        VALUES({uid},'{dirty}',{tid},NOW(),NOW())""")
    assert owner(path+"/usages").json()[0]["kind"] == "task_cover"
    owner(link, method="DELETE", code=204)
    assert sql(f"SELECT description FROM tasks WHERE id={tid} AND cover_image_attachment_id=0") == clean
    assert sql(f"SELECT comment FROM task_comments WHERE task_id={tid}") == clean
    owner(link, code=404, **etag)
    print("ok • batch partial success, trash protection, unlink repairs cover, body and comments")

    pin = str(uuid.uuid4())
    sql(f"INSERT INTO drive_chat_refs(owner_id,conversation_id,file_id,created) VALUES({uid},'{pin}',{file_id},NOW())")
    assert owner(path+"/usages").json() == [{"kind": "chat", "restricted": True, "title": "", "url": ""}]
    assert purge()["detail"] == "drive_in_use"
    sql(f"DELETE FROM drive_chat_refs WHERE file_id={file_id} AND conversation_id='{pin}'")
    sql(f"INSERT INTO project_version_file_refs(project_id,version_id,file_id) VALUES({pid},-1,{file_id})")
    assert purge()["detail"] == "drive_in_use"
    sql(f"DELETE FROM project_version_file_refs WHERE project_id={pid} AND file_id={file_id}")
    corrupt = root / ".tcymc-ai" / "conversations" / str(uid) / f"{pin}.enc"
    corrupt.parent.mkdir(parents=True, exist_ok=True)
    corrupt.write_bytes(b"synthetic unreadable data")
    assert purge()["detail"] == "drive_chat_unreadable"
    corrupt.unlink()
    print("ok • missing chat pin, corrupt encrypted data and historical references prevent purge")

    backup = root / "controlled-copy"
    numeric.rename(backup)
    numeric.symlink_to(backup)
    owner(path+"/download", code=404, **original_headers)
    assert purge(code=500)["detail"] == "drive_purge_retry"
    assert backup.read_bytes() == image
    tomb = owner(f"{DRIVE}?file_id={file_id}&trash=true").json()["files"][0]
    assert tomb["purging"] and tomb["revision"] == 6
    change(6, "restore", 409)
    numeric.unlink()
    backup.rename(numeric)
    (root/"previews").mkdir(exist_ok=True)
    stale = root / "previews" / f"{file_id}_sm"
    stale.write_bytes(image)
    purge(6, 200)
    assert not numeric.exists() and not stale.exists()
    assert not sql(f"SELECT id FROM files WHERE id={file_id}")
    assert not sql(f"SELECT file_id FROM drive_files WHERE file_id={file_id}")
    print("ok • symlink rejection, durable failed-purge marker, retry and legacy thumbnail removal")


def presentation(go, base, root, accounts):
    (uid, login, owner_token, _), (_, reader_login, reader_token, _), (_, _, op_token, _) = accounts
    owner, reader, operator, old = (client(base, owner_token), client(base, reader_token),
                                    client(base, op_token), client(go, owner_token))
    info = client(base, None)("/info").json()
    assert info["max_file_size"] == "1MB"
    assert info["task_attachments_enabled"] and info["enabled_background_providers"] == ["upload"]
    pid = owner("/projects", body={"title": "仅供合成测试"}, code=201).json()["id"]
    project = f"/projects/{pid}"
    bg, upload = project+"/background", project+"/backgrounds/upload"
    img, part = png(), "background"
    assert owner(bg, code=404).json()["code"] == 3015
    reader(bg, code=403)
    owner(project+"/users", body={"username": reader_login["username"], "permission": 0}, code=201)
    reader(upload, method="PUT", files={part:("test.png", img)}, code=403)
    owner(upload, method="PUT", files={part:("bad.png", b"<html>not an image", "image/png")}, code=400)
    owner(upload, method="PUT", files={part:("test.png", img)}, code=422, **{"X-Vikunja-Image-Mode":"bad"})
    header="X-Astering-Background-ETag"
    initial=owner(project)
    empty=initial.headers[header]
    assert initial.json()["$schema"].endswith("/ProjectReadBody.json")
    assert len(empty)==66 and empty[0]==empty[-1]=='"' and int(empty[1:-1],16)>=0
    assert header.lower() in initial.headers["Access-Control-Expose-Headers"].lower()
    assert "background_revision" not in initial.json()
    assert reader(project).headers[header]==empty
    attached=owner(upload,method="PUT",files={part:("test.png",img)},**{"If-Match":empty})
    data=attached.json()
    assert data["$schema"].endswith("/Project.json")
    changed=attached.headers[header]
    assert changed!=empty and changed==owner(project).headers[header]
    before=sql(f"SELECT count(*) FROM files WHERE created_by_id={uid}")
    owner(upload,method="PUT",files={part:("test.png",img)},code=412,**{"If-Match":empty})
    assert sql(f"SELECT count(*) FROM files WHERE created_by_id={uid}")==before
    for stale in (empty,"*","W/"+changed,changed+","+empty):
        owner(bg,method="DELETE",code=412,**{"If-Match":stale})
    assert owner(project).headers[header]==changed
    assert data["background_information"] == {"Type": "upload"} and len(data["background_blur_hash"]) == 28
    assert old(project).json()["background_information"] == data["background_information"]
    jpg = assert_revalidate(reader, bg, "image/jpeg")
    reader(bg, method="DELETE", code=403)
    erased=owner(bg,method="DELETE",**{"If-Match":changed})
    assert erased.json()["$schema"].endswith("/Project.json")
    assert erased.json()["background_information"] is None and erased.headers[header]==empty
    owner(bg, code=404, **jpg)
    owner(upload, method="PUT", files={part:("test.png", img)}, **{"X-Vikunja-Image-Mode":"original"})
    etag = assert_revalidate(reader, bg, "image/png", img)
    owner(project+"/users/"+reader_login["username"], method="DELETE", code=204)
    reader(bg, code=403, **etag)
    operator(bg, code=403)
    owner(bg, method="DELETE")
    print("ok • background types and metadata match .81, conversion vs preservation and revalidation after revoke")

    original = reader(DRIVE, files={"file":("poster.png", img)}).json()
    path = f"{DRIVE}/{original['file_id']}"
    data = {"project_id": pid, "revision": 1}
    reader(path+"/cover", body=data, code=403)
    owner(project+"/users", body={"username": reader_login["username"], "permission": 1}, code=201)
    reader(path+"/cover",body=data,code=412,**{"If-Match":changed})
    applied=reader(path+"/cover",body=data,**{"If-Match":empty})
    assert applied.json()["$schema"].endswith("/Project.json")
    assert applied.json()["background_information"]=={"Type":"upload"}
    assert applied.headers[header] not in (empty,changed)
    print("ok • private background revision protects PUT, DELETE and Drive cover writes and leaves .81 bodies unchanged")
    reader(path+"/cover", body=data, code=409)
    assert reader(path+"/usages").json()[0]["url"] == project
    owner(project+"/users/"+reader_login["username"], method="DELETE", code=204)
    assert reader(path+"/usages").json() == [
        {"kind":"project_cover", "restricted":True, "url":"", "title":""}]
    owner(path+"/download", code=404)
    assert owner(bg).content == img
    owner(bg, method="DELETE")
    assert reader(path+"/usages").json() == [] and reader(path+"/download").content == img
    print("ok • shared project can show a cover without Drive permissions, usage redaction after revoke")

    url = "/avatar/" + login["username"] + "?size=20"
    upload = "/user/settings/avatar"
    client(base, None)(url, code=401)
    initials = assert_revalidate(reader, url, "image/svg+xml")
    assert b'width="32"' in owner(url).content
    assert b"<svg" in owner("/avatar/unknown-username").content
    owner("/avatar/"+login["username"]+"?size=0", code=422)
    owner(upload, method="PUT", files={"avatar": ("invalid.svg", b"<svg/>")}, code=400)
    owner(upload, method="PUT", files={"avatar": ("avatar.png", img)})
    response = reader(url, **initials)
    assert response.headers["Content-Type"] == "image/png"
    assert struct.unpack(">II", response.content[16:24]) == (1,1)
    old_provider = old(upload+"/provider").json()
    assert old_provider["avatar_provider"] == "upload"
    owner(upload, method="PUT", files={"avatar": ("photo.png", img)}, **{"X-Vikunja-Image-Mode": "original"})
    file_id = int(sql(f"SELECT avatar_file_id FROM users WHERE id={uid}"))
    path = f"{DRIVE}/{file_id}"
    assert (root / str(file_id)).read_bytes() == img
    assert owner(path+"/usages").json()[0]["kind"] == "avatar"
    reader(path+"/download", code=404)
    avatar = assert_revalidate(reader, url, "image/png")
    assert struct.unpack(">II", reader(url).content[16:24]) == (32,1)
    owner(upload+"/provider", method="PUT", body={"avatar_provider":"marble"})
    assert reader(url, **avatar).headers["Content-Type"] == "image/svg+xml"
    assert owner(path+"/download").content == img
    print("ok • avatar auth, escaping, bounded sizes, source changes, private originals and .81 provider interop")


if __name__ == "__main__":
    with identity["servers"](compass_schema=True) as (go, server):
        accounts = [acl["register"](server) for _ in range(3)]
        with local_server(accounts[2][0]) as (rust, root):
            checks(go, rust, root, accounts)
            presentation(go, rust, root, accounts)
