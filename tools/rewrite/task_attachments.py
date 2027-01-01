"""SDK 252-256. One private synthetic .81 database and shared disposable originals."""
from datetime import datetime, timedelta, timezone
import io
import json
import os
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import time
import zipfile
import zlib

import requests

from attachment_references import SequentialOld
from avatar_contract import PRIVATE, png
from identity_contract import login, user
from archive_http import cli
from restore import ROOT, database, dump, lab, new, old, restore, verify_lab
from traffic_http import sql
from versions_contract import Account, Site, path_of, setup

SAMPLE = png(3)
PREVIEW = "/preview?size=sm"
CAMERA = ROOT / "server/crates/conversations/tests/fixtures/camera"


def account(first, second):
    uid, details = user(second)
    token, _ = login(first, details)
    return Account(uid, details["username"], token), {"password": details["password"]}


def original(files, fid, data):
    blob = files / str(int(fid))
    assert not blob.is_symlink() and blob.is_file() and blob.read_bytes() == data
    # Match the disposable .81 container UID on this verified lab file only.
    if blob.stat().st_uid != 1000:
        os.chown(blob, 1000, 1000)
    return blob


def created(files, site, url, data=SAMPLE, actor=None):
    row = site(url, code=201, actor=actor, files={"files": ("private.png", data)})["success"][0]
    fid = row["file"]["id"]
    blob = original(files, fid, data)
    assert row["created_by"]["id"] == (actor or site.owner).uid
    assert row["task_id"] == int(url.split("/")[2])
    return path_of(url, row), fid, blob


def v1(site, path, *, code=200, actor=None, files=None, method="GET", headers=None):
    fields = {"Authorization": "Bearer " + (actor or site.owner).token,
              "Origin": lab["ORIGIN"], **(headers or {})}
    with requests.Session() as session:
        session.trust_env = False

        def send():
            return session.request(method, site.host + "/v1" + path, headers=fields, files=files,
                                   timeout=15, allow_redirects=False)

        reply = site.observe(path, None, method, send) if isinstance(site, SequentialOld) else send()
    assert reply.status_code == code, (site.legacy, method, path, code, reply.status_code)
    return reply


def additional_images():
    # A two-frame opaque GIF alternates the global palette's red and blue pixels.
    gif = bytes.fromhex(
        "47494638396101000100800000ff00000000ff"
        "21f90404080000002c0000000001000100000202440100"
        "21f904040e0000002c00000000010001000002024c0100"
        "3b"
    )
    # The BMP and TIFF store one opaque pixel each.
    bmp = (struct.pack("<2sIII", b"BM", 58, 0, 54)
           + struct.pack("<IiiHHIIiiII", 40, 1, 1, 1, 24, 0, 4, 0, 0, 0, 0)
           + b"\x00\x00\xff\x00")
    fields = [(256, 1), (257, 1), (258, 8), (259, 1), (262, 1),
              (273, 122), (277, 1), (278, 1), (279, 1)]
    tiff = (struct.pack("<2sHIH", b"II", 42, 8, len(fields)) +
            b"".join(struct.pack("<HHII", k, 4 if k == 273 else 3, 1, n) for k, n in fields)
            + b"\x00\x00\x00\x00\x7f")
    webp = (ROOT / "compat/v81/pkg/webtests/testdata/tcymc-cover.webp").read_bytes()
    return {"tiny.gif": gif, "tiny.bmp": bmp, "tiny.tiff": tiff, "web.webp": webp}


def gif_delays(data):
    assert data[:6] in (b"GIF87a", b"GIF89a") and len(data) >= 14

    def palette_size(flags):
        return 3 * (2 << (flags & 7)) if flags & 0x80 else 0

    offset = 13 + palette_size(data[10])
    delays = []
    delay = None
    while data[offset] != 0x3B:
        label = data[offset]
        offset += 1
        if label == 0x21:
            if data[offset] == 0xF9:
                assert data[offset + 1] == 4
                delay = int.from_bytes(data[offset + 3:offset + 5], "little")
            offset += 1
        else:
            assert label == 0x2C
            delays.append(delay)
            delay = None
            offset += 10 + palette_size(data[offset + 8])
        while data[offset]:
            offset += 1 + data[offset]
        offset += 1
    assert offset == len(data) - 1
    return delays


def transparent(width, height):
    def chunk(name, body):
        return struct.pack(">I", len(body)) + name + body + struct.pack(">I", zlib.crc32(name + body))
    info = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    row = b"\x00" + bytes([20, 35, 40, 120]) * width
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", info)
            + chunk(b"IDAT", zlib.compress(row * height)) + chunk(b"IEND", b""))



def revalidate(site, path, actor=None):
    reply = site.send(path, actor=actor)
    tag = reply.headers["ETag"]
    conditional = {"If-None-Match": "W/" + tag}
    second = site.send(path, actor=actor, headers=conditional, code=304)
    assert tag == second.headers["ETag"] and not second.content
    for response in (reply, second):
        assert "private" in response.headers["Cache-Control"]
        assert "no-cache" in response.headers["Cache-Control"]
        vary = {k.strip().lower() for k in response.headers["Vary"].split(",")}
        assert {"authorization", "cookie"} <= vary
    assert reply.headers["X-Content-Type-Options"] == "nosniff"
    return reply, conditional


def inaccessible(site, path, code, actor, **kwargs):
    reply = site.send(path, code=code, actor=actor, **kwargs)
    assert not reply.headers.get("ETag") and not reply.headers.get("Content-Disposition")
    assert PRIVATE not in reply.content and b"private.png" not in reply.content
    assert not reply.headers.get("Content-Type", "").startswith("image/")
    return reply


def formats(files, writer, peer):
    _, task, _ = setup(writer)
    url = task + "/attachments"
    first, _, _ = created(files, writer, url)
    jpeg = peer.send(first + PREVIEW).content
    assert jpeg.startswith(b"\xff\xd8") and PRIVATE not in jpeg
    bad = {"text.png": b"private plain text", "empty.png": b"", "vector.svg": b"<svg/>",
           "web.png": b"<html>not an image", "bad.png": SAMPLE[:38]}
    samples = additional_images() | {"encoded.jpg": jpeg, "alpha.png": transparent(160, 80),
                                    "tall.png": transparent(8, 720)} | bad
    payload = [("files", (name, data, "image/jpeg")) for name, data in samples.items()]
    batch = writer(url, code=201, files=payload)
    assert not batch["errors"] and len(batch["success"]) == len(samples)
    ids = {int(first.rsplit("/", 1)[1])} | {r["id"] for r in batch["success"]}
    pages = [peer(url + f"?per_page=5&page={i}") for i in range(1, 5)]
    assert [len(p["items"]) for p in pages] == [5, 5, 3, 0]
    assert all(p["total"] == len(ids) and p["total_pages"] == 3 for p in pages[:3])
    assert (pages[3]["total"], pages[3]["total_pages"]) == ((0, 0) if peer.legacy else (13, 3))
    assert {row["id"] for page in pages for row in page["items"]} == ids
    for row in batch["success"]:
        meta = row["file"]
        name = meta["name"]
        data = samples[name]
        original(files, meta["id"], data)
        path = path_of(url, row)
        for site in (writer, peer):
            response = site.send(path)
            assert response.content == data and response.headers["Content-Disposition"].startswith("attachment")
            if name in bad:
                # A truncated PNG has a real signature but cannot be decoded.
                if name != "bad.png":
                    assert "no-store" in response.headers["Cache-Control"] and "ETag" not in response.headers
                assert site.send(path + PREVIEW, code=422).json()["code"] == 4038
                continue
            assert meta["mime"] == response.headers["Content-Type"]
            assert meta["mime"].startswith("image/")
            thumb, _ = revalidate(site, path + PREVIEW)
            assert PRIVATE not in thumb.content and not thumb.headers.get("Content-Disposition")
            if name in ("alpha.png", "tall.png"):
                assert thumb.headers["Content-Type"] == "image/png"
                expected = (100, 50) if name == "alpha.png" else (8, 720) if site.legacy else (4, 400)
                assert struct.unpack(">II", thumb.content[16:24]) == expected
                for size in ("md", "lg", "xl"):
                    full = site.send(path + "/preview?size=" + size)
                    dims = (160, 80) if name == "alpha.png" else (8, 720)
                    assert struct.unpack(">II", full.content[16:24]) == dims
            elif name == "tiny.gif" and not site.legacy:
                assert thumb.headers["Content-Type"] == "image/gif"
                assert struct.unpack_from("<HH", thumb.content, 6) == (1, 1)
                assert gif_delays(thumb.content) == [8, 14]
            else:
                assert thumb.headers["Content-Type"] == "image/jpeg", (name, site.legacy, thumb.headers["Content-Type"])
                assert thumb.content.startswith(b"\xff\xd8")
    return first


def shape(files, writer, peer):
    _, task, _ = setup(writer)
    url = task + "/attachments"
    path, _, _ = created(files, writer, url)
    assert writer(url + "?page=&per_page=")["total"] == 1
    for query in ("?page=0", "?per_page=-1", "?page=bad"):
        writer(url + query, code=422)
    for query in ("", "?size=", "?size=xx", "?size=bad&size=sm", "?preview_size=sm"):
        writer(path + "/preview" + query, code=422)
    for query in ("?size=sm&size=bad", "?page=bad&size=sm", "?per_page=0&size=sm"):
        assert writer.send(path + "/preview" + query).content.startswith(b"\xff\xd8")
    hints = {"X-Legacy": "1", "X-Task-Attachment": "v1"}
    assert writer.send(path + "?preview_size=sm", headers=hints).content == SAMPLE
    raw = Site(writer.host, writer.owner, writer.legacy)
    upload = ("files", ("ok.png", SAMPLE))
    for endpoint, action in (("/tasks/x/attachments", "GET"), ("/tasks/x/attachments", "POST"),
                             (url + "/bad", "GET"), (url + "/bad", "DELETE"),
                             (url + "/bad" + PREVIEW, "GET")):
        r = raw.send(endpoint, method=action, code=422, files=[upload] if action == "POST" else None)
        assert "json" in r.headers["Content-Type"]
    writer(url, {}, 422, headers=hints)
    wrong = ("unused", ("unused.png", SAMPLE))
    blank = ("files", (None, "plain"))
    for entry in (blank, wrong, ("files", ("", SAMPLE))):
        writer(url, files=[entry], code=422)
    assert peer(url)["total"] == 1
    none = v1(raw, url, method="PUT", files=[blank]).json()
    assert not none["success"] and not none["errors"]
    valid = writer(url, files=[blank, upload, wrong], headers=hints, code=201)
    assert len(valid["success"]) == 1 and not valid["errors"]
    original(files, valid["success"][0]["file"]["id"], SAMPLE)
    post = v1(writer, url, method="PUT", files=[upload]).json()
    assert len(post["success"]) == 1 and not post["errors"] and "$schema" not in post
    row = post["success"][0]
    original(files, row["file"]["id"], SAMPLE)
    target = path_of(url, row)
    assert len(v1(peer, url).json()) == 3 and peer.send(target).content == SAMPLE
    assert v1(peer, target + "?size=sm").content == SAMPLE
    small = v1(peer, target + "?preview_size=sm")
    assert small.content.startswith(b"\xff\xd8") and PRIVATE not in small.content
    assert not v1(peer, target + "?preview_size=sm", code=304,
                  headers={"If-None-Match": small.headers["ETag"]}).content
    for key in ("", "invalid"):
        assert v1(peer, target + "?preview_size=" + key, code=422).json()["code"] == 4039
    assert v1(peer, target, method="DELETE").json()["message"]
    assert writer.send(target, code=404).json()["code"] == 4011
    if not writer.legacy:
        before = set(files.iterdir())
        writer(url, files=[upload] + [blank] * 256, code=422)
        assert set(files.iterdir()) == before and peer(url)["total"] == 2


def oversize(files, writer, peer):
    _, task, _ = setup(writer)
    url = task + "/attachments"
    limit_mib = 20 if writer.legacy else 30
    assert writer("/info")["max_file_size"] == f"{limit_mib}MB"

    def chunks(include_valid):
        yield (b'--sample\r\nContent-Disposition: form-data; name="files"; filename="large.txt"\r\n'
               b"Content-Type: text/plain\r\n\r\n")
        for _ in range(16 * limit_mib):
            yield b"x" * 65536
        yield b"x"
        if include_valid:
            yield (b'\r\n--sample\r\nContent-Disposition: form-data; name="files"; filename="ok.png"\r\n'
                   b"Content-Type: image/png\r\n\r\n" + SAMPLE)
        yield b"\r\n--sample--\r\n"

    with requests.Session() as session:
        session.trust_env = False
        headers = {"Authorization": "Bearer " + writer.owner.token, "Origin": lab["ORIGIN"],
                   "Content-Type": "multipart/form-data; boundary=sample"}
        for include in (False, True):
            before = set(files.iterdir())
            reply = session.post(writer.host + "/v2" + url, headers=headers,
                                 data=chunks(include), timeout=30, allow_redirects=False)
            assert reply.status_code == 201
            data = reply.json()
            assert [e["code"] for e in data["errors"]] == [4012]
            assert peer(url)["total"] == int(include)
            if include:
                row, = data["success"]
                blob = original(files, row["file"]["id"], SAMPLE)
                assert blob not in before and set(files.iterdir()) == before | {blob}
                assert peer.send(path_of(url, row)).content == SAMPLE
            else:
                assert data["success"] == (None if writer.legacy else [])
                assert set(files.iterdir()) == before


def camera_images(rust, member):
    project, task, _ = setup(rust)
    rust.grant(project, member, 0)
    project_id = int(project.rsplit("/", 1)[1])
    task_id = int(task.rsplit("/", 1)[1])
    sample8 = (CAMERA / "sample8.heic").read_bytes()
    sample10 = (CAMERA / "sample10.heic").read_bytes()

    def jpeg(path, actor=None):
        image, tag = revalidate(rust, path, actor)
        assert image.headers["Content-Type"] == "image/jpeg"
        assert image.content.startswith(b"\xff\xd8") and image.content.endswith(b"\xff\xd9")
        return image, tag

    drive_file = rust("/drive/files", files={"file": ("camera.heic", sample8, "application/octet-stream")})
    fid = drive_file["file_id"]
    assert drive_file["file"]["mime"] == "image/heic"
    personal = f"/drive/files/{fid}"
    original_reply, _ = revalidate(rust, personal + "/download")
    assert original_reply.headers["Content-Type"] == "image/heic" and original_reply.content == sample8
    assert original_reply.headers["Content-Disposition"].startswith("attachment")
    assert rust.send(personal + "/download", code=206, headers={"Range": "bytes=4-11"}).content == sample8[4:12]
    _, tag = jpeg(personal + "/preview?size=sm")
    inaccessible(rust, personal + "/preview?size=sm", 404, member, headers=tag)

    url = task + "/attachments"
    attached = rust(personal + "/attach", {"task_id": task_id, "revision": drive_file["revision"]})
    path = path_of(url, attached)
    assert rust.send(path, actor=member).content == sample8
    jpeg(path + PREVIEW, member)
    body = [{"op": "replace", "path": "/cover_image_attachment_id", "value": attached["id"]}]
    assert rust(task, body, method="PATCH")["cover_image_attachment_id"] == attached["id"]
    assert rust(task, actor=member)["cover_image_attachment_id"] == attached["id"]

    legacy = v1(rust, url, method="PUT", files={"files": ("camera-10.heic", sample10)}).json()
    assert not legacy["errors"]
    row, = legacy["success"]
    direct = path_of(url, row)
    assert v1(rust, direct, actor=member).content == sample10
    assert v1(rust, direct + "?preview_size=sm", actor=member).headers["Content-Type"] == "image/jpeg"
    jpeg(direct + PREVIEW, member)

    rust(personal + "/cover", {"project_id": project_id, "revision": drive_file["revision"] + 1})
    background = project + "/background"
    assert jpeg(background, member)[0].headers["Content-Disposition"] == "inline"
    assert rust.send(personal + "/download").content == sample8
    assert rust(project + "/backgrounds/upload", method="PUT",
                files={"background": ("camera.heic", sample10)})["background_blur_hash"]
    jpeg(background, member)

    avatar_upload = "/user/settings/avatar"
    avatar_url = f"/avatar/{rust.owner.name}?size=32"
    rust(avatar_upload, method="PUT", files={"avatar": ("camera.heic", sample10)})
    avatar, _ = revalidate(rust, avatar_url, member)
    assert avatar.headers["Content-Type"] == "image/png" and avatar.content.startswith(b"\x89PNG\r\n\x1a\n")

    space = rust("/compass/spaces", {"title": "Private HEIC fixture", "background_file_id": fid}, 201)
    embedded = f"/compass/spaces/{space['id']}/images/{fid}"
    _, tag = jpeg(embedded)
    inaccessible(rust, embedded, 404, member, headers=tag)


def grant(site, peer, root, permission):
    share = site(root + "/shares", dict(permission=permission, name="Synthetic team"), 201)
    token = peer("/shares/" + share["hash"] + "/auth", {})["token"]
    return Account(-share["id"], "", token), path_of(root + "/shares", share)


def public(db, files, writer, peer):
    project, task, _ = setup(writer)
    url = task + "/attachments"
    reader, rpath = grant(writer, peer, project, 0)
    guest, wpath = grant(writer, peer, project, 1)
    link, fid, blob = created(files, writer, url, actor=guest)
    drive = f"/drive/files/{fid}"
    assert sql(db, f"""SELECT f.created_by_id,a.created_by_id,d.owner_id
        FROM files f JOIN task_attachments a ON a.file_id=f.id
        LEFT JOIN drive_files d ON d.file_id=f.id WHERE f.id={fid}""") == f"{guest.uid}|{guest.uid}|"
    _, private, _ = setup(peer)
    other, _, _ = created(files, peer, private + "/attachments")
    tags = []
    for site in (writer, peer):
        row, = site(url, actor=reader)["items"]
        assert row["created_by"]["id"] == guest.uid and not row["created_by"].get("email")
        for actor in (reader, guest):
            inaccessible(site, other, 403, actor, headers={"If-None-Match": "*"})
            inaccessible(site, other + PREVIEW, 403, actor)
            inaccessible(site, drive + "/download", 403 if site.legacy else 401, actor)
            inaccessible(site, drive + "/preview", 403 if site.legacy else 401, actor)
        inaccessible(site, drive + "/download", 404, site.owner)
        inaccessible(site, url, 403, reader, files={"files": ("block.png", SAMPLE)})
        inaccessible(site, link, 403, reader, method="DELETE")
        inaccessible(site, link, 401, False)
        inaccessible(site, link + PREVIEW, 401, False)
        for endpoint in (link, link + PREVIEW):
            reply, conditional = revalidate(site, endpoint, reader)
            assert reply.content == SAMPLE if endpoint == link else reply.content.startswith(b"\xff\xd8")
            tags.append((site, endpoint, conditional))
        partial = site.send(link, headers={"Range": "bytes=3-9"}, code=206, actor=reader)
        assert partial.content == SAMPLE[3:10]
        assert partial.headers["Content-Range"] == f"bytes 3-9/{len(SAMPLE)}"
        site.send(link, headers={"Range": "bytes=9999-"}, actor=reader, code=416)
    peer(rpath, code=204, method="DELETE")
    for site, endpoint, headers in tags:
        error = inaccessible(site, endpoint, 401 if site.legacy else 400, reader, headers=headers)
        if not site.legacy:
            assert error.json()["code"] == 13003
        assert site.send(endpoint, actor=guest, headers=headers, code=304).content == b""
    # A writer may remove a second attachment without removing the first.
    spare, second_id, second = created(files, peer, url, png(7), actor=guest)
    writer(spare, code=204, method="DELETE", actor=guest)
    assert not second.exists() and sql(db, f"SELECT count(*) FROM files WHERE id={second_id}") == "0"
    writer(wpath, code=204, method="DELETE")
    for site in (writer, peer):
        assert not site(url)["items"][0].get("created_by")
        code = 401 if site.legacy else 400
        inaccessible(site, link, code, guest, method="DELETE")
        inaccessible(site, url, code, guest, files={"files": ("no.png", SAMPLE)})
        assert site.send(link).content == SAMPLE
    peer(link, code=204, method="DELETE")
    assert not blob.exists() and sql(db, f"SELECT count(*) FROM files WHERE id={fid}") == "0"
    for site, endpoint, headers in tags:
        assert inaccessible(site, endpoint, 404, site.owner, headers=headers).json()["code"] == 4011


def rights(files, writer, peer):
    _, task, _ = setup(writer)
    url = task + "/attachments"
    link, _, _ = created(files, writer, url)
    preview = link + PREVIEW
    issued = []
    for group, right, path in (("tasks_attachments", "read_all", url),
                               ("tasks_attachments", "read_one", link),
                               ("tasks", "attachments_preview", preview),
                               ("tasks_attachments", "create", None),
                               ("tasks_attachments", "delete", None)):
        expiry = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
        token = writer("/tokens", dict(title="Synthetic access", permissions={group: [right]},
                                      expires_at=expiry), 201)
        bearer = Account(writer.owner.uid, "", token["token"])
        issued.append((bearer, path_of("/tokens", token), path))
        for site in (writer, peer):
            for endpoint in (url, link, preview):
                if endpoint == path:
                    site.send(endpoint, actor=bearer)
                else:
                    inaccessible(site, endpoint, 401, bearer)
            if right != "create":
                inaccessible(site, url, 401, bearer, files={"files": ("no.png", SAMPLE)})
            if right != "delete":
                inaccessible(site, link, 401, bearer, method="DELETE")
            legacy = v1(site, link + "?preview_size=sm", actor=bearer,
                        code=200 if right == "read_one" else 401)
            if right == "read_one":
                assert legacy.content.startswith(b"\xff\xd8") and PRIVATE not in legacy.content
    upload, _, _ = created(files, peer, url, actor=issued[3][0])
    writer(upload, actor=issued[4][0], code=204, method="DELETE")
    assert peer(url)["total"] == 1
    for bearer, token, endpoint in issued:
        peer(token, method="DELETE", code=204)
        if endpoint:
            for site in (writer, peer):
                inaccessible(site, endpoint, 401, bearer, headers={"If-None-Match": "*"})
    inaccessible(writer, url, 401, issued[3][0], files={"files": ("no.png", SAMPLE)})
    inaccessible(peer, link, 401, issued[4][0], method="DELETE")
    assert writer.send(link).content == SAMPLE


def owner_after_revocation(db, files, writer, peer, member):
    project, task, _ = setup(writer)
    writer.grant(project, member, 1)
    url = task + "/attachments"
    link, fid, blob = created(files, peer, url, actor=member)
    drive = f"/drive/files/{fid}"
    assert sql(db, f"SELECT owner_id,revision FROM drive_files WHERE file_id={fid}") == f"{member.uid}|1"
    destination = writer.add(project + "/tasks", title="Another audience")
    request = dict(task_id=destination, revision=1)
    for site in (writer, peer):
        inaccessible(site, drive + "/download", 404, site.owner)
        inaccessible(site, drive + "/attach", 404, site.owner, body=request)
    member_url = project + "/users/" + member.name
    writer(member_url, code=204, method="DELETE")
    for site in (writer, peer):
        for endpoint in (link, link + PREVIEW):
            inaccessible(site, endpoint, 403, member, headers={"If-None-Match": "*"})
        inaccessible(site, drive + "/attach", 403, member, body=request)
        assert site.send(drive + "/download", actor=member).content == SAMPLE
        usage, = site(drive + "/usages", actor=member)
        assert usage["restricted"] and not usage["title"] and not usage["url"]
        reply = site.send(drive, dict(action="trash", revision=1), 409, method="PATCH", actor=member)
        assert reply.json()["detail"] == ("drive_confirm" if site.legacy else "drive_in_use")
    assert not peer(f"/tasks/{destination}/attachments")["items"]
    legacy, native = (writer, peer) if writer.legacy else (peer, writer)
    blocked = native.send(drive, dict(action="trash", confirm=True, revision=1), 409, method="PATCH", actor=member)
    assert blocked.json()["detail"] == "drive_in_use"
    assert legacy(drive, dict(action="trash", confirm=True, revision=1), method="PATCH",
                  actor=member)["revision"] == 2
    purge = dict(action="purge", revision=2, confirm=True, confirm_name="private.png")
    for site in (writer, peer):
        assert site.send(link).content == SAMPLE
        assert site.send(link + PREVIEW).content.startswith(b"\xff\xd8")
        assert site.send(drive, purge, 409, method="PATCH", actor=member).json()["detail"] == "drive_in_use"
    peer(link, code=204, method="DELETE")
    assert blob.read_bytes() == SAMPLE
    assert not writer(drive + "/usages", actor=member)
    assert writer.send(drive + "/download", actor=member).content == SAMPLE


def interrupted(db, files, go, rust, member):
    # Stage bytes in a real request and perform the change only once the
    # server has accepted the first ACL check. No transaction or test hook.
    for scenario in ("revoke", "move", "share", "token"):
        project, task, _ = setup(rust)
        destination = rust.add("/projects", title="Different members")
        source = int(project.split("/")[-1])
        task_id = int(task.split("/")[-1])
        actor = member
        if scenario == "share":
            actor, revoke = grant(go, rust, project, 1)
        elif scenario == "token":
            expiry = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
            token = go("/tokens", dict(title="Temporary upload", expires_at=expiry,
                                        permissions={"tasks_attachments": ["create"]}), 201)
            actor = Account(rust.owner.uid, "", token["token"])
            revoke = path_of("/tokens", token)
        else:
            rust.grant(project, member, 1)
            rust.grant(f"/projects/{destination}", member, 1)
            revoke = project + "/users/" + member.name
        before = set(files.iterdir())
        counts = "SELECT (SELECT count(*) FROM files),(SELECT count(*) FROM drive_files)"
        original_counts = sql(db, counts)

        def chunks():
            yield (b'--synthetic\r\nContent-Disposition: form-data; name="files"; filename="draft"\r\n'
                   b"Content-Type: text/plain\r\n\r\n" + b"test" * 4096)
            deadline = time.monotonic() + 5
            while set(files.iterdir()) == before:
                assert time.monotonic() < deadline, ("no staged original", scenario)
                time.sleep(.025)
            assert len(set(files.iterdir()) - before) == 1
            if scenario == "move":
                rust(task, [{"op": "replace", "path": "/project_id", "value": destination}], method="PATCH")
            else:
                go(revoke, method="DELETE", code=204)
            yield b"\r\n--synthetic--\r\n"

        with requests.Session() as session:
            session.trust_env = False
            headers = {"Authorization": "Bearer " + actor.token, "Origin": lab["ORIGIN"],
                       "Content-Type": "multipart/form-data; boundary=synthetic"}
            reply = session.post(rust.host + "/v2" + task + "/attachments", headers=headers,
                                 data=chunks(), timeout=20, allow_redirects=False)
        expected = {"revoke": 403, "move": 403, "share": 400, "token": 401}[scenario]
        assert reply.status_code == expected, (scenario, reply.status_code)
        assert set(files.iterdir()) == before and sql(db, counts) == original_counts
        assert sql(db, f"""SELECT count(*) FROM task_attachments a JOIN tasks t ON t.id=a.task_id
            WHERE t.project_id IN ({source},{destination}) OR a.task_id={task_id}""") == "0"
        for site in (go, rust):
            assert site(task)["project_id"] == (destination if scenario == "move" else source)
            assert not site(task + "/attachments")["items"]
            assert not site(task).get("attachments")


def archive(site, secret, previous, included, excluded):
    path = "/user/export"
    site(path + "/request", secret)
    deadline = time.monotonic() + 25
    while True:
        status = site(path)
        if status and status["id"] != previous:
            break
        assert time.monotonic() < deadline, ("archive not published", site.legacy)
        time.sleep(.25)
    content = site.send(path + "/download", secret).content
    assert status["size"] == len(content)
    with zipfile.ZipFile(io.BytesIO(content)) as z:
        assert z.testzip() is None
        projects = json.loads(z.read("data.json"))
        items = {a["file"]["id"] for p in projects for t in (p.get("tasks") or [])
                 for a in (t.get("attachments") or [])}
        for fid, data in included.items():
            assert fid in items and z.read(f"files/{fid}") == data
        for fid in excluded:
            assert fid not in items and f"files/{fid}" not in z.namelist()
    return status["id"], content


def exports(files, go, rust, member, secret):
    project, task, _ = setup(go)
    url = task + "/attachments"
    guest, path = grant(go, rust, project, 1)
    _, shared, _ = created(files, rust, url, png(87), actor=guest)
    go(path, code=204, method="DELETE")
    rust.grant(project, member, 1)
    _, by_member, _ = created(files, go, url, png(11), actor=member)
    removed, detached, _ = created(files, rust, url, png(89))
    go(removed, code=204, method="DELETE")
    private = Site(rust.host, member)
    _, other, _ = setup(private)
    _, hidden, _ = created(files, private, other + "/attachments", png(13))
    include = {shared: png(87), by_member: png(11)}
    exclude = (detached, hidden)
    previous, first = archive(go, secret, None, include, exclude)
    assert rust.send("/user/export/download", secret).content == first
    rust(project + "/users/" + member.name, code=204, method="DELETE")
    _, own, _ = created(files, rust, url, png(14))
    current, data = archive(rust, secret, previous, include | {own: png(14)}, exclude)
    assert current != previous and not (files / str(previous)).exists()
    assert not private("/user/export")
    return current, data, task


def offline(files, go, rust):
    _, task, _ = setup(go)
    link, _, blob = created(files, rust, task + "/attachments")
    checked = [(site, path, *revalidate(site, path)) for site in (go, rust)
               for path in (link, link + PREVIEW)]
    moved = blob.with_suffix(".offline")
    assert not moved.exists() and not moved.is_symlink()
    blob.rename(moved)
    try:
        for site, path, _, tag in checked:
            if site.legacy and path.endswith(PREVIEW):
                site.send(path, code=304, headers=tag)
            else:
                inaccessible(site, path, 404, site.owner, headers=tag)
    finally:
        moved.rename(blob)
    for site, path, first, tag in checked:
        if site.legacy:
            site.send(path, code=304, headers=tag)
        else:
            assert site.send(path, headers=tag).content == first.content


def main():
    if not __debug__:
        raise RuntimeError("Enable assertions")
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "base", root / "files"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files.mkdir()
        cli(db, files, "migrate", "up")
        # The .81 process polls its scheduler every 15 seconds. Let it create
        # its lease in the expected directory without racing the file census
        # for uploads below. No attachment, lock or successful write is seeded.
        (files / ".tcymc-ai").mkdir(mode=0o700)
        with old(db, files) as first, new(db, files, enable_registration=True) as second:
            owner, secret = account(first, second)
            member, _ = account(first, second)
            go, rust = SequentialOld(first, owner, db), Site(second, owner)
            retained = []
            for writer, peer, label in ((go, rust, ".81 -> Rust"), (rust, go, "Rust -> .81")):
                retained.append(formats(files, writer, peer))
                print("PASS", label, "pagination, six image codecs, alpha, four sizes and denied previews")
                shape(files, writer, peer)
                print("PASS", label, "multipart, v1 PUT and preview_size, v2 syntax and original bytes")
                oversize(files, writer, peer)
                print("PASS", label, "single and mixed upload beyond the instance limit, no oversized blob")
                public(db, files, writer, peer)
                print("PASS", label, "guest ownership, range, private cache, share removal and cleanup")
                rights(files, writer, peer)
                print("PASS", label, "five individual API grants, v1 download scope and revoked keys")
                owner_after_revocation(db, files, writer, peer, member)
                print("PASS", label, "Drive ownership, lost membership, restricted uses, trash and unlink")
            offline(files, go, rust)
            print("PASS missing original, conditional preview and return to service")
            interrupted(db, files, go, rust, member)
            print("PASS mid-upload loss of project, task move, share and API key, no orphaned files or rows")
            fid, archive_data, task = exports(files, go, rust, member, secret)
            print("PASS two exports, guest and member files, detached and unrelated originals excluded")
            camera_images(rust, member)
            print("PASS Rust HEIC originals, JPEG previews, v1 multipart, covers, avatars and Compass isolation")
        with old(db, files) as restart:
            readback = Site(restart, owner, True)
            assert readback("/user/export")["id"] == fid
            assert readback.send("/user/export/download", secret).content == archive_data
            assert readback(task + "/attachments")["total"] == 3
            for endpoint in retained:
                assert readback.send(endpoint).content == SAMPLE
                assert readback.send(endpoint + PREVIEW).content.startswith(b"\xff\xd8")
        print("PASS .81 restart reads latest ZIP, attachment originals, metadata and previews")


if __name__ == "__main__":
    main()
