"""Cross-version avatar ownership, provider and HTTP cache checks on a private .81 clone."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import os
import struct
import zlib

from link_records import exchange
from record_contention import compete
from restore import verify_lab
from teams_contract import pair, OWNER, READER, EDITOR
from traffic_http import sql

UPLOAD = "/user/settings/avatar"
PROVIDER = UPLOAD + "/provider"
HEADER = "X-Vikunja-Image-Mode"
PRIVATE = b"private-synthetic-caption"


def png(seed):
    def chunk(kind, raw):
        return struct.pack(">I", len(raw)) + kind + raw + struct.pack(">I", zlib.crc32(kind + raw))
    info = struct.pack(">IIBBBBB", 160, 80, 8, 2, 0, 0, 0)
    row = b"\x00" + bytes([seed, 90, 78]) * 160
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", info) + chunk(b"tEXt", b"Note\x00" + PRIVATE)
            + chunk(b"IDAT", zlib.compress(row * 80)) + chunk(b"IEND", b""))


def upload(side, raw, actor=OWNER, version=2, mode=None, code=200, name="avatar", mime="image/png"):
    files = {name: ("private-name.png", raw, mime)}
    return side(UPLOAD if version == 2 else UPLOAD + "/upload", actor, code, method="PUT",
                version=version, files=files, headers={HEADER: mode} if mode else {})


def dimensions(raw):
    return struct.unpack(">II", raw[16:24]) if raw.startswith(b"\x89PNG") else None


def provider(side, actor=OWNER, version=2):
    reply = side(PROVIDER if version == 2 else UPLOAD, actor, version=version).json()
    reply.pop("$schema", None)
    assert set(reply) == {"avatar_provider"}
    return reply["avatar_provider"]


def select(side, value, actor=OWNER, *, version=2):
    version2 = version == 2
    reply = side(PROVIDER if version2 else UPLOAD, actor, method="PUT" if version2 else "POST",
                 data={"avatar_provider": value}, version=version).json()
    if version2:
        assert reply["avatar_provider"] == value
    else:
        assert "message" in reply


def checkpoint(db, files):
    rows = sql(db, """SELECT
        (SELECT array_agg(row(xmin::text,id,avatar_provider,avatar_file_id) ORDER BY id) FROM users),
        (SELECT array_agg(row(xmin::text,id) ORDER BY id) FROM files),
        (SELECT array_agg(row(xmin::text,file_id) ORDER BY file_id) FROM drive_files)""")
    return rows, {p.relative_to(files): sha256(p.read_bytes()).digest() for p in files.rglob("*") if p.is_file()}


def public(side, actor=READER, size="33", name=OWNER, version=2, **headers):
    reply = side(f"/avatar/{name}?size={size}", actor, version=version, headers=headers)
    cache = reply.headers["Cache-Control"]
    assert "private" in cache and "no-cache" in cache
    assert "ETag" in reply.headers and "Content-Disposition" not in reply.headers
    if not side.legacy:
        assert reply.headers["X-Astering-Gravatar"] == "off"
    assert PRIVATE not in reply.content and b"private-name" not in reply.content
    assert b"@example.test" not in reply.content
    return reply


def revalidate(side, version, response):
    tag = response.headers["ETag"]
    conditional = {"If-None-Match": tag}
    result = side("/avatar/mapper?size=33", OWNER, 304, version=version, headers=conditional)
    assert not result.content
    side("/avatar/mapper?size=33", None, 401, version=version, headers=conditional)
    return tag


def access(db, files, old, new):
    project = old.create("/projects", {"title": "Avatar rights"})
    share = old(f"/projects/{project}/shares", code=201, data={"permission": 2, "name": "View"}).json()
    with exchange(old.base, share) as guest:
        old.headers["link"] = guest.headers["Authorization"]
    expiry = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
    key = old("/tokens", code=201, data={"permissions": {"other": ["avatar"]}, "expires_at": expiry,
                                       "title": "Avatar"})
    old.headers["key"] = "Bearer " + key.json()["token"]
    before = checkpoint(db, files)
    for side in (old, new):
        for version in (1, 2):
            settings = PROVIDER if version == 2 else UPLOAD
            verb = "PUT" if version == 2 else "POST"
            for actor in (None, "link", "key"):
                denied = 403 if actor == "link" and side.legacy and version == 2 else 401
                read = actor == "key" or (actor == "link" and side.legacy)
                side("/avatar/mapper?size=33", actor, 200 if read else 401, version=version)
                side(settings, actor, denied, version=version)
                side(settings, actor, denied, method=verb, data={"avatar_provider": "marble"}, version=version)
                if version == 2:
                    side(settings, actor, denied, method="PATCH", data={"avatar_provider": "default"})
                upload(side, png(11), actor, version=version, code=denied)
    assert checkpoint(db, files) == before
    print("PASS 064/330-333 anonymous, share link, avatar-only key and denied settings or file writes")


def settings(db, files, writer, other):
    untouched = provider(other, READER)
    pointers = "SELECT id,avatar_file_id FROM users ORDER BY id"
    initial = sql(db, pointers)
    for value in ("initials", "default", "marble", "ldap", "openid", "upload", "gravatar"):
        select(writer, value)
        assert provider(other) == provider(other, version=1) == value
        assert provider(other, READER) == untouched
        if value == "gravatar":
            # Never render an external avatar through the legacy process.
            rust = other if writer.legacy else writer
            fallback = public(rust)
            assert b"<svg" in fallback.content and b"http" not in fallback.content.replace(b"http://www.w3.org/2000/svg", b"")
            revalidate(rust, 2, fallback)
        elif value in {"ldap", "openid", "upload"}:
            legacy = writer if writer.legacy else other
            legacy("/avatar/mapper?size=33", READER, 500)
            rust = other if writer.legacy else writer
            assert public(rust).content == public(rust, name="unknown-directory-sample").content
        else:
            assert public(other).headers["Content-Type"].startswith("image/")
    select(writer, "initials")
    for version, method in ((2, "PUT"), (2, "PATCH"), (1, "POST")):
        route = PROVIDER if version == 2 else UPLOAD
        for fields in ({"avatar_provider": ""}, {"avatar_provider": None}, {}):
            select(writer, "marble")
            noop = method == "PATCH" and not fields
            result = writer(route, code=304 if noop else 200, method=method, data=fields, version=version)
            expected = "marble" if noop else ""
            assert provider(other) == provider(other, version=1) == expected
            if version == 2 and not noop:
                assert result.json()["avatar_provider"] == expected
        select(writer, "initials")
        extended = {"avatar_provider": "marble", "avatar_file_id": 999999, "extra": True}
        if version == 1:
            writer(route, method=method, data=extended, version=1)
            assert provider(other) == "marble"
        null_extension = {"avatar_provider": "marble", "extra": None}
        if writer.legacy and method == "PATCH":
            writer(route, method=method, data=null_extension)
            assert provider(other) == "marble"
        before = checkpoint(db, files)
        malformed = [{"avatar_provider": 3}, ["marble"]]
        if version == 2:
            malformed.append(extended)
            if not (writer.legacy and method == "PATCH"):
                malformed.append(null_extension)
        for bad in malformed:
            writer(route, code=422 if version == 2 else 400, method=method, data=bad, version=version)
        denied = writer(route, code=412, method=method, data={"avatar_provider": "invalid"}, version=version)
        assert denied.json()["code"] == 1018
        assert checkpoint(db, files) == before
    assert provider(other, READER) == untouched
    assert sql(db, pointers) == initial
    select(writer, "initials", version=1)
    print("PASS 331-333", "old" if writer.legacy else "Rust", "providers, resets, validation, v1, no-network fallback")


def sizes(side):
    for version in (1, 2):
        for size in ("", "4294967296", "9223372036854775807"):
            assert dimensions(public(side, version=version, size=size).content) == (80, 80)
        assert dimensions(public(side, version=version, size="17&size=100").content) == (32, 32)
        for size in ("0", "-1", "no", "9223372036854775808"):
            if version == 1 and size in ("0", "-1"):
                assert dimensions(public(side, version=version, size=size).content) == (80, 80)
            else:
                r = side("/avatar/mapper?size=" + size, READER, 400 if version == 1 else 422,
                         headers={"X-Astering-AvatarRead": "v1"}, version=version)
                if version == 1:
                    assert r.json()["code"] == 2004


def share_fixture(files, fid):
    # The lab runs the old service as uid 1000 and Rust as the test runner.
    # Align only the POSIX owner of generated 0600 files on this private bind.
    blob = files / str(fid)
    assert not blob.is_symlink() and blob.is_file() and not blob.stat().st_mode & 0o077
    if blob.stat().st_uid != 1000:
        os.chown(blob, 1000, 1000)
    return blob.read_bytes()


def lifecycle(db, files, old, new):
    uid = old("/user").json()["id"]
    held = {}
    tags = {(s, v): revalidate(s, v, public(s, version=v)) for s in (old, new) for v in (1, 2)}
    for index, (writer, version, mode) in enumerate((
            (old, 2, "original"), (new, 2, "webp"), (new, 2, None),
            (old, 1, "original"), (new, 1, "original"), (new, 1, "unsupported"),
            (old, 2, None), (new, 2, "original")), 1):
        raw = png(15 * index)
        response = upload(writer, raw, version=version, mode=mode)
        assert response.json()["message"] == "Avatar was uploaded successfully."
        fid = int(sql(db, f"SELECT avatar_file_id FROM users WHERE id={uid}"))
        assert fid > 0 and fid not in held
        stored = share_fixture(files, fid)
        preserve = version == 2 and mode is not None
        assert (stored == raw) == preserve and (PRIVATE in stored) == preserve
        assert dimensions(stored) == ((160, 80) if preserve else (80, 80))
        fields = sql(db, f"""SELECT f.name,f.mime,f.size,f.created_by_id,d.owner_id
            FROM files f JOIN drive_files d ON d.file_id=f.id WHERE f.id={fid}""")
        assert fields == f"avatar.png|image/png|{len(stored)}|{uid}|{uid}"
        held[fid] = stored
        route = f"/drive/files/{fid}"
        for side in (old, new):
            assert provider(side) == "upload"
            assert side(route + "/download").content == stored
            side(route + "/download", READER, 404)
            assert any(row["kind"] == "avatar" for row in side(route + "/usages").json())
            for v in (1, 2):
                previous = tags[side, v]
                reply = public(side, version=v, **{"If-None-Match": previous})
                assert reply.headers["Content-Type"] == "image/png"
                assert dimensions(reply.content) == ((48, 24) if preserve else (48, 48))
                tags[side, v] = revalidate(side, v, reply)
                assert previous != tags[side, v]
            if index == 3:
                sizes(side)
    for side in (old, new):
        for fid, data in held.items():
            entry = f"/drive/files/{fid}"
            assert side(entry + "/download").content == data
            usages = side(entry + "/usages").json() or []
            assert bool(usages) == (fid == max(held))
    for value in ("marble", "upload", "", "upload"):
        select(new, value)
        for side in (old, new):
            previous = tags[side, 2]
            reply = public(side, **{"If-None-Match": previous})
            assert bool(dimensions(reply.content)) == (value == "upload")
            tags[side, 2] = revalidate(side, 2, reply)
    print("PASS 064/330 v1/v2 uploads, 8 replacements, retained Drive originals, image modes, sizes and conditional reads")


def malformed(db, files, writer):
    before = checkpoint(db, files)
    current = public(writer).content
    for v in (1, 2):
        upload(writer, b"", version=v, code=400)
        upload(writer, b"not a PNG", version=v, code=400)
        upload(writer, b"<svg/>", version=v, mime="image/svg+xml", code=400)
        upload(writer, png(88), version=v, name="image", code=500 if writer.legacy and v == 1 else 422)
        if v == 2:
            upload(writer, png(89), mode="unsupported", code=422)
    assert checkpoint(db, files) == before
    assert public(writer).content == current
    print("PASS", "old" if writer.legacy else "Rust", "invalid parts, types and upload modes leave no changes")


def rollback(db, files, old, new):
    uid = old("/user").json()["id"]
    before = checkpoint(db, files)
    cached = {side: public(side) for side in (old, new)}
    sql(db, f"""CREATE FUNCTION stop_avatar_write() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;
        CREATE TRIGGER synthetic_rollback BEFORE UPDATE OF avatar_file_id ON users
        FOR EACH ROW WHEN (OLD.id={uid}) EXECUTE FUNCTION stop_avatar_write()""")
    try:
        for writer in (new, old):
            upload(writer, png(242), mode="original", code=500)
            after = checkpoint(db, files)
            assert before[0] == after[0]
            if writer.legacy:
                # The .81 process leaves the failed upload on disk, without
                # metadata or any reference. Keep it confined to this clone.
                assert before[1].items() <= after[1].items()
                extra, = after[1].keys() - before[1].keys()
                assert extra.name.isdecimal() and after[1][extra] == sha256(png(242)).digest()
                for side in (old, new):
                    side(f"/drive/files/{extra.name}/download", code=404)
            else:
                assert before[1] == after[1]
            for side in (old, new):
                revalidate(side, 2, cached[side])
                assert public(side).content == cached[side].content
    finally:
        sql(db, "DROP TRIGGER synthetic_rollback ON users; DROP FUNCTION stop_avatar_write()")
    print("PASS 330 failed update, stable metadata, originals and cache, one .81 orphan and none on Rust")


def race(db, files, old, new):
    uid = old("/user", EDITOR).json()["id"]
    owner = old("/user").json()["id"]
    pointer = "SELECT avatar_file_id FROM users WHERE id="
    untouched = sql(db, pointer + str(owner))
    data = [png(182), png(209)]
    with ThreadPoolExecutor(2) as pool:
        compete(pool, lambda: upload(new, data[0], EDITOR, mode="original"),
                lambda: upload(new, data[1], EDITOR, mode="original"))
    saved = [int(x) for x in sql(db, f"""SELECT f.id FROM files f JOIN drive_files d ON f.id=d.file_id
             WHERE f.created_by_id={uid} AND d.owner_id={uid} ORDER BY f.id""").splitlines()]
    assert len(saved) == 2
    assert {share_fixture(files, fid) for fid in saved} == set(data)
    picked = int(sql(db, pointer + str(uid)))
    assert picked in saved and sql(db, pointer + str(owner)) == untouched
    for side in (old, new):
        for fid in saved:
            path = f"/drive/files/{fid}"
            assert side(path + "/download", EDITOR).content in data
            side(path + "/download", OWNER, 404)
            assert bool(side(path + "/usages", EDITOR).json()) == (fid == picked)
        assert provider(side, EDITOR) == "upload"
        assert dimensions(public(side, name=EDITOR).content) == (48, 24)
    print("PASS simultaneous avatar writes retain both private files and a single selected reference")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with pair(False) as (db, files, old, new):
        access(db, files, old, new)
        settings(db, files, old, new)
        settings(db, files, new, old)
        lifecycle(db, files, old, new)
        for writer in (old, new):
            malformed(db, files, writer)
        rollback(db, files, old, new)
        race(db, files, old, new)
