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
    assert change(4, "trash", 409)["detail"] == "drive_in_use"
    assert change(4, "trash", 409, confirm=True)["detail"] == "drive_in_use"
    assert owner(link).content == image
    def purge(rev=5, code=409):
        return change(rev, "purge", code, confirm=True, confirm_name=title)

    assert change(4, "purge", 409, confirm=True, confirm_name=title)["detail"] == "drive_confirm"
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
    assert change(4, "trash")["revision"] == 5
    owner(path+"/attach", body={"revision": 5, "task_id": second}, code=409)
    assert change(5, "purge", 409, confirm=True, confirm_name="wrong")["detail"] == "drive_confirm"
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


def library(base, root, accounts):
    (_, _, owner_token, _), (member_uid, member_login, member_token, _), (_, _, op_token, _) = accounts
    owner, member, operator = (client(base, token) for token in (owner_token, member_token, op_token))
    marker = "library-" + uuid.uuid4().hex[:8]
    project_files = "/drive/project-files"
    member_name = member_login["username"]

    def upload(call, name, data=b"synthetic note", **headers):
        return call(DRIVE, files={"file": (marker + name, data)}, **headers).json()

    def personal(call, file_id, filters=""):
        page = call(f"{DRIVE}?file_id={file_id}{filters}").json()
        assert page["total"] == len(page["files"])
        return page["files"]

    staged = upload(member, ".txt", **{"X-Astering-Drive-Destination": "temporary"})
    staged_id = staged["file_id"]
    assert staged["origin_kind"] == "temporary" and staged["temporary"]
    assert not personal(owner, staged_id)
    row, = personal(member, staged_id, "&temporary=true&orphan=true&file_type=document")
    assert row["file_type"] == "document" and not row["in_use"]
    upload(member, ".bin", b"\0\x01")
    member(DRIVE, files={"file": ("unknown.txt", b"unknown")}, code=422,
           **{"X-Astering-Drive-Destination": "project"})
    kept = member(f"{DRIVE}/{staged_id}", method="PATCH", body={
        "action": "edit", "revision": staged["revision"], "name": marker + ".txt",
        "temporary": False,
    }).json()
    assert not kept["temporary"] and kept["origin_kind"] == "temporary"
    assert not personal(member, staged_id, "&temporary=true")
    assert personal(member, staged_id, "&orphan=true")

    classes = {
        "document": (".docx", b"PK\x03\x04"),
        "archive": (".zip", b"PK\x03\x04"),
        "audio": (".mp3", b"\0\x01"),
        "video": (".mp4", b"\0\x01"),
        "image": (".png", png()),
    }
    for kind, (suffix, contents) in classes.items():
        original = upload(member, suffix, contents)
        row, = personal(member, original["file_id"], f"&file_type={kind}")
        assert row["origin_kind"] == "drive" and row["file_type"] == kind
        assert not row["temporary"] and not row["in_use"]
    assert member(f"{DRIVE}?file_type=other&search={marker}").json()["total"] == 1
    member(f"{DRIVE}?file_type=invalid", code=422)
    member(f"{DRIVE}?temporary=invalid", code=422)
    member(f"{DRIVE}?orphan=invalid", code=422)

    staged_rows = []
    for index in range(61):
        row = upload(member, f"-page-{index:02}.txt",
                     **{"X-Astering-Drive-Destination": "temporary"})
        staged_rows.append(row["file_id"])
    filtered = f"{DRIVE}?temporary=true&orphan=true&file_type=document&search={marker}-page"
    first, second, third = (member(f"{filtered}&page={page}").json() for page in (1, 2, 3))
    assert [first["total"], second["total"], third["total"]] == [61, 61, 61]
    assert [row["file_id"] for row in first["files"]] == list(reversed(staged_rows[1:]))
    assert [row["file_id"] for row in second["files"]] == staged_rows[:1]
    assert third["files"] == []
    print("ok • provenance, temporary lifecycle, six file types, filtered pagination and account isolation")

    chat_id = member("/ai/conversations", body={"title": "Synthetic library draft"}, code=201).json()["id"]
    chat = f"/ai/conversations/{chat_id}"
    member(chat + "/attachments/from-drive", body={"file_id": staged_id}, code=201)
    sql(f"DELETE FROM drive_chat_refs WHERE owner_id={member_uid} AND file_id={staged_id}")
    assert not personal(member, staged_id, "&orphan=true")
    current, = personal(member, staged_id)
    blocked = member(f"{DRIVE}/{staged_id}", method="PATCH", code=409, body={
        "action": "trash", "revision": current["revision"], "confirm": True,
    }).json()
    assert blocked["detail"] == "drive_in_use"
    assert sql(f"SELECT count(*) FROM drive_chat_refs WHERE file_id={staged_id}") == "1"
    member(chat, method="DELETE", code=204)
    assert personal(member, staged_id, "&orphan=true")
    print("ok • encrypted conversation references protect files even when their SQL pin is missing")

    project_id, other_project_id = [
        owner("/projects", body={"title": marker + label}, code=201).json()["id"]
        for label in ("-primary", "-alternate")
    ]
    project = f"/projects/{project_id}"
    other_project = f"/projects/{other_project_id}"
    source, target, spare = [
        owner(project + "/tasks", body={"title": marker + label}, code=201).json()["id"]
        for label in ("-source", "-target", "-spare")
    ]
    foreign = owner(other_project + "/tasks", body={"title": marker + "-foreign"}, code=201).json()["id"]
    team_id = owner("/teams", body={"name": marker}, code=201).json()["id"]
    team = f"/teams/{team_id}"
    owner(team + "/members", body={"username": member_name}, code=201)
    for project_path in (project, other_project):
        owner(project_path + "/teams", body={"team_id": team_id, "permission": 1}, code=201)

    contents = b"synthetic project library document"
    uploaded = member(f"/tasks/{source}/attachments", code=201,
                      files={"files": (marker + "-shared.txt", contents)}).json()["success"][0]
    file_id, attachment = uploaded["file"]["id"], uploaded["id"]
    file_path = f"{DRIVE}/{file_id}"
    download = f"/tasks/{source}/attachments/{attachment}"
    original, = personal(member, file_id)
    assert original["origin_kind"] == "task" and original["origin_url"] == f"/tasks/{source}"
    assert original["origin_title"] == marker + "-source" and original["in_use"]
    # Model an earlier upload in this synthetic account. Live uses are
    # helpful context but must never become asserted upload provenance.
    sql(f"UPDATE drive_files SET origin_kind='unknown',origin_target=NULL WHERE file_id={file_id}")
    legacy, = personal(member, file_id)
    assert legacy["current_areas"] == ["task"] and legacy["origin_kind"] == "unknown"
    assert "origin_url" not in legacy and "origin_title" not in legacy
    sql(f"UPDATE drive_files SET origin_kind='task',origin_target={source} WHERE file_id={file_id}")
    assert not personal(member, file_id, "&orphan=true")
    assert not personal(owner, file_id)
    owner(file_path + "/download", code=404)
    operator(project_files + f"?project_id={project_id}", code=403)
    operator(download, code=403)
    member(project_files + f"?file_id={file_id}", code=422)
    member(project_files + "?file_type=invalid", code=422)
    listed = project_files + f"?project_id={project_id}&file_type=document&search={marker}"
    row, = member(listed).json()["files"]
    assert row["can_reuse"] and row["occurrences"] == 1 and row["file"]["id"] == file_id
    assert row["attachment_id"] == attachment and row["project_title"] == marker + "-primary"
    private_fields = {"category", "pinned", "temporary", "owner_id", "origin_url", "origin_title"}
    assert private_fields.isdisjoint(row) and private_fields.isdisjoint(row["file"])
    assert member(listed + "&page=2").json()["files"] == []
    sent = member(download)
    assert sent.content == contents and "no-store" in sent.headers["Cache-Control"]

    def reuse(code=200, call=member, **changes):
        request = {
            "project_id": project_id, "file_id": file_id, "attachment_id": attachment,
            "source_task_id": source, "task_id": target,
        }
        request.update(changes)
        return call(project_files + "/attach", body=request, code=code).json()

    reuse(403, task_id=foreign)
    reuse(404, project_id=other_project_id, task_id=foreign)
    reuse(404, attachment_id=attachment + 10_000_000)
    copies_before = sql(f"SELECT count(*) FROM files WHERE created_by_id={member_uid}")
    bytes_before = {path.name for path in root.iterdir() if path.name.isdecimal()}
    copied = reuse()
    assert copied["file"]["id"] == file_id and copied["task_id"] == target
    assert reuse()["id"] == copied["id"]
    assert copies_before == sql(f"SELECT count(*) FROM files WHERE created_by_id={member_uid}")
    assert bytes_before == {path.name for path in root.iterdir() if path.name.isdecimal()}
    page = member(listed).json()
    assert page["total"] == 1 and page["files"][0]["occurrences"] == 2
    locations = member(f"{project_files}?project_id={project_id}&file_id={file_id}").json()
    assert locations["total"] == 2
    assert {row["task_id"] for row in locations["files"]} == {source, target}

    owner(project + f"/teams/{team_id}", method="PUT", body={"permission": 0})
    assert not member(listed).json()["files"][0]["can_reuse"]
    assert member(download).content == contents
    reuse(403, task_id=spare)
    owner(project + f"/teams/{team_id}", method="PUT", body={"permission": 1})
    owner(project, method="PATCH", body={"is_archived": True})
    assert not member(listed).json()["files"][0]["can_reuse"]
    assert member(download).content == contents
    assert reuse(code=412, task_id=spare)
    owner(project, method="PATCH", body={"is_archived": False})

    owner(team + f"/members/{member_name}", method="DELETE", code=204)
    member(listed, code=403)
    assert member(project_files + f"?search={marker}").json()["total"] == 0
    member(download, code=403)
    reuse(403, task_id=spare)
    hidden, = personal(member, file_id)
    assert hidden["origin_kind"] == "task" and hidden["in_use"]
    assert "origin_url" not in hidden and "origin_title" not in hidden
    assert not personal(member, file_id, "&orphan=true")
    refs = member(file_path + "/usages").json()
    assert refs and all(row["restricted"] and not row["title"] and not row["url"] for row in refs)
    sql(f"UPDATE drive_files SET origin_kind='unknown',origin_target=NULL WHERE file_id={file_id}")
    assert "current_areas" not in personal(member, file_id)[0]
    sql(f"UPDATE drive_files SET origin_kind='task',origin_target={source} WHERE file_id={file_id}")
    trash = {"action": "trash", "revision": hidden["revision"], "confirm": True}
    assert member(file_path, method="PATCH", body=trash, code=409).json()["detail"] == "drive_in_use"
    owner(download, method="DELETE", code=204)
    owner(download, code=404)
    reuse(404, call=owner, task_id=spare)
    remaining = owner(listed).json()["files"]
    assert len(remaining) == 1 and remaining[0]["occurrences"] == 1
    assert member(file_path, method="PATCH", body=trash, code=409).json()["detail"] == "drive_in_use"
    owner(f"/tasks/{target}/attachments/{copied['id']}", method="DELETE", code=204)
    assert owner(listed).json()["total"] == 0
    assert personal(member, file_id, "&orphan=true")
    tomb = member(file_path, method="PATCH", body=trash).json()
    assert tomb["trashed_at"] and not personal(member, file_id)
    assert personal(member, file_id, "&trash=true&orphan=true")
    print("ok • team downloads, private origins, same-project reuse, archival, revocation and reference protection")


if __name__ == "__main__":
    with identity["servers"](compass_schema=True) as (go, server):
        accounts = [acl["register"](server) for _ in range(3)]
        with local_server(accounts[2][0]) as (rust, root):
            checks(go, rust, root, accounts)
            presentation(go, rust, root, accounts)
            library(rust, root, accounts)
