"""Rehearse the five receipt-protected creates through Nginx, .81 and the 358 ELF."""

import argparse
from contextlib import contextmanager, ExitStack
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess as sp
import tarfile
from tempfile import TemporaryDirectory
from uuid import uuid4

from bridge_cutover_proxy import Proxy
from distribution.package import MAX_BYTES, sha, verify
from legacy_creation_routes import created_ids, fixtures, ledgers, snapshot, verify_network
from restore import database, drive, lab, manifest, old, out, transfer
from traffic_http import config, sql

REVISION = "3fbcffdfa97301c765828bbb58cffb6629fe6a5b"
ARCHIVE_DIGEST = "2da519f4f81ebbf918b43962d42f39048dfdf8380e454598a0e1c10197d961c7"
ELF_DIGEST = "183df351ffc474e06a12c4b362f9ad6747f1c8e6407ac76253e0439fa14869bf"
LEGACY_IMAGE = "astering:v2.7.1-aster.81"
BASELINE = "sha256:b03e1f3d442ed669f1ccfe2e023c0c0b469fac1343ba5469e75c80b5f01a711c"
TOPICS = dict(single="/tasks/", bulk="/tasks/", notes="/notes/", compass="/compass/entries/",
              automation="/ai/automations/")
OPENAPI_CREATIONS = ("/projects/{project}/tasks", "/projects/{project}/tasks/bulk", "/notes",
                     "/compass/spaces/{space}/entries", "/ai/automations")
RECEIPTS = dict(task_creations="astering_task_creations", note_creations="astering_note_creations",
                compass_creations="astering_compass_creations")
SETTINGS = dict(SERVICE_ENABLEREGISTRATION="false", MAILER_ENABLED="false", WEBHOOKS_ENABLED="false",
                JOBS_AUTH_MAINTENANCE="0", JOBS_AUTOMATIONS="0", JOBS_MAIL="0",
                JOBS_NOTIFICATION_MAIL="0", JOBS_WEBHOOKS="0", JOBS_REMINDERS="0", JOBS_BARK="0",
                JOBS_TASK_EXPIRY="0", JOBS_ACCOUNT_EXPIRY="0", JOBS_ACCOUNT_WARNINGS="0",
                JOBS_OVERDUE="0", JOBS_PROJECT_VERSIONS="0", JOBS_EXPORT_EXPIRY="0")


def executable(source, work):
    assert source.is_file() and source.stat().st_size <= MAX_BYTES, "Expected the local 358 archive"
    archive = work / "runtime.tar.gz"
    shutil.copyfile(source, archive)
    record = verify(archive, REVISION, ARCHIVE_DIGEST)
    assert record["files"]["astering"]["sha256"] == ELF_DIGEST
    binary = work / "astering"
    with tarfile.open(archive, "r:gz") as runtime, binary.open("xb") as dest:
        with runtime.extractfile("astering") as member:
            shutil.copyfileobj(member, dest)
    with binary.open("rb") as elf:
        header = elf.read(20)
    assert header[:7] == b"\x7fELF\x02\x01\x01" and header[18:20] == b"\x3e\x00", "Expected Linux amd64 ELF"
    assert sha(binary) == ELF_DIGEST, "Extracted ELF does not match candidate 358"
    binary.chmod(0o500)
    return binary, record["version"]


class Runtime:
    def __init__(self, binary):
        self.binary = binary
        self.work = binary.parent

    def cli(self, db, files, operation, *, blocked=False):
        result = sp.run([self.binary, "migrate", operation], cwd=self.work,
                        env=config(db, files, **SETTINGS), capture_output=True, timeout=90)
        assert (result.returncode != 0) == blocked, ("migrate", operation, result.returncode)
        return result.stdout

    def status(self, db, files, revision):
        state = self.cli(db, files, "status").decode().strip()
        assert state == f"base=.81 revisions={revision}/12 action=status", ("Unexpected migration revision", state)

    def activity(self, db, files, revision, *, rollback=False):
        report = json.loads(self.cli(db, files, "activity"))
        assert report["format"] == 1 and report["observation_only"] is True and report["standby"] is False
        assert report["schema_revision"] == revision
        assert not any(report["connections"].values()), ("Database is not exclusive", report["connections"])
        assert not any(report["work"].values()), ("Unfinished synthetic work", report["work"])
        holds = report["rollback_holds"]
        assert bool(holds) == (revision > 0)
        if rollback:
            assert not any(holds.values()), ("Unprocessed rollback holds", holds)
        return holds

    def audit(self, db, files, revision):
        result = json.loads(self.cli(db, files, "audit"))
        assert result["clean"] is True and result["applied"] == revision
        assert len(result["rows"]) == 68 and result["sequences"] == 52
        return result

    def upgrade(self, db, files):
        self.status(db, files, 0)
        self.activity(db, files, 0)
        before = self.audit(db, files, 0)
        self.cli(db, files, "up")
        self.status(db, files, 12)
        assert {**before, "applied": 12} == self.audit(db, files, 12)

    @contextmanager
    def app(self, db, files):
        env = config(db, files, **SETTINGS)
        base = f"http://{env['ASTERING_SERVICE_INTERFACE']}/api"
        app = sp.Popen([self.binary], env=env, cwd=self.work,
                       stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        try:
            lab["wait_for_service"](base)
            assert app.poll() is None, "358 server did not start"
            yield base
        finally:
            if app.poll() is None:
                app.terminate()
                try:
                    app.wait(timeout=12)
                except sp.TimeoutExpired:
                    app.kill()
                    app.wait(timeout=5)
                    raise RuntimeError("358 did not finish its normal shutdown") from None
            assert app.returncode == 0, ("358 server exited", app.returncode)


def client(proxy, token=None):
    def call(path, *, body=None, raw=None, code=200, **extra):
        headers = {"Origin": lab["ORIGIN"], **extra}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if body is not None:
            assert raw is None
            raw = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        reply = proxy.request("GET" if raw is None else "POST", path, raw, headers)
        if code is not None:
            assert reply.status_code == code, (path, code, reply.status_code)
        return reply

    return call


def accounts(proxy):
    public = client(proxy)
    return tuple(register(public) for _ in range(2))


def register(public):
    name = f"bridge-{uuid4().hex[:12]}"
    credentials = dict(username=name, password=uuid4().hex)
    public("/register", body=dict(credentials, email=f"{name}@example.test"), code=201)
    return credentials


def login(proxy, account):
    token = client(proxy)("/login", body=account).json()["token"]
    return client(proxy, token)


def plan(title):
    return dict(title=title, prompt="Synthetic plan must remain disabled", kind="reminder", timezone="UTC",
                schedule=dict(kind="daily", time="09:00"), enabled=False, max_runtime_seconds=3600,
                notify_on_success=False, notify_on_failure=False)


def case_fixtures(owner):
    return dict(fixtures(owner), automation=("/ai/automations", "automation", 1, plan))


def response_ids(name, response):
    if name != "automation":
        return created_ids(name, response)
    result = response.json()["id"]
    assert type(result) is str and result
    return [result]


def current(db, owner):
    plans = owner("/ai/automations?per_page=50").json()
    assert plans["total"] == len(plans["items"])
    return dict(snapshot(db), automation=sorted(item["id"] for item in plans["items"]),
                notifications=int(sql(db, "SELECT count(*) FROM notifications")))


def created_set(db, owner, cases, epoch, *, receipts):
    before = current(db, owner)
    records, manifest = {}, {}
    for name, (path, table, count, make_body) in cases.items():
        title = f"Synthetic {epoch} {name}"
        body = make_body(title)
        key = str(uuid4()) if receipts else None
        headers = {"Idempotency-Key": key} if receipts else {}
        target = path + "/with-receipt" if receipts else path
        first = owner(target, body=body, code=201, **headers)
        assert first.upstream_status == "201"
        ids = response_ids(name, first)
        assert len(ids) == len(set(ids)) == count
        result = {"initial": 201, "ids": ids}
        if receipts:
            # The observer reads the 201 to witness the commit. The retrying client only retains the key and request.
            replay = owner(target, body=body, code=201, **headers)
            assert replay.upstream_status == "201" and response_ids(name, replay) == ids
            changed = owner(target, body=make_body(title + " changed"), code=409, **headers)
            assert changed.upstream_status == "409"
            result.update(retry=201, changed=409)
        records[name] = {"key": key, "body": body, "ids": ids}
        manifest[name] = result
        before[table] = sorted(before[table] + ids)
        if name == "compass":
            before["compass_revisions"] += 1
    assert current(db, owner) == before, "A five-path write caused an unexpected business change"
    return records, manifest


def read_records(owner, outsider, *epochs):
    for records in epochs:
        for name, record in records.items():
            ids, body = record["ids"], record["body"]
            expected = body["tasks"] if name == "bulk" else [body]
            for item, request in zip(ids, expected, strict=True):
                path = TOPICS[name] + str(item)
                result = owner(path).json()
                assert result["id"] == item and result["title"] == request["title"], (name, "read back")
                if name in {"notes", "compass"}:
                    assert result["content"] == request["content"], (name, "content changed")
                if name == "automation":
                    assert result["enabled"] is False
                    assert owner(path + "/runs").json()["total"] == 0
                assert outsider(path, code=None).status_code in (403, 404), (name, "outsider")


def upload(owner, task):
    content = drive["png"]()
    boundary = "bridge-" + uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"sample.png\"\r\n"
            "Content-Type: image/png\r\n\r\n").encode() + content + f"\r\n--{boundary}--\r\n".encode()
    answer = owner(f"/tasks/{task}/attachments", raw=body, code=201,
                   **{"Content-Type": f"multipart/form-data; boundary={boundary}"}).json()["success"]
    assert len(answer) == 1
    return f"/tasks/{task}/attachments/{answer[0]['id']}", content


def check_attachment(owner, outsider, attachment):
    path, content = attachment
    assert owner(path).content == content
    assert outsider(path, code=None).status_code in (403, 404)


def refuses(db, owner, cases, records):
    before = current(db, owner)
    evidence = {}
    for name, (path, *_data) in cases.items():
        record = records[name]
        headers = {"Idempotency-Key": record["key"]}
        guarded = owner(path, body=record["body"], code=409, **headers)
        assert guarded.upstream_status == "-" and guarded.headers.get_all("Cache-Control") == ["no-store"]
        assert guarded.json()["reason"] == "legacy_creation_receipt_unavailable"
        alias = owner(path + "/with-receipt", body=record["body"], code=None, **headers)
        assert alias.status_code in (404, 405) and alias.upstream_status == str(alias.status_code)
        evidence[name] = {"ordinary": guarded.status_code, "upstream": guarded.upstream_status,
                          "alias": alias.status_code, "alias_upstream": alias.upstream_status}
    assert current(db, owner) == before, "Legacy replay changed business data"
    return evidence


def negative_control(db, owner, cases):
    path, _, _, make_body = cases["single"]
    before = snapshot(db)
    body = make_body("Synthetic unguarded comparison")
    headers = {"Idempotency-Key": str(uuid4())}
    first = owner(path, body=body, code=201, **headers)
    second = owner(path, body=body, code=201, **headers)
    ids = [first.json()["id"], second.json()["id"]]
    assert first.upstream_status == second.upstream_status == "201" and ids[0] != ids[1]
    assert snapshot(db) == {**before, "tasks": sorted(before["tasks"] + ids)}
    return ids


def require_service(proxy, version, *, legacy):
    info = client(proxy)("/info").json()
    if legacy:
        assert info["version"].endswith("aster.81") and info.get("creation_receipt_paths") is not True
    else:
        assert info["version"].lstrip("v") == version.lstrip("v")
        for capability in ("creation_receipt_paths", "task_creation_receipts", "automation_creation_receipts"):
            assert info.get(capability) is True, ("Missing 358 capability", capability)
        operations = client(proxy)("/openapi.json").json()["paths"]
        for path in OPENAPI_CREATIONS:
            assert operations[path]["post"]["x-astering-receipt-path"] == path + "/with-receipt"


def rollback(runtime, source, source_files, target, target_files, work, evidence):
    expected = runtime.audit(source, source_files, 12)
    transfer(source, source_files, target, target_files, work / "latest.dump")
    assert runtime.audit(target, target_files, 12) == expected
    live = runtime.activity(target, target_files, 12)
    assert live == {name: {"task_creations": 2, "note_creations": 1, "compass_creations": 1}.get(name, 0)
                    for name in live} and RECEIPTS.keys() <= live.keys(), "Unexpected live rollback holds"
    frozen = manifest(target, target_files)
    runtime.cli(target, target_files, "rollback-additions", blocked=True)
    runtime.status(target, target_files, 12)
    assert frozen == manifest(target, target_files)
    assert runtime.activity(target, target_files, 12) == live
    evidence["live_rollback_refused"] = live
    # Advance only the three receipt clocks in the freshly restored, synthetic target. The original is unchanged.
    for table in RECEIPTS.values():
        sql(target, f"UPDATE public.{table} SET expires_at = statement_timestamp() - interval '1 minute'")
    runtime.activity(target, target_files, 12, rollback=True)
    runtime.cli(target, target_files, "rollback-additions")
    runtime.status(target, target_files, 0)
    runtime.activity(target, target_files, 0)
    assert runtime.audit(target, target_files, 0) == {**expected, "applied": 0}
    assert all(value is None for value in ledgers(target).values())
    assert frozen == manifest(source, source_files), "The latest source changed during the rollback exercise"


def run(archive, work, evidence):
    binary, version = executable(archive, work)
    verify_network()
    assert out("docker", "image", "inspect", "-f", "{{.Id}}", LEGACY_IMAGE) == BASELINE, "Wrong frozen .81 image"
    runtime = Runtime(binary)
    evidence["build"] = {"commit": REVISION, "archive_sha256": ARCHIVE_DIGEST, "elf_sha256": ELF_DIGEST,
                         "legacy_image_id": BASELINE}
    proxy_folder = work / "proxy"
    proxy_folder.mkdir()
    classic_files, returned_files = work / "a", work / "b"
    classic_files.mkdir()
    with ExitStack() as stack:
        source = stack.enter_context(database("a"))
        target = stack.enter_context(database("b"))
        proxy = stack.enter_context(Proxy(proxy_folder).running())
        with old(source, classic_files) as base, proxy.serving("legacy-control", base):
            require_service(proxy, version, legacy=True)
            primary, secondary = accounts(proxy)
            owner, outsider = login(proxy, primary), login(proxy, secondary)
            cases = case_fixtures(owner)
            evidence["unguarded_legacy_distinct_task_ids"] = negative_control(source, owner, cases)
            earlier, evidence["legacy_before"] = created_set(source, owner, cases, "old", receipts=False)
            read_records(owner, outsider, earlier)
        print("PASS .81 unguarded comparison and five ordinary creation paths", flush=True)
        runtime.upgrade(source, classic_files)
        with runtime.app(source, classic_files) as base, proxy.serving("rust", base):
            require_service(proxy, version, legacy=False)
            owner, outsider = login(proxy, primary), login(proxy, secondary)
            candidate, evidence["rust_before_rollback"] = created_set(source, owner, cases, "Rust", receipts=True)
            attachment = upload(owner, candidate["single"]["ids"][0])
            read_records(owner, outsider, earlier, candidate)
            check_attachment(owner, outsider, attachment)
        runtime.activity(source, classic_files, 12)
        rollback(runtime, source, classic_files, target, returned_files, work, evidence)
        print("PASS restored latest snapshot, refused rollback with active receipts, preserved the source", flush=True)
        with old(target, returned_files) as base, proxy.serving("legacy", base):
            require_service(proxy, version, legacy=True)
            owner, outsider = login(proxy, primary), login(proxy, secondary)
            evidence["legacy_guard"] = refuses(target, owner, cases, candidate)
            returned, evidence["legacy_after"] = created_set(target, owner, cases, "returned", receipts=False)
            read_records(owner, outsider, earlier, candidate, returned)
            check_attachment(owner, outsider, attachment)
        print("PASS real .81 rejected five keyed ordinary paths at Nginx and five aliases at the service", flush=True)
        runtime.upgrade(target, returned_files)
        with runtime.app(target, returned_files) as base, proxy.serving("rust", base):
            require_service(proxy, version, legacy=False)
            owner, outsider = login(proxy, primary), login(proxy, secondary)
            # Re-enable both the ordinary keyed endpoint and its receipt-only alias. Do not retry expired keys.
            path, _, _, make_body = cases["single"]
            body = make_body("Synthetic new key after upgrade")
            key = str(uuid4())
            before = current(target, owner)
            ordinary = owner(path, body=body, code=201, **{"Idempotency-Key": key})
            alias = owner(path + "/with-receipt", body=body, code=201, **{"Idempotency-Key": key})
            assert ordinary.upstream_status == alias.upstream_status == "201"
            added = response_ids("single", ordinary)
            assert added == response_ids("single", alias)
            assert current(target, owner) == {**before, "tasks": sorted(before["tasks"] + added)}
            evidence["rust_reopened_id"] = added[0]
            read_records(owner, outsider, earlier, candidate, returned)
            check_attachment(owner, outsider, attachment)
        runtime.activity(target, returned_files, 12)
        runtime.audit(target, returned_files, 12)
        assert sha(binary) == ELF_DIGEST
    print("PASS three writing phases read back with ACL and exact attachment bytes after re-upgrade", flush=True)


def terminate(_signal, _frame):
    raise SystemExit(143)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="358 Linux amd64 runtime tar.gz, not the outer ZIP")
    parser.add_argument("evidence", help="New directory name under ASTERING_LAB_DIR, e.g. bridge-cutover358a")
    args = parser.parse_args()
    if not re.fullmatch(r"bridge-cutover[a-z0-9][a-z0-9-]{0,40}", args.evidence):
        parser.error("Expected a bridge-cutover evidence directory name")
    if os.geteuid() != 0:
        parser.error("The lab's .81 file mount must be chowned to UID 1000")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    lab_root = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    output = lab_root / args.evidence
    output.mkdir()
    archive = args.archive.resolve(strict=True)
    report, status = {}, 1
    try:
        with TemporaryDirectory(prefix="a3-bridge-") as temporary:
            run(archive, Path(temporary), report)
        status = 0
    finally:
        (output / "summary.json").write_text(json.dumps(report, indent=2) + "\n")
        (output / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    main()
