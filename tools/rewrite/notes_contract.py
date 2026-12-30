"""Synthetic-only .81 and Rust notes checks, including a real backup restore.

Run via tools/rewrite/lab. No provider, external storage or actual audio is used.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

from archive_http import cli
from identity_contract import user, login
from record_contention import compete
from recovery_contract import request
from restore import created, database, dump, new, old, psql, restore, transfer, verify_lab
from traffic_http import candidate, sql


ARTICLE = "private-article-" + uuid4().hex
SPEECH = "private-voice-" + uuid4().hex
SECRET = uuid4().hex
SOURCE = "snapshot-" + uuid4().hex
WORK = "checkpoint-" + uuid4().hex
RESULT = "generated-" + uuid4().hex
PRIVATE = (SOURCE, SECRET, WORK)
SCHEMA = {"$schema": "urn:fixture"}
START = dict(source="article", connection_id="local")
APPLY = dict(expected_revision=1, mode="append")
TABLES = ("aster_notes", "aster_note_segments", "aster_note_organizations")


class Notes:
    def __init__(self, base, token, legacy=False):
        self.base = base
        self.token = token
        self.legacy = legacy

    def send(self, path, body=None, code=200, method=None):
        verb = method or ("GET" if body is None else "POST")
        reply = request(self.base, path, body, self.token, method=verb, code=code)
        assert "no-store" in reply.headers.get("Cache-Control", ""), (verb, path, reply.status_code)
        assert not any(value in reply.text for value in PRIVATE)
        if reply.status_code >= 400 and not (self.legacy and reply.status_code == 422):
            assert not any(value in reply.text for value in (ARTICLE, SPEECH, RESULT))
        return reply

    def __call__(self, *args, **kwargs):
        reply = self.send(*args, **kwargs)
        return reply.json() if reply.content and reply.status_code < 400 else {}

    def create(self, **fields):
        record = self("/notes", {"title": "记录", "content": ARTICLE, **fields}, 201)
        assert record["revision"] == 1
        return "/notes/" + str(record["id"])


def sentence(**fields):
    return {"text": SPEECH, "client_id": str(uuid4()), "start_ms": 40, "end_ms": 290, **fields}


def rows(db):
    # All rows are synthetic. Compare in memory without printing body, job or session data.
    return tuple(sql(db, f"SELECT row_to_json(t) FROM {name} t ORDER BY t.id") for name in TABLES)


def audit(db):
    path = Path(__file__).resolve().parents[2] / "server/crates/app/src/notes/audit.sql"
    assert db in created
    # Let psql select the audit query for the restored schema revision.
    output = subprocess.check_output([*psql, db, "-f", "-"], input=path.read_bytes())
    counters = [int(x) for x in output.split(b"|")]
    assert len(counters) == 9
    assert all(counters[i] == 0 for i in [1, 2, 5, 7])
    return counters


def restricted(host, token):
    project = request(host, "/projects", {"title": "Visitors"}, token, code=201).json()["id"]
    share = request(host, f"/projects/{project}/shares", dict(name="temporary", permission=1),
                    token, code=201).json()
    guest = request(host, "/shares/" + share["hash"] + "/auth", {}).json()["token"]
    expiry = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    key = request(host, "/tokens", dict(title="temporary", permissions={"other": ["avatar"]},
                  expires_at=expiry), token, code=201).json()["token"]
    return guest, key


def privacy(db, owner, other, path, jid, guest, key):
    org, seg = path + "/organization", path + "/segments"
    control = f"{org}/{jid}/control"
    apply = f"{org}/{jid}/apply"
    before = rows(db)
    for token, denied in [(None, 401), (guest, 403 if owner.legacy else 401), (key, 401),
                          (other.token, 404)]:
        client = Notes(owner.base, token, owner.legacy)
        client(path, code=denied)
        client(path, dict(title="forbidden", expected_revision=1), denied, "PUT")
        client(path + "?expected_revision=1", code=denied, method="DELETE")
        client(seg, code=denied)
        client(seg, sentence(), denied)
        client(seg + "/import", sentence(append_to_article=True), denied)
        client(org, code=denied)
        client(org, START, 400 if denied == 404 and owner.legacy else denied)
        client(control, dict(action="discard"), denied)
        client(apply, APPLY, denied)
        if denied != 404:
            for url, body in [("/notes", None), ("/notes", dict(title="forbidden")),
                              ("/notes/lookup", {}), ("/notes/live-connections", None)]:
                client(url, body, denied)
    for url, body in [("/notes", None), ("/notes/lookup", dict(q=ARTICLE))]:
        assert not other(url, body)["items"]
        listing = owner.send(url, body)
        assert not any(word in listing.text for word in (ARTICLE, SPEECH, RESULT))
        assert all(not {"content", "owner_id", "text"}.intersection(item)
                   for item in listing.json()["items"])
    assert rows(db) == before


def invalid_inputs(db, client, path):
    before = rows(db)
    seg, org = path + "/segments", path + "/organization"
    for extra in [dict(owner_id=900), dict(extra=1), dict(expected_revision=0), dict(id="x")]:
        body = dict(title="test", content=ARTICLE, **extra)
        client("/notes", body, 422)
        client(path, body, 422, "PUT")
    client(path, dict(title="test", expected_revision=None), 409, "PUT")
    for extra in [dict(owner_id=900), dict(extra=1), dict(note_id="x"), dict(timezone="Local"),
                  dict(timezone="Europe/Uzhhorod"), dict(start_ms="1"), dict(client_id=None)]:
        for route in [seg, seg + "/import"]:
            client(route, sentence(**extra), 422)
    for args in ["?after_id=bad", "?after_id=-1", "?latest=on", "?latest=TrUe", "?per_page=0"]:
        client(seg + args, code=422)
    for args in ["?after_id=", "?latest=1", "?latest=T", "?after_id=&per_page=&latest="]:
        client(seg + args)
    home = client("/notes")
    for args in ["?page=", "?per_page=", "?page=&per_page=", "?pinned="]:
        assert client("/notes" + args) == home
    for url in ["/notes/noid", "/notes/0", "/notes?page=bad", "/notes?per_page=0",
                "/notes?pinned=TRUE", "/notes/noid/organization"]:
        client(url, code=422)
    for filters in [dict(date_from=""), dict(time_field=""), dict(transcript_contains=""),
                    dict(time_field="no"), dict(day_part="night"), dict(q="a" * 241), dict(owner_id=1)]:
        client("/notes/lookup", filters, 422)
    client("/notes/lookup", dict(q=None, **SCHEMA))
    for payload in [{}, dict(connection_id=None), START, SCHEMA]:
        client(org, payload, 400)
    for extra in [dict(source="bad"), dict(source=""), dict(owner_id=1), dict(connection_id="x" * 81)]:
        client(org, extra, 422)
    client(org + "/bad/control", dict(action="cancel"), 422)
    client(org + "/123/control", dict(action="bad"), 422)
    client(org + "/123/control", dict(action="discard", **SCHEMA), 404)
    client(org + "/123/apply", dict(APPLY, mode="bad"), 422)
    client(org + "/123/apply", dict(APPLY, expected_revision=0), 422)
    client(org + "/123/apply", dict(APPLY, **SCHEMA), 409)
    assert rows(db) == before


def roundtrip(writer, reader):
    empty = writer("/notes", dict(title="blank", content=None, pinned=None, **SCHEMA), 201)
    path = "/notes/" + str(empty["id"])
    assert not empty.get("content") and not empty["pinned"]
    # A legacy SDK sends only the .81 schema to the strict Go decoder.
    if reader.legacy:
        assert empty['role'] == 'owner' and empty['shared'] is False
        for key in ('owner', 'last_editor', 'role', 'shared', 'collab_version', 'member_count'):
            empty.pop(key, None)
    edited = reader(path, dict(empty, expected_revision=1, revision=999, content=ARTICLE,
                               id=999, segment_count=500), method="PUT")
    assert edited["id"] == empty["id"] and edited["segment_count"] == 0
    assert edited["revision"] == 2 and writer(path)["content"] == ARTICLE
    row = reader(path + "/segments", sentence(note_id=999, timing_estimated=None,
                                               start_ms=None, end_ms=None), 201)
    assert row["note_id"] == empty["id"] and row["start_ms"] == row["end_ms"] == 0
    if writer.legacy:
        assert row['author']['username']
        assert reader(path + '/segments', row, 201)['id'] == row['id']
        row.pop('author')
    assert writer(path + "/segments", row, 201)["id"] == row["id"]
    assert writer(path)["segment_count"] == 1
    deletion = path + "?expected_revision="
    if not reader.legacy:
        reader(deletion, code=422, method="DELETE")
        reader(deletion + "2&expected_revision=1", code=422, method="DELETE")
        assert reader(path)["revision"] == 2
        deletion += "2"
    reader(deletion, code=204, method="DELETE")
    writer(path, code=404)


def timezone_lookup(db, uid, go, rust, path, captured):
    record = go(path + "/segments/import", captured, 201)["segment"]
    assert rust(path + "/segments/import", captured, 201)["segment"]["id"] == record["id"]
    window = dict(date_from="2026-03-08", date_until="2026-03-09", time_field="recorded",
                  transcript_contains=SPEECH)
    prior = sql(db, f"SELECT timezone FROM users WHERE id={uid}")
    assert prior.replace("/", "").replace("_", "").isalnum() or not prior
    for zone in ("Local", "Invalid/Zone", "Europe/Uzhhorod", "Europe/Uzhgorod", "Pacific/Apia"):
        sql(db, f"UPDATE users SET timezone='{zone}' WHERE id={uid}")
        for client in (go, rust):
            status = 500 if client.legacy and zone in ("Invalid/Zone", "Europe/Uzhhorod") else 200
            lookup = client("/notes/lookup", window, status)
            if status == 200:
                assert [item["matched_segment_id"] for item in lookup["items"]] == [record["id"]]
            if zone == "Pacific/Apia":
                client("/notes/lookup", dict(date_from="2011-12-30", date_until="2011-12-31"), 400)
        assert sql(db, f"SELECT timezone FROM users WHERE id={uid}") == zone
    sql(db, f"UPDATE users SET timezone='{prior}' WHERE id={uid}")


def configure(owner, label):
    remote = dict(id="local", kind="chat", name="Local", model="synthetic",
                  base_url="https://127.0.0.1:1/v1", api_key=SECRET)
    live = dict(id="live", kind="transcription", name=label, model="gpt-live-transcribe",
                base_url="wss://127.0.0.1:1/v1", protocol="openai-realtime", api_key=SECRET)
    reply = request(owner.base, "/ai/settings", dict(connections=[remote, live],
                    assistant="local", transcription="live"), owner.token)
    assert SECRET not in reply.text


def connections(client, label):
    items = client("/notes/live-connections")
    assert len(items) == 1
    row = items[0]
    assert set(row) == {"default", "endpoint", "id", "model", "name", "protocol", "sample_rate"}
    assert row["id"] == "live" and row["name"] == label and row["default"]
    return row


def separate_accounts(db, go, rust, visitor, path, jid, captured):
    one, two = [Notes(client.base, visitor, client.legacy) for client in (go, rust)]
    configure(one, "second-owner")
    other_path = two.create(content="independent")
    # A client ID identifies a sentence inside one note, never across owners.
    segment = dict(captured, text="second-voice", note_id=int(path.split("/")[-1]))
    row = one(other_path + "/segments/import", segment, 201)["segment"]
    assert row["note_id"] == int(other_path.split("/")[-1])
    assert two(other_path + "/segments")["items"][0]["text"] == "second-voice"
    assert rust(path + "/segments")["items"][0]["text"] == SPEECH
    before = rows(db)
    for client in (one, two):
        connections(client, "second-owner")
        client(path + "/organization", START, 404)
        # A foreign job on a caller-owned note must also be inaccessible.
        foreign = other_path + f"/organization/{jid}"
        client(foreign + "/control", dict(action="discard"), 404)
        client(foreign + "/apply", APPLY, 409)
        assert not client(other_path + "/organization").get("job")
    assert rows(db) == before


def activity(owner, org):
    job = owner(org)["job"]
    assert not {"owner_id", "session_id", "source_article", "work"}.intersection(job)
    return job


def failed(owner, org, jid, attempt):
    for _ in range(50):
        job = activity(owner, org)
        assert job["id"] == jid and job["attempt"] == attempt
        if job["status"] == "failed":
            assert job["error"] and not job.get("result")
            return
        assert job["status"] in ("queued", "running")
        time.sleep(.1)
    raise AssertionError("isolated request did not reach a terminal state")


def lifecycle(writer, reader, path):
    before = writer(path)
    org = path + "/organization"
    created = writer(org, START, 201)["job"]
    jid = created["id"]
    control = f"{org}/{jid}/control"
    failed(writer, org, jid, 1)
    assert activity(reader, org)["status"] == "failed"
    reader(f"{org}/{jid}/apply", APPLY, 409)
    assert reader(control, dict(action="retry"), 201)["job"]["attempt"] == 2
    failed(reader, org, jid, 2)
    assert writer(control, dict(action="cancel"), 201)["job"]["status"] == "failed"
    reader(control, dict(action="discard"), 201)
    assert not writer(org).get("job")
    assert writer(path) == before


def fixture(db, path, status="completed"):
    nid = int(path.split("/")[-1])
    result = RESULT if status == "completed" else ""
    size = len(SOURCE + WORK + result)
    return int(sql(db, f"""INSERT INTO aster_note_organizations(
        owner_id,note_id,session_id,connection_id,model,source,source_revision,source_end_id,
        source_article,source_bytes,storage_bytes,status,phase,attempt,result,error,work,created,updated)
        SELECT owner_id,id,'synthetic','local','synthetic','article',revision,0,
               '{SOURCE}',{len(SOURCE)},{size},'{status}','{status}',1,'{result}','','{WORK}',
               (clock_timestamp() AT TIME ZONE 'UTC'),(clock_timestamp() AT TIME ZONE 'UTC')
        FROM aster_notes WHERE id={nid} RETURNING id"""))


def in_flight(db, writer, observer, path):
    # Pause the real worker's final transition after a loopback refusal.
    # The committed state remains running. Prove the peer reads it while
    # the worker is still in-flight, without waiting on the worker's lock.
    org = path + "/organization"
    before = writer(path)
    sql(db, """CREATE FUNCTION slow_note_failure() RETURNS trigger AS $$
        BEGIN PERFORM pg_sleep(1.8); RETURN NEW; END $$ LANGUAGE plpgsql;
        CREATE TRIGGER slow_failure BEFORE UPDATE ON aster_note_organizations
        FOR EACH ROW WHEN (NEW.status='failed') EXECUTE FUNCTION slow_note_failure()""")

    def waiting():
        return sql(db, """SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
                      AND wait_event='PgSleep' AND query LIKE 'UPDATE aster_note_organizations%'""") == "1"

    try:
        jid = writer(org, START, 201)["job"]["id"]
        for _ in range(10):
            if waiting():
                break
            time.sleep(.04)
        else:
            raise AssertionError("worker did not enter the controlled transition")
        observed = activity(observer, org)
        assert observed["id"] == jid and observed["status"] == "running"
        assert waiting()
        failed(observer, org, jid, 1)
        assert writer(path) == before
        observer(f"{org}/{jid}/control", dict(action="discard"), 201)
    finally:
        sql(db, "DROP TRIGGER slow_failure ON aster_note_organizations; DROP FUNCTION slow_note_failure()")


def interrupted(db, writer, observer, path):
    org = path + "/organization"
    jid = fixture(db, path, "running")
    control = f"{org}/{jid}/control"
    job = activity(observer, org)
    if observer.legacy:
        assert job["status"] == "interrupted"
    else:
        assert job["status"] == "running"
        assert activity(writer, org) == job
        observer(org, START, 409)
        observer(control, dict(action="discard"), 409)
        assert activity(observer, org) == job
        sql(db, f"""UPDATE aster_note_organizations SET updated=
                  (clock_timestamp() AT TIME ZONE 'UTC')-interval '2 minutes' WHERE id={jid}""")
        job = activity(observer, org)
        assert job["status"] == "interrupted"
        assert activity(writer, org) == job
        assert sql(db, f"""SELECT (source_article='{SOURCE}' AND work='{WORK}' AND
            storage_bytes=octet_length(source_article||work||error))::int
            FROM aster_note_organizations WHERE id={jid}""") == "1"
    observer(control, dict(action="discard"), 201)
    jid = fixture(db, path, "queued")
    control = f"{org}/{jid}/control"
    assert observer(control, dict(action="cancel"), 201)["job"]["status"] == "cancelled"
    assert activity(writer, org)["status"] == "cancelled"
    writer(control, dict(action="discard"), 201)


@contextmanager
def abort_commit(db, operation, table):
    assert (operation, table) in {("INSERT", TABLES[1]), ("DELETE", TABLES[0]), ("UPDATE", TABLES[0])}
    sql(db, f"""CREATE FUNCTION stop_commit() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$ LANGUAGE plpgsql;
        CREATE CONSTRAINT TRIGGER rollback_check AFTER {operation} ON {table}
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stop_commit()""")
    try:
        yield
    finally:
        sql(db, f"DROP TRIGGER rollback_check ON {table}; DROP FUNCTION stop_commit()")


def rollback(db, writer, reader):
    path = writer.create()
    seg = path + "/segments/import"
    payload = sentence(append_to_article=True)
    before = rows(db)
    with abort_commit(db, "INSERT", TABLES[1]):
        writer(seg, payload, 500)
    assert rows(db) == before
    assert reader(seg, payload, 201)["segment"]["article_appended"]
    jid = fixture(db, path)
    before = rows(db)
    # A delete may win all four races below. Always exercise the other order
    # too: the reader just appended speech, but this writer still has v1.
    writer(path + "?expected_revision=1", code=409, method="DELETE")
    assert rows(db) == before
    kept = reader(path)
    assert kept["revision"] == 2 and kept["segment_count"] == 1
    assert kept["content"].count(SPEECH) == 1
    assert activity(reader, path + "/organization")["result"] == RESULT
    apply = path + f"/organization/{jid}/apply"
    with abort_commit(db, "UPDATE", TABLES[0]):
        writer(apply, dict(APPLY, expected_revision=2), 500)
    assert rows(db) == before
    with abort_commit(db, "DELETE", TABLES[0]):
        writer(path + "?expected_revision=2", code=500, method="DELETE")
    assert rows(db) == before
    assert activity(reader, path + "/organization")["result"] == RESULT
    reader(path + "?expected_revision=2", code=204, method="DELETE")
    writer(path, code=404)
    assert not sql(db, f"SELECT id FROM aster_note_organizations WHERE id={jid}")


def races(db, first, second):
    with ThreadPoolExecutor(max_workers=2) as pool:
        for _ in range(4):
            path = first.create()
            seg = path + "/segments/import"
            payload = sentence(append_to_article=True)
            a, b = compete(pool, lambda: first.send(seg, payload, None),
                           lambda: second.send(seg, dict(payload, text=SPEECH + "b"), None))
            assert sorted([a.status_code, b.status_code]) == [201, 409]
            saved = first(path)
            assert saved["revision"] == 2 and saved["segment_count"] == 1
            assert saved["content"].count(SPEECH) == 1
            jid = fixture(db, path)
            apply = path + f"/organization/{jid}/apply"
            edit = dict(APPLY, expected_revision=2)
            a, b = compete(pool, lambda: first.send(apply, edit, None),
                           lambda: second.send(apply, edit, None))
            assert sorted([a.status_code, b.status_code]) == [201, 409]
            note = second(path)
            assert note["content"] == saved["content"] + "\n\n" + RESULT
            assert note["revision"] == 3 and note["segment_count"] == 1

            path = second.create()
            seg = path + "/segments/import"
            a, b = compete(pool, lambda: first.send(seg, payload, 201),
                           lambda: second.send(path, dict(title="edit", content="updated",
                                                           expected_revision=1), None, "PUT"))
            note = first(path)
            assert a.json()["segment"]["article_appended"]
            assert b.status_code in (200, 409)
            assert note["revision"] == (3 if b.status_code == 200 else 2)
            assert note["content"].startswith("updated" if b.status_code == 200 else ARTICLE)
            assert note["content"].count(SPEECH) == 1 and note["segment_count"] == 1

            path = first.create()
            seg = path + "/segments/import"
            a, b = compete(pool, lambda: first.send(seg, payload, None),
                           lambda: second.send(path + "?expected_revision=1", code=None, method="DELETE"))
            assert (a.status_code, b.status_code) in [(201, 409), (404, 204)]
            if b.status_code == 204:
                first(path, code=404)
            else:
                assert first(path)["revision"] == 2 and second(path)["segment_count"] == 1
    assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"


def replay(db, copied, root, files, token, path, captured, jid):
    dest = root / "files-restored"
    original = rows(db)
    counts = audit(db)
    assert all(counts[i] > 0 for i in [0, 3, 4, 6, 8])
    transfer(db, files, copied, dest, root / "notes.dump")
    assert rows(copied) == original and audit(copied) == counts
    org = path + "/organization"
    apply = f"{org}/{jid}/apply"
    seg = path + "/segments/import"
    highest = int(sql(db, "SELECT max(id) FROM aster_notes"))
    with old(copied, dest) as host:
        rollback = Notes(host, token, True)
        connections(rollback, "from-rust")
        assert activity(rollback, org)["result"] == RESULT
        assert rollback(seg, captured, 201)["stats"]["segment_count"] == 1
        assert rows(copied) == original
        applied = rollback(apply, APPLY, 201)
        assert applied["revision"] == 2 and applied["content"].endswith(ARTICLE + "\n\n" + RESULT)
    with new(copied, dest) as host:
        upgraded = Notes(host, token)
        assert upgraded(path)["content"] == applied["content"]
        upgraded(apply, APPLY, 409)
        replaced = upgraded(apply, dict(mode="replace", expected_revision=2), 201)
        assert replaced["revision"] == 3 and replaced["content"] == RESULT
        assert upgraded(seg, captured, 201)["stats"]["article_revision"] == 3
        assert upgraded(path + "/segments")["items"][0]["text"] == SPEECH
        next_path = upgraded.create()
        assert int(next_path.split("/")[-1]) > highest
    with old(copied, dest) as host:
        rollback = Notes(host, token, True)
        assert rollback(next_path)["content"] == ARTICLE
        assert rollback(path)["content"] == RESULT
        assert rollback(path + "/segments")["items"][0]["text"] == SPEECH
        rollback(path + "?expected_revision=3", code=204, method="DELETE")
        rollback(path, code=404)
    final = audit(copied)
    assert final[0] == counts[0] and final[4] == counts[4] - 1
    assert final[6] == counts[6] - 1 and final[8] == counts[8] - len(SOURCE + WORK + RESULT)
    assert rows(db) == original
    print("PASS backup, all rows and encrypted files, .81 append, Rust replace, .81 replay and cascade")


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
        with old(db, files) as go_host, new(db, files, enable_registration=True) as host:
            uid, info = user(host)
            _, second = user(host)
            token, _ = login(go_host, info)
            visitor, _ = login(host, second)
            go, rust = Notes(go_host, token, True), Notes(host, token)
            path = go.create(content="前" * 220 + ARTICLE)
            captured = sentence(captured_at="2026-03-08T09:00:00.123Z", timezone="UTC")
            timezone_lookup(db, uid, go, rust, path, captured)
            print("PASS .81 and Rust capture retries, legacy timezones, invalid profile isolation and skipped day")
            jid = fixture(db, path)
            guest, key = restricted(host, token)
            for client in (go, rust):
                privacy(db, client, Notes(client.base, visitor, client.legacy), path, jid, guest, key)
            print("PASS all 14 anonymous, project guest and API key denials, other owner and checkpoint privacy")
            for client in (go, rust):
                invalid_inputs(db, client, path)
            print("PASS read-only fields, invalid ownership, malformed IDs, payloads, controls and paging")
            roundtrip(go, rust)
            roundtrip(rust, go)
            print("PASS bidirectional article and sentence roundtrip, revision checks and blank deletion guard")
            configure(go, "from-go")
            assert connections(go, "from-go") == connections(rust, "from-go")
            for client in (go, rust):
                assert not Notes(client.base, visitor, client.legacy)("/notes/live-connections")
            separate_accounts(db, go, rust, visitor, path, jid, captured)
            print("PASS encrypted files, live speech metadata and isolation of models, jobs and client IDs")
            work_path = rust.create()
            lifecycle(go, rust, work_path)
            lifecycle(rust, go, work_path)
            print("PASS .81 and Rust start, isolated failure, retry on peer, cancel and discard")
            interrupted(db, rust, go, work_path)
            with candidate(db, files) as service:
                peer = Notes(service + "/api", token)
                in_flight(db, rust, peer, work_path)
                interrupted(db, rust, peer, work_path)
                print("PASS real in-flight work, fresh and expired checkpoints and cancellation across processes")
                rollback(db, rust, peer)
                print("PASS deferred commit failure for transcript plus article, apply and delete, retry on peer")
                races(db, rust, peer)
                print("PASS 16 races across processes for UUID, result apply, edit, deletion and speech")
            configure(rust, "from-rust")
            connections(rust, "from-rust")
        with database("c") as copied:
            replay(db, copied, root, files, token, path, captured, jid)


if __name__ == "__main__":
    main()
