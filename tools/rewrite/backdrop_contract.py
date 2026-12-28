"""SDK 065-067/167. Never allow the live provider transport to issue a request."""
from argparse import ArgumentParser
import os
from pathlib import Path
import re
import subprocess as sp
from tempfile import TemporaryDirectory

from avatar_contract import png
from postgres_versions import baseline, database as pg_database
from restore import ROOT, database, dump, new, old, restore, verify_lab
from task_attachments import grant, original, v1
from traffic_http import sql
from versions_contract import Site, apply, path_of, register, save, setup

SEARCH = "/backgrounds/unsplash/search"
PHOTO = "/backgrounds/unsplash/images/invalid!"
SET = "/backgrounds/unsplash"
INVALID = {"id": "invalid!"}
TAG = "x-astering-background-etag"
AUTHOR = {"unsplash_id": "DEMO_1", "author": "sample_artist", "author_name": "合成署名"}


def enabled(site):
    info = site("/info")
    assert "upload" in info["enabled_background_providers"]
    return "unsplash" in info["enabled_background_providers"]


def routes(site, project, actor, code):
    for path in (SEARCH + "?page=0", PHOTO, PHOTO + "/thumb"):
        site(path, code=code, actor=actor)
    site(project + SET, INVALID, method="PUT", actor=actor, code=code)


def denied(db, files, go, rust, member):
    project, task, _ = setup(go)
    go.grant(project, member, 0)
    guest, _ = grant(go, rust, project, 1)
    pid = int(project.split("/")[-1])

    def state():
        return sql(db, f"""SELECT xmin::text,background_file_id,background_blur_hash,
            (SELECT count(*) FROM files),(SELECT count(*) FROM unsplash_photos)
            FROM projects WHERE id={pid}"""), set(files.iterdir())

    before = state()
    for site in (go, rust):
        assert enabled(site)
        # On .81 authenticated requests to the image and search APIs can
        # initiate an upstream call even for bad photo IDs. Never issue them.
        routes(site, project, False, 401)
        v1(site, SEARCH + "?s=%00&p=invalid", code=400)
        for extra in ({"unknown": True}, {"url": 2}, {"thumb": []}, {"blur_hash": False}):
            site(project + SET, INVALID | extra, method="PUT", actor=member, code=422)
        for body in (INVALID, INVALID | {"info": {"author": "forged"}}, INVALID | {"$schema": "test"},
                     {}, {"id": None}):
            site(project + SET, body, method="PUT", actor=member, code=403)
        site("/projects/bad" + SET, INVALID, method="PUT", actor=member, code=422)
    routes(rust, project, guest, 401)
    for endpoint in (SEARCH + "?page=bad", SEARCH + "?page=-1", SEARCH + "?q=%00",
                     SEARCH + "?q=" + "X" * 513, PHOTO, PHOTO + "/thumb"):
        rust(endpoint, code=422)
    for value in (INVALID, {}, {"id": None}, {"id": ["wrong"]}, ["invalid!"]):
        rust(project + SET, value, method="PUT", code=422)
    rust(project + SET, INVALID, method="PUT", headers={"If-Match": '"stale"'}, code=412)
    assert rust(task)["project_id"] == pid
    assert before == state()


def attributed(db, files, writer, rust):
    # Upload and decode local synthetic bytes; only then model the exact
    # relational state of an imported .81 provider file. No vendor requests.
    project, _, history = setup(writer)
    pid = int(project.split("/")[-1])
    writer(project + "/backgrounds/upload", method="PUT",
           files={"background": ("source.png", png(34), "image/png")})
    fid = int(sql(db, f"SELECT background_file_id FROM projects WHERE id={pid}"))
    assert fid > 0
    data = rust.send(project + "/background").content
    assert data.startswith(b"\xff\xd8")
    blob = original(files, fid, data)
    assert sql(db, f"SELECT owner_id FROM drive_files WHERE file_id={fid}") == str(writer.owner.uid)
    sql(db, f"""BEGIN;
        DELETE FROM drive_files WHERE file_id={fid} AND owner_id={writer.owner.uid};
        INSERT INTO unsplash_photos(file_id,unsplash_id,author,author_name)
            VALUES({fid},'DEMO_1','sample_artist','合成署名');
        COMMIT;""")
    return project, history, fid, data, blob


def check_credit(site, project):
    row = site(project)["background_information"]
    assert {key: row.get(key) for key in AUTHOR} == AUTHOR and row["id"] > 0
    assert "url" not in row and "token" not in row


def retained(db, files, writer, peer, rust, member):
    project, history, fid, data, blob = attributed(db, files, writer, rust)
    url = project + "/background"
    writer.grant(project, member, 0)
    for site in (writer, peer):
        check_credit(site, project)
        site(f"/drive/files/{fid}/download", code=404)
    # The .81 GET background route unconditionally sends a view receipt for
    # attributed files, including with the provider disabled. Read the
    # project and its immutable version on .81, never the active image route.
    active = rust.send(url, actor=member)
    assert active.content == data and "private" in active.headers["Cache-Control"]
    headers = {"If-None-Match": active.headers["ETag"]}
    rust(url, actor=member, headers=headers, code=304)
    guard = rust.send(project).headers[TAG]
    rust(url, method="DELETE", actor=member, code=403)
    rust(url, method="DELETE", headers={"If-Match": '"stale"'}, code=412)
    assert guard == rust.send(project).headers[TAG]
    version = path_of(history, writer(history, save("Attribution")))
    saved = version + f"/files/{fid}"
    for site in (writer, peer):
        assert site.send(saved, actor=member).content == data
    peer(project + "/users/" + member.name, method="DELETE", code=204)
    rust(url, actor=member, code=403, headers=headers)
    for site in (writer, peer):
        site(saved, actor=member, code=403, headers=headers)
    writer(url, method="DELETE")
    assert not peer(project)["background_information"]
    rust(url, code=404, headers=headers)
    for site in (writer, peer):
        assert site.send(saved).content == data
    assert blob.read_bytes() == data
    assert sql(db, f"SELECT count(*) FROM unsplash_photos WHERE file_id={fid}") == "1"
    plan = peer(version + "/preview")
    assert plan["can_restore"]
    result = peer(version + "/restore", apply(plan))
    assert result["verified"]
    for site in (writer, peer):
        check_credit(site, project)
    assert rust.send(url).content == data
    return project, saved, data


def release(db, files, go, rust):
    project, history, fid, _, blob = attributed(db, files, go, rust)
    before = path_of(history, go(history, save("Keep image")))
    guard = rust.send(project).headers[TAG]
    rust(project + "/backgrounds/upload", method="PUT", headers={"If-Match": guard},
         files={"background": ("other.png", png(201), "image/png")})
    assert blob.is_file() and not go(project)["background_information"].get("unsplash_id")
    rust(before, {"confirm_name": "Keep image"}, method="DELETE", code=204)
    assert not blob.exists()
    assert sql(db, f"""SELECT (SELECT count(*) FROM files WHERE id={fid}),
        (SELECT count(*) FROM unsplash_photos WHERE file_id={fid})""") == "0|0"


def ordinary():
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "base", root / "files"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files.mkdir()
        with old(db, files, background_probe=True) as first, \
                new(db, files, background_probe=True, enable_registration=True) as second:
            owner, member = [register(second, first) for _ in range(2)]
            denied(db, files, Site(first, owner, True), Site(second, owner), member)
            print("PASS enabled, anonymous and read-only rejection, guest scope, fields and no file writes")
        with old(db, files) as first, new(db, files) as second:
            go, rust = Site(first, owner, True), Site(second, owner)
            for site in (go, rust):
                assert not enabled(site)
                project, _, _ = setup(site)
                routes(site, project, owner, 404)
            print("PASS disabled, four missing provider routes on both binaries")
            retained_rows = []
            for writer, peer, label in ((go, rust, ".81 -> Rust"), (rust, go, "Rust -> .81")):
                retained_rows.append(retained(db, files, writer, peer, rust, member))
                print("PASS", label, "attribution, stale ETag, revocation, snapshot, removal and restore")
            release(db, files, go, rust)
            print("PASS replacement, last history pin releases image and attribution")
        with old(db, files) as first:
            go = Site(first, owner, True)
            assert not enabled(go)
            for project, saved, data in retained_rows:
                check_credit(go, project)
                assert go.send(saved).content == data
            print("PASS .81 restart reads local attribution and exact historical files")


def fixture(target):
    # The test-only router injects Source before serving requests. No DNS,
    # transport override or client with production origins is involved.
    target = target.resolve(strict=True)
    folder = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    assert target.parent == folder and re.fullmatch(r"gate[0-9]+-test-bin", target.name)
    prefix = "drive::unsplash::tests::"
    cases = [prefix + test for test in ("metadata_and_proxy_budget",
                                        "exact_paths_only_and_streaming_budget",
                                        "routes_are_private_and_retain_version_media",
                                        "faults::provider_changes_and_rechecks")]
    with pg_database("18") as (ip, query), TemporaryDirectory() as work:
        files = Path(work) / "files"
        files.mkdir()
        with baseline(ip, files):
            assert query("SELECT count(*) FROM migration") == "169"
        query("CREATE DATABASE identity TEMPLATE synthetic")
        env = dict(LAB_PG=ip, ASTERING_TEST_WITNESS="1", TMPDIR=work, HOME=work,
                   DATABASE_URL=f"postgres://lab:{os.environ['LAB_PASSWORD']}@{ip}:5432/identity")
        run = sp.run([target, "--include-ignored", "--exact", "--show-output", "--test-threads", "1",
                      *cases], env=env, cwd=ROOT / "server", timeout=90, text=True,
                     stdout=sp.PIPE, stderr=sp.STDOUT)
        for line in run.stdout.splitlines():
            if line.startswith(("test result:", "test ", "thread ", "assertion ", "A3_HTTP ")):
                print(line[:200])
        run.check_returncode()
        assert all("test " + case + " ... ok" in run.stdout for case in cases)
        print("PASS simulated upstream only, four Rust tests, not ordinary-process vendor calls")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable assertions")
    parser = ArgumentParser()
    parser.add_argument("--fixture", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    if args.fixture:
        fixture(args.fixture)
    else:
        ordinary()
