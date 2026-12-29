"""Measure real Drive journeys on a private release backend and Chromium."""

import argparse
from contextlib import contextmanager
from hashlib import file_digest, sha256
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
import time
from uuid import uuid4

import requests

from postgres_versions import database
from restore import ROOT, candidate_binary, lab, verify_lab
from stop_live_work import interrupted, wait_for

MIB = 1024 * 1024
MAX_CORPUS = 240 * MIB


def browser_env():
    allowed = ("PATH", "HOME", "TMPDIR", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "LD_LIBRARY_PATH",
               "XDG_DATA_DIRS", "XDG_RUNTIME_DIR", "GIO_EXTRA_MODULES", "GST_PLUGIN_PATH_1_0",
               "__EGL_VENDOR_LIBRARY_DIRS", "LIBGL_DRIVERS_PATH", "LIBGL_ALWAYS_SOFTWARE", "EGL_PLATFORM")
    return {key: os.environ[key] for key in allowed if key in os.environ}


def prepare(work, sql, active, trash, foreign):
    art = work / "art"
    art.mkdir()
    subprocess.run(["node", ROOT / "tools/rewrite/drive/dense-samples.mjs"], cwd=ROOT / "web",
                   env=browser_env(), input=json.dumps({"art": str(art)}), text=True, timeout=60, check=True)
    photos = [(art / f"{n}.jpg").read_bytes() for n in range(23)]
    assert all(p.startswith(b"\xff\xd8") and 8_000 < len(p) < MIB for p in photos)
    files = work / "files"
    assert files.is_dir() and not any(files.iterdir())
    sample_text = b"synthetic release inventory log\n"
    size = 0
    images = 0
    for i in range(1, active + trash + foreign + 1):
        image = i % 5 in (0, 1) or i in (active, active + trash)
        images += image
        data = photos[i % 23] if image else sample_text
        size += len(data)
        assert size <= MAX_CORPUS
        (files / str(i)).write_bytes(data)
    samples = ", ".join(f"({n},{len(data)})" for n, data in enumerate(photos))
    count = active + trash + foreign
    sql(f"""WITH planned AS (
        SELECT i, CASE WHEN i>{active + trash} THEN 'other-account'
                 WHEN i={active} THEN 'scope-anchor'
                 ELSE '北站-'||lpad(i::text,5,'0') END AS parent,
          i%5 IN (0,1) OR i IN ({active},{active + trash}) AS image
        FROM generate_series(1,{count}) i)
        INSERT INTO files(id,name,mime,size,created,created_by_id)
        SELECT i, CASE WHEN i={active} THEN '用于关联的长中文文件名-'||repeat('合成',25)
                       ELSE '北站勘测-编号-'||lpad(i::text,5,'0') END ||
                   CASE WHEN image THEN '.jpg' ELSE '.txt' END,
          CASE WHEN image THEN 'image/jpeg' ELSE 'text/plain' END,
          CASE WHEN image THEN samples.n ELSE {len(sample_text)} END,
          '2026-01-01'::timestamp + i * interval '1 minute', u.id
        FROM planned JOIN (VALUES {samples}) samples(num,n) ON i%23=samples.num
        JOIN users u ON u.username=CASE WHEN parent='other-account' THEN 'visitor' ELSE 'mapper' END;
        SELECT setval('files_id_seq',{count});
        INSERT INTO drive_files(file_id,owner_id,category,pinned,trashed_at,revision)
        SELECT id,created_by_id, CASE WHEN id>{active + trash} THEN 'other-account'
                                     WHEN id%3=0 THEN '地形' ELSE '测区-'||lpad(id::text,5,'0') END,
              id <= {active} AND (id%100=0 OR id={active}),
              CASE WHEN id>{active} AND id<={active + trash} THEN '2026-07-01'::timestamp END,1
        FROM files;
        ANALYZE files;
        ANALYZE drive_files;""")
    assert int(sql("SELECT count(*) FROM files")) == count
    return files, {"active": active, "trash": trash, "foreign": foreign, "images": images,
                   "original_bytes": size, "art_sha256": sha256(b"".join(photos)).hexdigest()}


def config(ip, files):
    assert re.fullmatch(r"172\.(?:1[6-9]|2[0-9]|3[01])\.\d{1,3}\.\d{1,3}", ip)
    return {
        "DATABASE_URL": f"postgres://lab:{os.environ['LAB_PASSWORD']}@{ip}:5432/synthetic",
        "ASTERING_SERVICE_SECRET": os.environ["LAB_SECRET"],
        "ASTERING_SERVICE_PUBLICURL": lab["ORIGIN"] + "/",
        "ASTERING_FILES_BASEPATH": str(files),
    }


def cli(binary, env, *args, data=None):
    proc = subprocess.run([binary, *args], env=env, input=data, text=True, capture_output=True, timeout=40)
    assert proc.returncode == 0, ("isolated CLI", args[0], proc.returncode)
    return proc.stdout


@contextmanager
def backend(binary, env, web):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = f"127.0.0.1:{sock.getsockname()[1]}"
    site = "http://" + address
    environment = env | {
        "ASTERING_SERVICE_INTERFACE": address,
        "ASTERING_SERVICE_PUBLICURL": site + "/",
        "ASTERING_WEB_ROOT": str(web),
    }
    proc = subprocess.Popen([binary], env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        with requests.Session() as session:
            session.trust_env = False

            def ready():
                assert proc.poll() is None, ("isolated app startup", proc.returncode)
                try:
                    return session.get(site + "/ready", allow_redirects=False, timeout=.4).status_code == 200
                except requests.RequestException:
                    return False

            wait_for(ready, 12, "isolated release application did not become ready")
        yield site, proc
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=3)


def observe(sql, proc):
    assert proc.poll() is None
    current = Path(f"/proc/{proc.pid}")
    io = {key: int(value.strip()) for key, value in
          (line.split(":", 1) for line in (current / "io").read_text().splitlines())}
    memory = {key: int(value.split()[0]) for key, value in
              (line.split(":", 1) for line in (current / "status").read_text().splitlines())
              if key in {"VmRSS", "VmHWM", "Threads"}}
    memory["fds"] = len(list((current / "fd").iterdir()))
    db = json.loads(sql("""SELECT coalesce(json_object_agg(family, samples),'{}') FROM (
       SELECT family, json_build_object('calls',sum(calls),'rows',sum(rows),
         'buffer_hits',sum(shared_blks_hit),'buffer_reads',sum(shared_blks_read),
         'temp_reads',sum(temp_blks_read),'temp_writes',sum(temp_blks_written),
         'execution_ms',round(sum(total_exec_time)::numeric,3)) AS samples
       FROM (SELECT p.*, CASE
         WHEN query LIKE '%WITH inventory AS%' THEN 'inventory'
         WHEN lower(query) LIKE '%from drive_files%' THEN 'drive_queries'
         WHEN lower(query) LIKE '% from sessions %' THEN 'session_queries'
         WHEN query IN ('BEGIN','COMMIT','ROLLBACK') THEN 'transactions'
         ELSE 'other' END AS family
         FROM pg_stat_statements p
         WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
           AND query NOT LIKE '%pg_stat_statements%') samples GROUP BY family) totals;"""))
    return {"io": io, "process": memory, "sql": db}


def delta(first, final):
    sql = {}
    for name, entries in final["sql"].items():
        old = first["sql"].get(name, {})
        values = {key: round(value - old.get(key, 0), 3) for key, value in entries.items()}
        assert values["calls"] >= 0
        if values["calls"]:
            sql[name] = values
    return {"sql": sql, "process_before": first["process"], "process_after": final["process"],
            "io": {key: final["io"][key] - value for key, value in first["io"].items()}}


@contextmanager
def collector(sql, proc, output):
    token = uuid4().hex
    starts = {}
    rows = {}

    class Recorder(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            if self.headers.get("Authorization") != "Bearer " + token:
                return self.send_error(403)
            match = re.fullmatch(r"/(before|after)/([a-z0-9-]{1,60})", self.path)
            if not match:
                return self.send_error(404)
            verb, label = match.groups()
            try:
                if verb == "before":
                    assert not starts and label not in rows
                    starts[label] = observe(sql, proc)
                else:
                    assert label in starts
                    rows[label] = delta(starts.pop(label), observe(sql, proc))
                    output.write_text(json.dumps(rows, indent=2) + "\n")
                self.send_response(204)
                self.end_headers()
            except (AssertionError, OSError, subprocess.SubprocessError) as failure:
                print("collector", label, type(failure).__name__, flush=True)
                self.send_error(500)

    with HTTPServer(("127.0.0.1", 0), Recorder) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield {"port": server.server_port, "token": token}
        finally:
            server.shutdown()
            thread.join(5)
        assert not starts, ("unfinished stats phases", sorted(starts))


def client(site, name):
    with requests.Session() as session:
        session.trust_env = False
        login = session.post(site + "/api/v2/login", timeout=10,
                             json={"username": name, "password": os.environ["LAB_LOGIN"]})
        assert login.status_code == 200
        token = login.json()["token"]

    def request(path, *, body=None, code=200, validator=None):
        with requests.Session() as session:
            session.trust_env = False
            headers = {"Authorization": "Bearer " + token, "Origin": site}
            if validator is not None:
                headers["If-None-Match"] = validator
            reply = session.request("GET" if body is None else "POST", site + "/api/v2" + path,
                                    headers=headers,
                                    json=body, timeout=10)
            assert code is None or reply.status_code == code, (path, code, reply.status_code)
            return reply
    return request


def fixtures(site, files, count, foreign):
    owner, other = client(site, "mapper"), client(site, "visitor")
    assert owner("/drive/files").json()["total"] == count
    assert other("/drive/files").json()["total"] == foreign
    project = owner("/projects", body={"title": "Synthetic drive stress scope"}, code=201).json()["id"]
    task = owner(f"/projects/{project}/tasks", body={"title": "关联网盘样本"}, code=201).json()["id"]
    attached = owner(f"/drive/files/{count}/attach", body={"revision": 1, "task_id": task}).json()["id"]
    original = files / str(count)
    link = f"/tasks/{task}/attachments/{attached}"
    assert owner(link).content == original.read_bytes()
    assert other(link, code=None).status_code == 403
    assert other(f"/drive/files/{count}/download", code=None).status_code == 404
    return {"task": task, "attachment": attached, "original_sha256": sha256(original.read_bytes()).hexdigest()}


def advise_cold_originals(files, count, trash):
    ordered = [count, *range((count - 1) // 100 * 100, 0, -100)]
    ordered += list(range(count, max(0, count - 16), -1))
    ordered += list(range(count + trash, count + trash - 16, -1))
    selected = {i for i in ordered[:17] if i > 0} | set(ordered[-16:])
    for i in selected:
        with (files / str(i)).open("rb") as original:
            os.fsync(original.fileno())
            os.posix_fadvise(original.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)
    return len(selected)


def run(args, output, binary):
    count, trash, foreign = (137, 65, 17) if args.smoke else (6001, 601, 117)
    options = {"output": str(output), "widths": args.width or ([390] if args.smoke else [1366, 390, 320]),
               "smoke": args.smoke, "previewSets": args.preview_sets, "slow": args.slow}
    with database("18", statistics=True) as (ip, sql), TemporaryDirectory(dir=output.parent) as temp:
        work = Path(temp)
        files = work / "files"
        files.mkdir()
        env = config(ip, files)
        cli(binary, env, "migrate", "init")
        for username in ("mapper", "visitor"):
            cli(binary, env, "user", "create", "-u", username, "-e", username + "@example.test",
                "--password-stdin", data=os.environ["LAB_LOGIN"] + "\n")
        sql("CREATE EXTENSION pg_stat_statements")
        files, fixture = prepare(work, sql, count, trash, foreign)
        with backend(binary, env, args.web) as (site, proc):
            references = fixtures(site, files, count, foreign)
            fixture["file_cache_drop_advice"] = advise_cold_originals(files, count, trash)
            (output / "fixture.json").write_text(json.dumps(fixture, indent=2) + "\n")
            with collector(sql, proc, output / "backend.json") as monitor:
                options.update({"site": site, "auth": os.environ["LAB_LOGIN"], "monitor": monitor,
                                "counts": fixture, "references": references})
                subprocess.run(["node", ROOT / "web/tests/drive-scale-stress.mjs"], cwd=ROOT / "web",
                               env=browser_env(), input=json.dumps(options), text=True, check=True,
                               timeout=540 if args.slow else 330)
            latest = fixtures_after(site, count, references)
            if args.preview_sets:
                from drive_preview_sets import verify
                verify(client(site, "mapper"), client(site, "visitor"), count, trash, sql)
            if args.browser_cache:
                # Only small functional runs. Cold measurements must never
                # share a browser cache or SQL interval with these probes.
                from drive_preview_session import rejecting_proxy
                with rejecting_proxy() as proxy:
                    check = {"output": str(output), "site": site, "auth": os.environ["LAB_LOGIN"],
                             "proxy": proxy, "active": count}
                    browser = browser_env()
                    launcher = Path(os.environ["ASTERING_LAB_DIR"]) / "wk-browser"
                    if launcher.is_file():
                        browser["WEBKIT_EXECUTABLE"] = str(launcher)
                    subprocess.run(["node", ROOT / "web/tests/drive-preview-cache.mjs"], cwd=ROOT / "web",
                                   env=browser, input=json.dumps(check), text=True, check=True, timeout=132)
            (output / "after.json").write_text(json.dumps(latest, indent=2) + "\n")


def fixtures_after(site, count, refs):
    owner = client(site, "mapper")
    task, attached = refs["task"], refs["attachment"]
    assert owner("/drive/files").json()["total"] == count
    row = owner(f"/tasks/{task}/attachments/{attached}")
    assert sha256(row.content).hexdigest() == refs["original_sha256"]
    return refs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--web", type=Path, required=True)
    parser.add_argument("--smoke", action="store_true")
    parser.add_argument("--slow", action="store_true",
                        help="Throttle only this Chromium page to 768 Kbit/s with 180 ms latency.")
    parser.add_argument("--preview-sets", action="store_true", help="Require private preview groups and validate every part.")
    parser.add_argument("--browser-cache", action="store_true", help="Verify decoded groups and browser cache validation.")
    parser.add_argument("--width", type=int, action="append", choices=(320, 390, 1366))
    args = parser.parse_args()
    if args.browser_cache and not (args.smoke and args.preview_sets):
        parser.error("--browser-cache requires --smoke and --preview-sets")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    verify_lab()
    lab_dir = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    args.web = args.web.resolve(strict=True)
    manifest = args.web / ".vite/manifest.json"
    assert args.web.is_relative_to(lab_dir) and manifest.is_file()
    assert not any(path.is_symlink() for path in args.web.rglob("*"))
    output = args.output.resolve()
    assert output.is_relative_to(lab_dir) and re.fullmatch(r"drive-stress-[a-zA-Z0-9-]+", output.name)
    output.mkdir()
    binary = candidate_binary().resolve(strict=True)
    assert binary.is_relative_to(ROOT / "server/target")
    release = binary.parent.name.startswith("opt")
    assert release or (args.smoke and args.preview_sets and re.fullmatch(r"gate[0-9]+", binary.parent.name))
    versions = {"profile": binary.parent.name, "release": release, "smoke": args.smoke, "slow": args.slow}
    for key, path in (("backend", binary), ("manifest", manifest)):
        with path.open("rb") as source:
            versions[key] = file_digest(source, "sha256").hexdigest()
    versions.update({"profile": binary.parent.name, "web": args.web.name, "epoch": int(time.time())})
    (output / "artifacts.json").write_text(json.dumps(versions, indent=2) + "\n")
    status = 1
    try:
        run(args, output, binary)
        status = 0
    finally:
        (output / "checks.exit").write_text(f"{status}\n")
    print("PASS", "release Drive stress" if release else "debug preview smoke only", json.dumps(versions), flush=True)
    return status


if __name__ == "__main__":
    raise SystemExit(main())
