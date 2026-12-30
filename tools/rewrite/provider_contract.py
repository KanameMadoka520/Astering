"""Link the production library in a separate loopback-only host, then restart
the unmodified CLI and .81 on the same files and database. These are separate
evidence classes. This executable is never part of a production installation.
"""

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlsplit, parse_qs

import requests
from observe import Observer, digest
from providers.catalogue_peer import serve
from record_contention import compete
from restore import ROOT, database, dump, restore, old, verify_lab
from roundtrip import clients
from traffic_http import BIN, candidate, config, sql

HOST = BIN.with_name("contract_host")
PHOTO = "/backgrounds/unsplash"
PROVIDERS = ("microsoft-todo", "todoist", "trello")
HEAD = "X-Astering-Background-ETag"
JPG = ROOT / "compat/v81/pkg/modules/migration/testimage.jpg"


def settings():
    opts = dict(
        BACKGROUNDS_PROVIDERS_UNSPLASH_ENABLED="true",
        BACKGROUNDS_PROVIDERS_UNSPLASH_ACCESSTOKEN="synthetic-only",
        BACKGROUNDS_PROVIDERS_UNSPLASH_APPLICATIONID="integration-lab",
    )
    for source in PROVIDERS:
        k = "MIGRATION_" + source.upper().replace("-", "") + "_"
        opts[k + "ENABLE"] = "true"
        if source == "trello":
            opts[k + "KEY"] = "synthetic-only"
        else:
            opts[k + "CLIENTID"] = "lab-client"
            opts[k + "CLIENTSECRET"] = "synthetic-only"
    return opts


@contextmanager
def host(db, files, port, web=None):
    env = config(db, files, **settings())
    base = "http://" + env["ASTERING_SERVICE_INTERFACE"]
    if web is not None:
        env.update(ASTERING_WEB_ROOT=str(web), ASTERING_SERVICE_PUBLICURL=base + "/")
    with sp.Popen([HOST, str(port)], env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL) as proc:
        try:
            with requests.Session() as session:
                session.trust_env = False
                for _ in range(120):
                    if proc.poll() is not None:
                        raise RuntimeError("The contract host rejected the lab configuration")
                    try:
                        health = session.get(base + "/health", timeout=1, allow_redirects=False)
                        health.raise_for_status()
                        break
                    except requests.ConnectionError:
                        time.sleep(0.075)
                else:
                    raise TimeoutError("The contract host did not become ready")
            yield base
        finally:
            proc.terminate()
            proc.wait(timeout=12)
        assert proc.returncode == 0


class Calls:
    def __init__(self, base):
        self.base = base + "/api/v2"
        self.matcher = Observer(None)
        self.seen = defaultdict(set)
        self.api, self.owner, self.peer = clients(base + "/api", ("mapper", "reader"))
        self.anon = requests.Session()
        self.anon.trust_env = False

    def close(self):
        for session in (self.anon, self.peer, self.owner):
            session.close()

    def __call__(self, method, path, code, actor=None, body=None, headers=None):
        session = actor if actor is not None else self.owner
        res = session.request(
            method, self.base + path, json=body, headers=headers, timeout=12, allow_redirects=False
        )
        key = self.matcher.match(method, urlsplit(res.request.url).path)
        assert key and res.status_code == code, (method, key, res.status_code, code)
        assert b"synthetic-only" not in res.content and b"lab-access-" not in res.content
        self.seen[key].add(code)
        return res


def photo_flow(call, db, peer):
    project = call.api("/projects", dict(title="测绘区背景"), status=201)
    path = f"/projects/{project['id']}"
    choice = path + "/backgrounds/unsplash"
    body = dict(id="PX_1", url="https://example.invalid/ignore", info={"author": "ignore"})
    search = PHOTO + "/search"
    photo = PHOTO + "/images/PX_1"
    for endpoint in (search, photo, photo + "/thumb"):
        call("GET", endpoint, 401, call.anon)
    call("PUT", choice, 401, call.anon, body)
    call("PUT", choice, 403, call.peer, body)
    call("PUT", choice, 412, body=body, headers={"If-Match": '"stale"'})
    assert not peer.events
    a = call("GET", search, 200)
    assert a.json()["items"][0]["info"]["author"] == "astro"
    assert call("GET", search, 200).json() == a.json() and len(peer.events) == 1
    peer.mode = "busy"
    call("GET", search + "?q=海岸", 503)
    peer.mode = "ready"
    result = call("GET", search + "?q=海岸&page=1", 200)
    assert result.headers["X-Astering-Has-Next"] == "1"
    for endpoint in (photo, photo + "/thumb"):
        raw = call("GET", endpoint, 200)
        assert raw.content == peer.jpeg and raw.headers["Content-Type"] == "image/jpg"
        assert raw.headers["Cache-Control"] == "private, no-cache"
        assert {"authorization", "cookie"} <= {
            v.strip().lower() for v in raw.headers["Vary"].split(",")
        }, raw.headers["Vary"]
        assert (
            call("GET", endpoint, 304, headers={"If-None-Match": raw.headers["etag"]}).content
            == b""
        )
    call("GET", PHOTO + "/images/missing", 404)
    for mode in ("redirect", "corrupt"):
        peer.mode = mode
        call("GET", photo, 502)
    etag = call("GET", path, 200).headers[HEAD]
    for mode in ("reject", "corrupt"):
        peer.mode = mode
        call("PUT", choice, 502, body=body, headers={"If-Match": etag})
        assert sql(db, "SELECT count(*) FROM files") == "0"
        assert sql(db, "SELECT count(*) FROM unsplash_photos") == "0"
    peer.mode = "ready"
    saved = call("PUT", choice, 200, body=body, headers={"If-Match": etag})
    assert saved.headers[HEAD] != etag
    assert saved.json()["background_information"]["author"] == "astro"
    call("PUT", choice, 412, body=body, headers={"If-Match": etag})
    assert sql(db, "SELECT count(*) FROM files") == "1"
    assert sql(db, "SELECT count(*) FROM unsplash_photos") == "1"
    assert call("GET", path + "/background", 200).content == peer.jpeg
    call("GET", path + "/background", 403, call.peer)
    assert Counter(entry[2] for entry in peer.events)["photos/PX_1/download"] == 2
    print(
        "PASS signed catalogue, original, thumb, stale update, redirect, damaged media and delivery receipt"
    )
    return path


def parameter(url, name):
    return parse_qs(urlsplit(url).query)[name][0]


def exchange(call, source, peer, broken=False):
    route = "/migration/" + source
    result = call.api(route + "/auth")
    url = result["url"]
    if source == "trello":
        state = parameter(parameter(url, "return_url"), "state")
    else:
        peer.challenge[source] = parameter(url, "code_challenge")
        state = parameter(url, "state")
    ticket = {"state": state, "code": "lab-code"}
    migrate = route + "/migrate"
    before = sum(1 for _, host, _ in peer.events if not host.endswith(".unsplash.com"))
    call("POST", migrate, 401, call.anon, ticket)
    call("POST", migrate, 400, call.peer, ticket)
    peer.mode = "invalid-page" if broken else "ready"
    with requests.Session() as sibling, ThreadPoolExecutor(2) as pool:
        sibling.trust_env = False
        sibling.headers["Authorization"] = call.owner.headers["Authorization"]

        def post(client):
            return client.post(call.base + migrate, json=ticket, timeout=12, allow_redirects=False)

        a, b = compete(pool, lambda: post(call.owner), lambda: post(sibling))
        assert sorted([a.status_code, b.status_code]) == [200, 400], (
            source,
            a.status_code,
            b.status_code,
        )
        key = call.matcher.match("POST", urlsplit(a.request.url).path)
        assert key and key == call.matcher.match("POST", urlsplit(b.request.url).path)
        call.seen[key].update((a.status_code, b.status_code))
    call("POST", migrate, 400, body=ticket)
    for _ in range(200):
        row = call.api(route + "/status")
        assert row["id"] > 0 and "lab-access-" not in str(row) and "synthetic-only" not in str(row)
        if row["finished_at"] != "0001-01-01T00:00:00Z":
            assert row["error_kind"] == ("reported" if broken else ""), (source, row["error_kind"])
            break
        time.sleep(0.05)
    else:
        raise TimeoutError("Import worker")
    assert call.api(route + "/status", who=call.peer)["id"] == 0
    count = sum(1 for _, host, _ in peer.events if not host.endswith(".unsplash.com")) - before
    assert count == (3 if broken else 6 if source == "trello" else 4), (source, count)
    print(
        "PASS",
        source,
        "invalid continuation discarded" if broken else "one exchange for two requests",
        count,
    )
    return row["id"]


def graph(db):
    rows = sql(
        db,
        """SELECT p.id,t.id,t.title,t.done FROM projects p JOIN tasks t ON t.project_id=p.id
             WHERE p.title IN ('研磨排期','成像现场','站点复核') ORDER BY t.title""",
    ).splitlines()
    result = [tuple(line.split("|")) for line in rows]
    assert len(result) == 4 and len({p for p, _, _, _ in result}) == 3
    assert {t: v for _, _, t, v in result} == {
        "标定仪器": "f",
        "封存备件": "t",
        "核对色温": "f",
        "运送镜片": "f",
    }
    return result


def reread(api, db, expected, path):
    req, user, other = clients(api, ("mapper", "reader"))
    assert graph(db) == expected
    for p, t, title, done in expected:
        data = req("/tasks/" + t)
        assert (
            data["project_id"] == int(p)
            and data["title"] == title
            and data["done"] == (done == "t")
        )
        req("/tasks/" + t, who=other, status=(403, 404))
    assert user.get(api + "/v2" + path + "/background", timeout=10).content == JPG.read_bytes()
    req(path + "/background", who=other, status=(403, 404))
    user.close()
    other.close()


def main(observer=None):
    os.umask(0o077)
    verify_lab()
    assert HOST.is_file() and not HOST.is_symlink() and BIN.is_file()
    print("Library host", digest(HOST), "Standard CLI", digest(BIN))
    with TemporaryDirectory() as work, database("a") as db:
        root = Path(work)
        pg, files = root / "archive", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        with serve(JPG.read_bytes()) as (peer, port), host(db, files, port) as base:
            if observer is not None:
                observer.embedded_port = urlsplit(base).port
            call = Calls(base)
            try:
                path = photo_flow(call, db, peer)
                before = sql(db, "SELECT count(*) FROM projects")
                exchange(call, PROVIDERS[0], peer, True)
                assert sql(db, "SELECT count(*) FROM projects") == before
                ids = [exchange(call, source, peer) for source in PROVIDERS]
                assert ids == sorted(set(ids))
                expected = graph(db)
                for index in (65, 66, 67, 115, 122, 125, 167):
                    key = f"SDK-{index:03d}"
                    assert {200, 401} <= call.seen[key]
                    print("EMBEDDED", key, *sorted(call.seen[key]))
            finally:
                call.close()
                if observer is not None:
                    observer.embedded_port = None
        with candidate(db, files) as base:
            reread(base + "/api", db, expected, path)
            print("PASS unmodified CLI after shutdown, no upstream configured")
        with old(db, files, background_probe=True) as base:
            reread(base, db, expected, path)
            print("PASS .81 reads same four private tasks and exact background after rollback")


if __name__ == "__main__":
    main()
