"""Verify comment writes and attachment references in a disposable .81 lab."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory
import time

import requests

from attachment_contention import hold_project, wait_for_pair
from restore import ROOT, created, database, dump, lab, new, old, psql, restore, verify_lab
from traffic_http import sql
from versions_contract import (PNG, SCHEMA, Site, apply, change, path_of, persisted,
                               register, save, setup)


class SequentialOld(Site):
    """Wait for .81's asynchronous clock update between unrelated checks."""
    def __init__(self, host, owner, db):
        super().__init__(host, owner, True)
        self.db = db

    def versions(self, task):
        result = sql(self.db, f"""SELECT t.xmin::text,p.xmin::text
            FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id={int(task)}""")
        return tuple(result.split("|"))

    def observe(self, path, body, method, send):
        parts = path.split("/")
        if method == "GET":
            return send()
        if len(parts) >= 4 and parts[1] == "tasks" and parts[3] in ("comments", "attachments"):
            task = int(parts[2])
        elif path.startswith("/drive/files/") and path.endswith("/attach"):
            task = int(body["task_id"])
        else:
            return send()
        before = self.versions(task)
        reply = send()
        if reply.status_code in (200, 201, 204):
            deadline = time.monotonic() + 5
            while True:
                task_tx, project_tx = self.versions(task)
                if task_tx == project_tx and task_tx not in before:
                    break
                assert time.monotonic() < deadline, ("missing .81 listener commit", path, method)
                time.sleep(.05)
        return reply

    def send(self, path, body=None, code=200, **options):
        method = options.get("method") or ("POST" if body is not None or options.get("files") else "GET")
        forward = super().send
        return self.observe(path, body, method, lambda: forward(path, body, code, **options))


def comment(site, task, text, actor=None):
    return site(task + "/comments", dict(comment=text), 201, actor=actor)


def edit(site, path, text, action, code=200, **options):
    payload = [change("comment", text)] if action == "PATCH" else dict(comment=text)
    return site.send(path, payload, code, method=action, **options)


def legacy(site, path, data, method, code):
    headers = {"Authorization": "Bearer " + site.owner.token, "Origin": lab["ORIGIN"]}
    with requests.Session() as session:
        session.trust_env = False
        def send():
            return session.request(method, site.host + "/v1" + path, headers=headers,
                                   json=data, timeout=12, allow_redirects=False)
        reply = site.observe(path, data, method, send) if isinstance(site, SequentialOld) else send()
    assert reply.status_code == code, (site.legacy, method, path, code, reply.status_code)
    return reply.json()


def schema(db, writer, peer, guest):
    root, task, _ = setup(writer)
    writer.grant(root, guest, 1)
    collection = task + "/comments"
    row = comment(writer, task, "v2")
    url = path_of(collection, row)
    existing = peer(url)
    assert existing["max_permission"] == 2 and row["author"]["id"] == writer.owner.uid
    before = persisted(db, root)
    for extra in [dict(task_id=int(task.split("/")[-1])), dict(author_id=guest.uid), dict(extra=True),
                  dict(author={"name": 6}), dict(author={"unlisted": 1}), dict(id="bad"),
                  dict(author={"username": ""}), dict(author={"username": "x" * 251}),
                  dict(author={"email": "invalid"}), dict(reactions={"ok": [{"username": ""}]}),
                  dict(created="bad"), dict(updated=[]), dict(reactions={"like": "untrusted"})]:
        for endpoint, method in ((url, "PUT"), (collection, "POST")):
            writer(endpoint, {"comment": "bad", **extra}, 422, method=method,
                   headers={"X-Legacy": "1", "X-Comment-Write": "v1"})
    writer(collection, existing, 422)
    writer(url, dict(existing, max_permission=4), 422, method="PUT")
    writer(url, existing, 403, method="PUT", actor=guest)
    writer(url, code=403, method="DELETE", actor=guest)
    assert persisted(db, root) == before
    echoed = writer(url, dict(existing, comment="edited"), method="PUT")
    assert echoed["id"] == row["id"] and peer(url)["comment"] == "edited"
    fake = dict(id=guest.uid, username="synthetic-wrong-author")
    payload = dict(comment="safe", author=fake, reactions={"ok": [fake]}, **SCHEMA)
    created = writer(collection, payload, 201)
    assert created["author"]["id"] == writer.owner.uid
    replacement = writer(url, payload, method="PUT")
    # .81 echoes supplied read-only fields on update. Neither generation
    # actually changes the author or adds a reaction to the stored comment.
    if writer.legacy:
        assert replacement["author"]["id"] == guest.uid
    else:
        assert not replacement["author"] and not replacement["reactions"]
    for entry in peer(collection)["items"]:
        assert entry["author"]["id"] == writer.owner.uid and not entry["reactions"]
    extended = dict(comment="v1", task_id=123, author_id=guest.uid, unknown=True)
    created = legacy(writer, collection, extended, "PUT", 201)
    point = path_of(collection, created)
    legacy(writer, point, dict(extended, comment="older", author=fake), "POST", 200)
    assert peer(point)["comment"] == "older" and peer(point)["author"]["id"] == writer.owner.uid
    peer(point, code=204, method="DELETE")
    writer(point, code=404)


def unsafe_sources(go, rust):
    _, task, _ = setup(go)
    invalid = ["", "file:///synthetic", "javascript:void(0)", "&#106;avascript:void(0)",
               "data:image/svg+xml,test", "blob:local", "ftp://else.invalid/image",
               "//guest@else.invalid/image", "https://guest@else.invalid/image",
               " https://else.invalid/image", "\u00a0https://else.invalid/image",
               "ht\ntps://else.invalid/image", "https://else.invalid\\image"]
    bad = "".join(f'<img src="{uri}" data-src="{uri}" onerror="forbidden" alt="说明{i}">'
                  for i, uri in enumerate(invalid))
    safe = ('<img data-src="https://else.invalid/image" src="#" title="标题" alt="外部">'
            '<img src="photos/old.png">')
    body = bad + safe
    row = comment(go, task, body)
    assert row["comment"] == body
    url = path_of(task + "/comments", row)
    # Reads do not silently rewrite old rows. All subsequent Rust writes use
    # the filter, including a PUT of the previous .81 text and JSON Patch.
    assert rust(url)["comment"] == body
    expected = "".join(f'<img alt="说明{i}">' for i in range(len(invalid))) + safe
    assert comment(rust, task, body)["comment"] == expected
    for method in ("PUT", "PATCH"):
        incoming = method + body
        assert edit(rust, url, incoming, method).json()["comment"] == method + expected
        assert go(url)["comment"] == method + expected
    rust(task, [change("description", body)], method="PATCH")
    assert go(task)["description"] == expected


@contextmanager
def abort_unlink(db, table="task_attachments"):
    assert table in ("task_attachments", "task_comments")
    sql(db, f"""CREATE FUNCTION fail_unlink() RETURNS trigger AS $$
                  BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$ LANGUAGE plpgsql;
               CREATE CONSTRAINT TRIGGER fail_unlink AFTER INSERT OR UPDATE OR DELETE ON {table}
               DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_unlink()""")
    try:
        yield
    finally:
        sql(db, f"DROP TRIGGER fail_unlink ON {table}; DROP FUNCTION fail_unlink()")


def references(db, files, writer, peer, reader):
    root, task, path = setup(writer)
    tid = int(task.split("/")[-1])
    other = "/tasks/" + str(writer.add(root + "/tasks", title="Separate"))
    writer.grant(root, reader, 0)
    fid, aid = writer.upload(files, tid)
    link = f"{task}/attachments/{aid}"
    target = "/api/v2" + link
    service = lab["ORIGIN"]
    foreign = "https://other.invalid" + target
    selected = (f'<img data-src="/api/v1{link}/preview?size=md" src="#">'
                f'<img src="{service}{target}">'
                f'<img data-src="{service.split(":", 1)[1]}{target}">'
                f'<img src="{link}">')
    guard = (f'<p>untouched {link}</p><img src="{foreign}">'
             f'<img data-src="{foreign}" src="{target}">'
             f'<img data-src="/api/v2{other}/attachments/{aid}">')
    text = guard + selected
    writer(task, [change("description", text), change("cover_image_attachment_id", aid)], method="PATCH")
    assert peer(task)["description"] == text
    row = comment(writer, task, text)
    url = path_of(task + "/comments", row)
    elsewhere = path_of(other + "/comments", comment(writer, other, selected))
    assert peer(elsewhere)["comment"] == selected
    v = path_of(path, writer(path, save()))
    image = v + f"/files/{fid}"
    entity = v + f"/entities/task/{tid}"
    for site in (writer, peer):
        saved = site(entity)["content"]["description"]
        assert saved.startswith(guard) and saved.count("/api/v2" + image) == 4
        assert site.send(image, actor=reader).content == PNG
        site(other + f"/attachments/{aid}", code=404)
        site(link, code=403, method="DELETE", actor=reader)
    etags = [(site, site.send(url).headers["ETag"]) for site in (writer, peer)]
    before = persisted(db, root)
    with abort_unlink(db):
        peer(link, code=500, method="DELETE")
    assert before == persisted(db, root)
    assert writer.send(link).content == PNG and (files / str(fid)).read_bytes() == PNG
    peer(link, code=204, method="DELETE")
    for site, etag in etags:
        assert site(task)["cover_image_attachment_id"] == 0 and site(task)["description"] == guard
        assert site(url)["comment"] == guard and site(elsewhere)["comment"] == selected
        reply = site.send(url, code=None, headers={"If-None-Match": etag})
        if site.legacy:
            assert reply.status_code in (200, 304)
        else:
            assert reply.status_code == 200 and reply.json()["comment"] == guard
        site(link, code=404)
        assert site.send(image, actor=reader).content == PNG
        assert site(entity)["content"]["description"].count("/api/v2" + image) == 4
    # Nothing here grants the reader access to the owner's personal Drive.
    peer(f"/drive/files/{fid}/download", code=404, actor=reader)
    assert peer.send(f"/drive/files/{fid}/download").content == PNG
    latest, retained = peer.upload(files, tid)
    inline = f'<img data-src="/api/v2{task}/attachments/{retained}" src="#">'
    comment(peer, task, "retained" + inline)
    shadow_file, shadow_id = peer.upload(files, tid)
    masked = f"/api/v2{task}/attachments/{shadow_id}"
    shadow = f'<img data-src="https://else.invalid{masked}" src="{masked}">'
    shadow_url = path_of(task + "/comments", comment(peer, task, shadow))
    plans = [site(v + "/preview") for site in (writer, peer)]
    for plan in plans:
        assert plan["can_restore"] and plan["preserved"]["comment_attachments"] == 1
    assert plans[0]["plan_hash"] == plans[1]["plan_hash"]
    receipt = peer(v + "/restore", apply(plans[0]))
    assert receipt["verified"]
    mapped = receipt["id_map"]["attachments"][str(aid)]
    assert mapped not in (aid, retained)
    # .81 substitutes the task and attachment independently for this mismatched
    # pair. Rust will only remap a pair that actually existed in the snapshot.
    prefix = guard
    if peer.legacy:
        prefix = guard.replace(f'data-src="/api/v2{other}/attachments/{aid}"',
                               f'src="/api/v2{other}/attachments/{mapped}"')
    for site in (writer, peer):
        current = site(task)
        assert current["cover_image_attachment_id"] == mapped
        assert current["description"].startswith(prefix)
        site(other + f"/attachments/{mapped}", code=404, actor=reader)
        assert current["description"].count(f"/api/v2{task}/attachments/{mapped}") == 4
        assert site(elsewhere)["comment"] == selected and site(url)["comment"] == guard
        for key in (retained, mapped):
            assert site.send(f"{task}/attachments/{key}", actor=reader).content == PNG
        # A local fallback hidden by an external data-src is not a live
        # comment attachment. Keep the comment and the original in Drive.
        site(f"{task}/attachments/{shadow_id}", code=404, actor=reader)
        assert site(shadow_url)["comment"] == shadow
        assert site.send(f"/drive/files/{shadow_file}/download").content == PNG
        assert site.send(image).content == PNG
    assert (files / str(latest)).read_bytes() == PNG
    return task, url, guard, image, mapped


def draft(db, files, writer, peer):
    root, task, _ = setup(writer)
    tid = int(task.split("/")[-1])
    _, removed = writer.upload(files, tid)
    _, kept = peer.upload(files, tid)
    lost = f"{task}/attachments/{removed}"
    image = f'<img src="/api/v1{lost}"><img data-src="/api/v2{lost}" src="#">'
    remain = (f'<p>still editing</p><img data-src="/api/v2{task}/attachments/{kept}">'
              f'<img src="https://else.invalid/api/v2{lost}">')
    text = image + remain
    uri = task + "/comments"
    point = path_of(uri, comment(writer, task, text))
    peer(lost, code=204, method="DELETE")
    before = persisted(db, root)
    for endpoint, method in [(uri, "POST"), (point, "PUT"), (point, "PATCH")]:
        for only in (image, f"<p>{image}</p>"):
            result = edit(writer, endpoint, only, method, code=None)
            if writer.legacy:
                assert result.status_code == (201 if method == "POST" else 200)
                assert result.json()["comment"] == ("" if only == image else "<p></p>")
            else:
                assert result.status_code == 422
                assert result.json()["detail"] == "comment_detached_images"
                assert persisted(db, root) == before
    for method in ("PUT", "PATCH"):
        response = edit(writer, point, method + text, method)
        assert response.json()["comment"] == method + remain
        assert peer(point)["comment"] == method + remain
    assert comment(writer, task, text)["comment"] == remain
    writer(task, [change("description", text)], method="PATCH")
    assert peer(task)["description"] == remain
    writer(task, [change("description", image)], method="PATCH")
    assert peer(task)["description"] == ""
    if not writer.legacy:
        rebased = writer(task)
        writer(task, dict(rebased, description=text), method="PUT")
        assert peer(task)["description"] == remain
        assert writer.send(f"{task}/attachments/{kept}").content == PNG


def race(db, files, writer, peer):
    root, task, _ = setup(writer)
    project = int(root.split("/")[-1])
    tid = int(task.split("/")[-1])
    control = writer.legacy and peer.legacy
    prepare = SequentialOld(writer.host, writer.owner, db) if writer.legacy else writer
    for route in ("comment", "description"):
        fid, attachment = prepare.upload(files, tid)
        link = f"{task}/attachments/{attachment}"
        image = f'<img data-src="/api/v2{link}" src="#">'
        draft = "fresh" + image
        if route == "comment":
            path = path_of(task + "/comments", comment(prepare, task, "before" + image))
        else:
            path = task
            writer(task, [change("description", "before" + image)], method="PATCH")
        before = deadlocks(db)
        with ThreadPoolExecutor(max_workers=2) as pool:
            with hold_project(db, project) as lock:
                jobs = [pool.submit(peer.send, link, method="DELETE", code=None),
                        pool.submit(writer.send, path, [change(route, draft)], method="PATCH", code=None)]
                wait_for_pair(db, lock, jobs)
            status = tuple(job.result().status_code for job in jobs)
        if control:
            print("OBSERVED .81 + .81", route, "unlink and edit", status)
        if control and status in ((204, 500), (500, 200)):
            # A foreground .81 writer can be the deadlock victim. Confirm
            # the database counter and the unsuccessful writer's rollback.
            deadline = time.monotonic() + 3
            while deadlocks(db) <= before:
                assert time.monotonic() < deadline, ("unexplained .81 failure", route, status)
                time.sleep(.05)
        else:
            assert status == (204, 200), (route, writer.legacy, peer.legacy, status)
        for site in (writer, peer):
            expected = "fresh" if status[1] == 200 else "before"
            if status[0] == 204:
                site(link, code=404)
            else:
                assert site.send(link).content == PNG
                expected += image
            assert site(path)[route] == expected
            assert site.send(f"/drive/files/{fid}/download").content == PNG


def historical_rows(db, files, go, rust):
    root, task, _ = setup(go)
    tid = int(task.split("/")[-1])
    fid, aid = go.upload(files, tid)
    link = f"{task}/attachments/{aid}"
    encoded = f'<img data-src="/&#x61;pi/v2{link}" src="#">'
    keep = (f'<a href="/api/v2{link}">text</a>'
            f'<img src="https://else.invalid/api/v2{link}">'
            f'<img src="/outside/../api/v2{link}">'
            f'<img src="/outside/%2e%2e/api/v2{link}">')
    raw = encoded + keep
    old_row = comment(go, task, raw)
    assert old_row["comment"] == raw
    # Replicate a synthetic legacy row to cross the 128-row unlink batch.
    sql(db, f"""INSERT INTO task_comments(author_id,comment,task_id,created,updated)
        SELECT author_id,comment,task_id,created,updated FROM task_comments
        CROSS JOIN generate_series(1,129) WHERE id={old_row["id"]} AND task_id={tid}""")
    rust(link, method="DELETE", code=204)
    assert sql(db, f"""SELECT count(*),count(DISTINCT comment) FROM task_comments
        WHERE task_id={tid}""") == "130|1"
    assert go(path_of(task + "/comments", old_row))["comment"] == keep
    assert go.send(f"/drive/files/{fid}/download").content == PNG


def duplicate(files, go, rust):
    _, task, _ = setup(go)
    tid = int(task.split("/")[-1])
    _, aid = go.upload(files, tid)
    path = f"/api/v2{task}/attachments/{aid}"
    outside = "https://else.invalid" + path
    text = f'<img data-src="{path}" src="#"><img src="{outside}">'
    go(task, [change("description", text)], method="PATCH")
    for site, peer in ((go, rust), (rust, go)):
        copied = site(task + "/duplicate", method="POST", code=201)["duplicated_task"]
        record, = copied["attachments"]
        new_task = "/tasks/" + str(copied["id"])
        replacement = f'/api/v2{new_task}/attachments/{record["id"]}'
        assert record["id"] != aid and replacement != path
        expected = text if site.legacy else text.replace(path, replacement, 1)
        assert copied["description"] == expected and peer(new_task)["description"] == expected
        blob = files / str(record["file"]["id"])
        assert blob.is_file() and not blob.is_symlink() and blob.read_bytes() == PNG
        if blob.stat().st_uid != 1000:
            os.chown(blob, 1000, 1000)
        assert peer.send(replacement.removeprefix("/api/v2")).content == PNG


def deadlocks(db):
    return int(sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()"))


def no_deadlocks(db, phase):
    observed = deadlocks(db)
    assert observed == 0, (phase, "database deadlocks", observed)


@contextmanager
def hold_task(db, task):
    """Reproduce .81's post-commit listener order, scoped to this temporary DB."""
    assert db in created and type(task) is int and task > 0
    with sp.Popen([*psql, db], stdin=sp.PIPE, stdout=sp.PIPE, text=True) as pg:
        try:
            pg.stdin.write(f"""BEGIN;
                SET LOCAL statement_timeout='7s';
                SET LOCAL idle_in_transaction_session_timeout='12s';
                UPDATE tasks SET updated=clock_timestamp() WHERE id={task} RETURNING pg_backend_pid();
            """)
            pg.stdin.flush()
            pid = int(pg.stdout.readline())
            assert pid > 0
            yield pg, pid
        finally:
            pg.stdin.close()
            assert pg.wait(timeout=10) == 0


def wait_first(db, lock, job):
    deadline = time.monotonic() + 5
    query = f"""SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
                AND wait_event_type='Lock' AND {lock}=ANY(pg_blocking_pids(pid))"""
    while sql(db, query) != "1":
        assert time.monotonic() < deadline and not job.done(), "writer did not reach project lock"
        time.sleep(.025)


def lock_probe(db, rust, editor):
    destination = rust.add("/projects", title="Separate scope")
    for mode, status in (("commit", 201), ("revoke", 403), ("move", 409), ("delete", 404), ("busy", 409)):
        root, task, _ = setup(rust)
        project, tid = int(root.split("/")[-1]), int(task.split("/")[-1])
        rust.grant(root, editor, 1)
        path = task + "/comments"
        payload = dict(comment="single write")
        before = persisted(db, root)
        with ThreadPoolExecutor(max_workers=2) as pool, hold_task(db, tid) as (pg, pid):
            if mode == "busy":
                start = time.monotonic()
                reply = rust.send(path, payload, status, actor=editor)
                assert time.monotonic() - start < 5
                assert "SQL" not in reply.text and reply.json()["status"] == status
                assert before == persisted(db, root)
            else:
                # The HTTP writer queues for the project first. Our held task
                # then requests the project in the opposite order, as in .81.
                with hold_project(db, project) as lock:
                    job = pool.submit(rust.send, path, payload, status, actor=editor)
                    wait_first(db, lock, job)
                    pg.stdin.write(f"""UPDATE projects SET updated=clock_timestamp() WHERE id={project}
                                       RETURNING pg_backend_pid();\n""")
                    pg.stdin.flush()
                    listener = pool.submit(pg.stdout.readline)
                    wait_for_pair(db, lock, [job, listener])
                assert int(listener.result(timeout=5)) == pid
                if mode == "revoke":
                    pg.stdin.write(f"DELETE FROM users_projects WHERE project_id={project} AND user_id={editor.uid};\n")
                elif mode == "move":
                    pg.stdin.write(f"UPDATE tasks SET project_id={destination} WHERE id={tid};\n")
                elif mode == "delete":
                    pg.stdin.write(f"UPDATE tasks SET deleted_at=clock_timestamp() WHERE id={tid};\n")
                pg.stdin.write("COMMIT;\n")
                pg.stdin.flush()
                reply = job.result()
        count = sql(db, f"SELECT count(*) FROM task_comments WHERE task_id={tid}")
        assert int(count) == int(status == 201)
        if status == 201:
            assert reply.json()["author"]["id"] == editor.uid and rust(path)["total"] == 1
        no_deadlocks(db, mode)


def clocks(db, site, reader):
    root, task, _ = setup(site)
    tid = int(task.split("/")[-1])
    pid = int(root.split("/")[-1])
    site.grant(root, reader, 0)
    outbox = "astering_webhook_outbox"
    if not site.legacy:
        # Only a Rust capture process is running. No worker or receiver.
        sql(db, f"""INSERT INTO webhooks(project_id,user_id,created_by_id,events,target_url,created,updated)
            VALUES ({pid},0,{site.owner.uid},to_json(ARRAY['task.updated','project.updated',
                'task.comment.created','task.comment.edited','task.comment.deleted',
                'task.attachment.created','task.attachment.deleted']),
                'https://127.0.0.1:1/lab',now(),now())""")

    def clock():
        return tuple(map(int, sql(db, f"""SELECT t.xmin::text,p.xmin::text,
            (extract(epoch from t.updated)*1000000)::bigint,(extract(epoch from p.updated)*1000000)::bigint
            FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id={tid}""").split("|")))

    def expect(*events):
        if site.legacy:
            return
        pending = sql(db, f"""SELECT event_name,payload#>>'{{data,doer,id}}',payload#>>'{{data,task,id}}'
                           FROM {outbox} WHERE project_id={pid} ORDER BY id""").splitlines()
        assert pending == [f"{event}|{site.owner.uid}|{tid}" for event in events], pending
        sql(db, f"DELETE FROM {outbox} WHERE project_id={pid}")

    def changed(write, *events):
        before = clock()
        reads = {path: site.send(path) for path in (root, task)}
        tags = {}
        for path, reply in reads.items():
            if site.legacy and path == root:
                assert "ETag" not in reply.headers
                continue
            tags[path] = {"If-None-Match": reply.headers["ETag"]}
            site.send(path, code=304, headers=tags[path])
        # .81 XORM timestamps have whole-second precision. Move to the
        # next second before asserting a changed ETag on the old service.
        if site.legacy:
            delay = max(before[2:]) // 1_000_000 + 1.05 - time.time()
            if delay > 0:
                time.sleep(min(delay, 1.1))
        result = write()
        deadline = time.monotonic() + 4
        while True:
            t, p, a, b = clock()
            if t == p and t not in before[:2] and a > before[2] and b > before[3]:
                break
            assert site.legacy and time.monotonic() < deadline, events
            time.sleep(.075)
        for path, original in reads.items():
            now = site.send(path, code=200, headers=tags.get(path))
            assert now.json()["updated"] != original.json()["updated"]
        expect(*events)
        return result

    comments = task + "/comments"
    row = changed(lambda: comment(site, task, "before"), "task.comment.created")
    point = path_of(comments, row)
    changed(lambda: edit(site, point, "after", "PUT"), "task.comment.edited")
    before = clock()
    edit(site, point, "forbidden", "PUT", code=403, actor=reader)
    if not site.legacy:
        with abort_unlink(db, "task_comments"):
            site(comments, dict(comment="rejected"), 500)
            edit(site, point, "rejected", "PUT", code=500)
            site(point, code=500, method="DELETE")
    assert clock() == before and site(point)["comment"] == "after" and site(comments)["total"] == 1
    expect()
    changed(lambda: site(point, method="DELETE", code=204), "task.comment.deleted")
    upload = site("/drive/files", files={"file": ("sample.png", PNG)})
    attach = f'/drive/files/{upload["file_id"]}/attach'
    payload = dict(task_id=tid, revision=upload["revision"])
    row = changed(lambda: site(attach, payload), "task.attachment.created")
    before = clock()
    site(attach, payload, 409)
    payload["revision"] += 1
    assert site(attach, payload)["id"] == row["id"] and clock() == before
    expect()
    link = path_of(task + "/attachments", row)
    text = f'<p>body</p><img data-src="/api/v2{link}" src="#">'
    point = path_of(comments, changed(lambda: comment(site, task, text), "task.comment.created"))
    old = site.send(point)
    before = clock()
    if not site.legacy:
        with abort_unlink(db):
            site(link, method="DELETE", code=500)
        assert clock() == before and site(point)["comment"] == text
        expect()
    changed(lambda: site(link, method="DELETE", code=204), "task.attachment.deleted")
    assert site(point)["comment"] == "<p>body</p>"
    if not site.legacy:
        fresh = site.send(point, headers={"If-None-Match": old.headers["ETag"]})
        assert fresh.json()["updated"] != old.json()["updated"]
    # One request, one relation event per accepted file. A subsequent true
    # edit proves that the project/task maintenance did not disable capture.
    collection = task + "/attachments"
    batch = [("files", ("1.png", PNG, "image/png"))]
    if not site.legacy:
        batch.append(("files", ("2.png", PNG, "image/png")))
    uploaded = changed(lambda: site(collection, files=batch, code=201),
                       *(["task.attachment.created"] * len(batch)))
    assert len(uploaded["success"]) == len(batch)
    if not site.legacy:
        site(task, [change("title", "actual edit")], method="PATCH")
        expect("task.updated")
        sql(db, f"DELETE FROM webhooks WHERE project_id={pid}")


def main():
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg, files = root / "base", root / "files"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files.mkdir()
        archive = []
        with old(db, files) as first, new(db, files, enable_registration=True) as second:
            owner, guest = [register(second, first) for _ in range(2)]
            go, rust = SequentialOld(first, owner, db), Site(second, owner)
            unsafe_sources(go, rust)
            print("PASS old text retained, invalid sources and events filtered on Rust writes, alt preserved")
            clocks(db, Site(first, owner, True), guest)
            print("PASS .81 comment and attachment listener timestamps, conditional reads and no-op attach")
            historical_rows(db, files, go, rust)
            duplicate(files, go, rust)
            no_deadlocks(db, "sequential write and copy")
            print("PASS encoded legacy paths, 130-comment deletion, local and external copy references")
            for writer, peer, label in ((go, rust, ".81 -> Rust"), (rust, go, "Rust -> .81")):
                schema(db, writer, peer, guest)
                no_deadlocks(db, label + " schema")
                print("PASS", label, "comment authority, read-only shape, v1 extensions and v2 rejection")
                archive.append(references(db, files, writer, peer, guest))
                no_deadlocks(db, label + " references")
                print("PASS", label, "cover, originals, comments, other tasks, rollback and history")
                draft(db, files, writer, peer)
                no_deadlocks(db, label + " draft")
                print("PASS", label, "stale drafts, live references and empty comment safeguards")
            # The actual contention tests must never wait for the listener
            # between the competing calls. Keep the cumulative counter intact.
            go = Site(first, owner, True)
            lock_probe(db, rust, guest)
            print("PASS task then project listener, one insert, revocation, move, deletion, bounded conflict")
            with new(db, files) as third:
                race(db, files, rust, Site(third, owner))
            no_deadlocks(db, "Rust + Rust")
            print("PASS Rust + Rust concurrent unlink vs edit, no deadlocks")
            for writer, peer, label in ((go, rust, ".81 -> Rust"), (rust, go, "Rust -> .81")):
                race(db, files, writer, peer)
                no_deadlocks(db, label + " race")
                print("PASS", label, "overlapping unlink with comment and description edits, no deadlocks")
            # Run the old-only control last. The .81 asynchronous timestamp
            # listener can deadlock with another .81 writer after HTTP success.
            race(db, files, go, go)
            baseline = deadlocks(db)
            print("OBSERVED .81 + .81 concurrent unlink vs edit, database deadlocks:", baseline)
        with old(db, files) as first:
            rollback = Site(first, owner, True)
            for task, url, guard, image, mapped in archive:
                assert rollback(url)["comment"] == guard
                assert rollback.send(image, actor=guest).content == PNG
                assert rollback.send(f"{task}/attachments/{mapped}", actor=guest).content == PNG
        assert db in created
        migration = ROOT / "server/migrations/0003_webhooks.up.sql"
        sp.run([*psql, db, "-1"], input=migration.read_bytes(), check=True)
        with new(db, files, hook_mode="capture") as second:
            clocks(db, Site(second, owner), guest)
            print("PASS transactional task and project timestamps, conditional reads, exact events and rollback")
        audit = sql(db, (ROOT / "server/crates/app/src/versions/audit.sql").read_text())
        rows = list(map(int, audit.split("|")))
        assert rows[0] == 6 and not any(rows[1:7] + rows[9:])
        assert deadlocks(db) == baseline
        print("PASS rollback restart and six version manifests, attachment references and receipts")


if __name__ == "__main__":
    main()
