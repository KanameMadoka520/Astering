"""Verify graceful Rust shutdown while accepted OpenID and LDAP avatars wait."""

import argparse
from contextlib import contextmanager
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory
import time

import requests

from avatar_contract import png
from ldap_peer import directory
from oidc_tls import CALLBACK, DOMAIN, MOCK, REDIRECT, fixture, image, settings
from private_fixture import private_peer
from restore import ROOT, candidate_binary, database, dump, restore, verify_lab
from stop_live_work import elapsed_ms, exit_status, interrupted, sigterm, wait_for
from tasks_contention import observe
from traffic_http import config, sql

CASES = ("openid", "ldap", "openid-initials")
LOCK = 71554
HOLD = 0.45
PROVIDER = "/api/v2/user/settings/avatar/provider"


@contextmanager
def backend(db, files, binary, flags):
    env = config(db, files, **flags)
    address = env["ASTERING_SERVICE_INTERFACE"]
    assert re.fullmatch(r"127\.0\.0\.1:[1-9][0-9]{2,4}", address)
    site = "http://" + address
    with requests.Session() as session:
        session.trust_env = False
        child = subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL)
        try:
            def ready():
                assert child.poll() is None, ("isolated Rust startup", child.returncode)
                try:
                    return session.get(site + "/ready", timeout=.25,
                                       allow_redirects=False).status_code == 200
                except requests.RequestException:
                    return False

            wait_for(ready, 10, "isolated Rust readiness")
            yield site, session, child, int(address.split(":")[1])
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=3)


def api(backend, path, *, token=None, body=None, method=None):
    site, session, *_ = backend
    headers = {"Authorization": "Bearer " + token} if token else {}
    response = session.request(method or ("GET" if body is None else "POST"), site + path,
                               headers=headers, json=body, timeout=7, allow_redirects=False)
    assert response.status_code == 200, ("unexpected API status", response.status_code)
    return response


def signed_in(backend, route, proof):
    authorization = api(backend, route, body=proof)
    token = authorization.json()["token"]
    person = api(backend, "/api/v2/user", token=token).json()
    assert not person["is_admin"]
    uid = person["id"]
    assert type(uid) is int and uid > 0
    return token, uid, person["username"]


def oidc(backend, grant):
    return signed_in(backend, CALLBACK, {"code": grant, "redirect_url": REDIRECT})


def snapshot(query, session, files):
    _, uid, _ = session
    statement = f"""SELECT json_build_object(
        'provider', (SELECT avatar_provider FROM users WHERE id={uid}),
        'avatar_file_id', (SELECT coalesce(avatar_file_id,0) FROM users WHERE id={uid}),
        'personal_avatar_files', ARRAY(SELECT json_build_object(
            'id',f.id,'size',f.size,'mime',f.mime,'drive',d.file_id IS NOT NULL)
            FROM files f LEFT JOIN drive_files d ON d.file_id=f.id
            WHERE f.created_by_id={uid} AND f.name='avatar.png' ORDER BY f.id))"""
    data = json.loads(query(" ".join(statement.split())))
    data["disk_originals"] = {p.name: sha256(p.read_bytes()).hexdigest()
                              for p in sorted(files.iterdir()) if p.is_file() and p.name.isdecimal()}
    return data


def portrait(backend, account, expected):
    token, uid, username = account
    assert api(backend, "/api/v2/user", token=token).json()["id"] == uid
    assert api(backend, PROVIDER, token=token).json()["avatar_provider"] == expected
    response = api(backend, f"/api/v2/avatar/{username}?size=32", token=token)
    mime = response.headers["Content-Type"].split(";")[0]
    wanted = "image/svg+xml" if expected == "initials" else "image/png"
    assert mime == wanted, ("avatar response media type", mime, wanted)
    assert response.content.startswith(b"\x89PNG\r\n\x1a\n" if wanted == "image/png" else b"<svg")
    return {"content_type": mime, "sha256": sha256(response.content).hexdigest(),
            "size": len(response.content)}


def persisted(state, files, expected):
    assert state["provider"] == expected, ("avatar provider after restart", state["provider"], expected)
    (row,) = state["personal_avatar_files"]
    assert row["id"] == state["avatar_file_id"] and row["mime"] == "image/png" and row["drive"]
    identifier = str(row["id"])
    assert identifier in state["disk_originals"]
    payload = (files / identifier).read_bytes()
    assert payload.startswith(b"\x89PNG\r\n\x1a\n") and row["size"] == len(payload)
    return identifier


def signal_held(current, evidence):
    _, _, child, port = current
    since = sigterm(child, port)
    evidence["listener_closed_ms"] = elapsed_ms(since)
    time.sleep(HOLD)
    evidence["alive_while_held"] = child.poll() is None
    return since


def release(mode, value):
    next_mode = mode.with_name("next-mode")
    next_mode.write_text(value)
    next_mode.replace(mode)


def oidc_program():
    original = '            return self.send(Path("image").read_bytes(),True)'
    assert MOCK.count(original) == 1
    return MOCK.replace("HTTPServer", "ThreadingHTTPServer").replace(original, """\
            self.send(Path("image").read_bytes(),True)
            self.wfile.flush()
            print("portrait-released")
            return""")


def openid_case(db, work, binary, evidence, protect):
    files = work / "files"
    fix = fixture()
    documents = {"settings": json.dumps(fix).encode(), "image": image()}
    with private_peer(work, DOMAIN, oidc_program(), documents) as (address, events, mode):
        flags = settings(fix, work, address)
        with observe(db) as query:
            assert query("SELECT set_config('statement_timeout', '5s', false)") == "5s"
            with backend(db, files, binary, flags) as current:
                if protect:
                    owner = oidc(current, "start")
                    wait_for(lambda: snapshot(query, owner, files)["provider"] == "openid",
                             6, "first OpenID avatar not committed")
                    original = snapshot(query, owner, files)
                    original_id = persisted(original, files, "openid")
                    evidence["original"] = original
                    # The held refresh supplies a different picture.
                    (mode.parent / "image").write_bytes(png(101))
                counts = events().count("portrait"), events().count("portrait-released")
                release(mode, "hold")
                try:
                    account = oidc(current, "start")
                    wait_for(lambda: events().count("portrait") == counts[0] + 1,
                             5, "accepted OpenID avatar did not reach TLS provider")
                    if protect:
                        assert account[1:] == owner[1:]
                        changed = api(current, PROVIDER, token=account[0], method="PUT",
                                      body={"avatar_provider": "initials"})
                        assert changed.json()["avatar_provider"] == "initials"
                        evidence["manual_before_release"] = portrait(current, account, "initials")
                    queued = oidc(current, "parallel")
                    assert queued[1] != account[1]
                    evidence["accepted_accounts"] = 2
                    evidence["held"] = snapshot(query, account, files)
                    evidence["queued"] = snapshot(query, queued, files)
                    assert evidence["queued"]["avatar_file_id"] == 0
                    assert evidence["held"]["avatar_file_id"] == (int(original_id) if protect else 0)
                    before_signal = events()
                    assert before_signal.count("portrait") == counts[0] + 1
                    assert before_signal.count("portrait-released") == counts[1]
                    if not protect:
                        since = signal_held(current, evidence)
                finally:
                    release(mode, "normal")
                if protect:
                    # The second account is a barrier on the same queue.
                    wait_for(lambda: snapshot(query, queued, files)["provider"] == "openid",
                             6, "OpenID queue did not pass the held refresh")
                    since = sigterm(current[2], current[3])
                else:
                    evidence["released_ms"] = elapsed_ms(since)
                exit_status(current[2], since, evidence)

            evidence["peer_events_after_exit"] = events()
            assert "unexpected" not in evidence["peer_events_after_exit"]
            evidence["after_exit"] = snapshot(query, account, files)
            evidence["queued_after_exit"] = snapshot(query, queued, files)
            with backend(db, files, binary, flags) as restarted:
                evidence["after_restart"] = snapshot(query, account, files)
                evidence["queued_after_restart"] = snapshot(query, queued, files)
                assert evidence["after_exit"] == evidence["after_restart"]
                assert evidence["queued_after_exit"] == evidence["queued_after_restart"]
                prior = evidence["held"]["disk_originals"]
                if protect:
                    identifier = persisted(evidence["after_restart"], files, "initials")
                    assert identifier == original_id
                    assert evidence["after_restart"]["disk_originals"][identifier] == prior[identifier]
                    evidence["public_avatar"] = portrait(restarted, account, "initials")
                    assert evidence["public_avatar"] == evidence["manual_before_release"]
                else:
                    assert evidence["alive_while_held"], "OpenID avatar queue stopped before TLS release"
                    identifier = persisted(evidence["after_restart"], files, "openid")
                    evidence["public_avatar"] = portrait(restarted, account, "openid")
                second = persisted(evidence["queued_after_restart"], files, "openid")
                evidence["queued_public_avatar"] = portrait(restarted, queued, "openid")
                assert before_signal.count("portrait") + 1 == events().count("portrait")
                expected_blobs = ({second} if protect else {identifier, second})
                assert set(evidence["after_restart"]["disk_originals"]) == set(prior) | expected_blobs


def ldap_guard(db):
    sql(db, f"""CREATE FUNCTION stop_ldap_avatar_gate() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN PERFORM pg_advisory_xact_lock({LOCK},0); RETURN NEW; END $$;
      CREATE TRIGGER stop_ldap_avatar_gate BEFORE INSERT ON files
        FOR EACH ROW WHEN (NEW.name='avatar.png' AND NEW.mime='image/png')
        EXECUTE FUNCTION stop_ldap_avatar_gate()""")


def ldap_case(db, work, binary, evidence):
    files = work / "files"
    # Reuse the repository's small migration-test JPEG on the temporary LDAP server.
    jpeg = (ROOT / "compat/v81/pkg/modules/migration/testimage.jpg").read_bytes()
    assert jpeg.startswith(b"\xff\xd8") and len(jpeg) < 4096
    with directory(work, photo=jpeg) as (fixture_flags, credentials):
        flags = fixture_flags | {"AUTH_LDAP_CA_PEM": (work / "ca.crt").read_text()}
        with backend(db, files, binary, flags) as current, observe(db) as query:
            ldap_guard(db)
            assert query("SELECT set_config('statement_timeout', '5s', false)") == "5s"
            holder = int(query(f"SELECT pg_backend_pid() FROM pg_advisory_lock({LOCK},0)"))
            try:
                account = signed_in(current, "/api/v2/login", credentials)
                evidence["login_http"] = 200
                waiter = ("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database() "
                          "AND wait_event='advisory' AND lower(query) LIKE '%insert into files%' "
                          f"AND {holder}=ANY(pg_blocking_pids(pid)))")
                wait_for(lambda: query(waiter) == "t", 7, "LDAP avatar did not reach file metadata publication")
                evidence["held"] = snapshot(query, account, files)
                assert evidence["held"]["avatar_file_id"] == 0
                assert evidence["held"]["personal_avatar_files"] == []
                (stage,) = evidence["held"]["disk_originals"]
                assert (files / stage).read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
                assert query(waiter) == "t", "LDAP barrier lost before SIGTERM"
                since = signal_held(current, evidence)
            finally:
                assert query(f"SELECT pg_advisory_unlock({LOCK},0)") == "t"
            evidence["released_ms"] = elapsed_ms(since)
            exit_status(current[2], since, evidence)
            evidence["after_exit"] = snapshot(query, account, files)
            evidence["publication_still_waiting"] = query(waiter) == "t"
            assert not evidence["publication_still_waiting"]
        with backend(db, files, binary, flags) as restarted, observe(db) as query:
            evidence["after_restart"] = snapshot(query, account, files)
            assert evidence["after_exit"] == evidence["after_restart"]
            assert evidence["alive_while_held"], "LDAP avatar queue stopped before file publication"
            identifier = persisted(evidence["after_restart"], files, "ldap")
            assert identifier == stage and set(evidence["after_restart"]["disk_originals"]) == {identifier}
            assert evidence["after_restart"]["disk_originals"] == evidence["held"]["disk_originals"]
            evidence["public_avatar"] = portrait(restarted, account, "ldap")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--case", action="append", choices=CASES)
    args = parser.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    verify_lab()
    lab_dir = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    output = args.evidence.resolve()
    assert output.is_relative_to(lab_dir) and re.fullmatch(r"stop-directory-avatar-[a-zA-Z0-9-]+", output.name)
    binary = candidate_binary().resolve(strict=True)
    assert binary.is_relative_to(ROOT / "server/target") and binary.name == "astering"
    output.mkdir()
    with binary.open("rb") as source:
        (output / "profile.txt").write_text(f"{binary.parent.name} {file_digest(source, 'sha256').hexdigest()}\n")
    failed = False
    with TemporaryDirectory(dir=lab_dir) as temporary:
        root = Path(temporary)
        archive = root / "reference.dump"
        digest = dump("reference", archive)
        for index, case in enumerate(args.case or CASES):
            work = root / str(index)
            work.mkdir()
            files = work / "files"
            files.mkdir()
            evidence = {}
            status = 1
            print("START", case)
            try:
                with database("a") as db:
                    restore(db, archive, digest)
                    migrate = subprocess.run([binary, "migrate", "up"], env=config(db, files),
                                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                             timeout=30)
                    assert migrate.returncode == 0, ("isolated migration", migrate.returncode)
                    if case == "ldap":
                        ldap_case(db, work, binary, evidence)
                    else:
                        openid_case(db, work, binary, evidence, protect=case == "openid-initials")
                status = 0
            except (AssertionError, TimeoutError) as error:
                failed = True
                evidence["failure"] = str(error)
            finally:
                (output / f"{case}.json").write_text(json.dumps(evidence, indent=2) + "\n")
                (output / f"{case}.exit").write_text(f"{status}\n")
            print("FAIL" if status else "PASS", case, json.dumps(evidence))
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
