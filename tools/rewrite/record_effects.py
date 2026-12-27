"""SDK 103 and 367–369 on disposable .81 data. No external delivery."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, ExitStack
from pathlib import Path
import argparse
import os
import time
from tempfile import TemporaryDirectory

from record_contention import compete
from restore import ROOT, database, dump, old, restore, verify_lab
from roundtrip import clients
from traffic_http import Peer, candidate, realtime, request, sql

NAMES = ("mapper", "reader", "editor", "visitor")
CONTROL = "proof"
EMOJI = "🌘"
DELETE = "/delete"


@contextmanager
def servers(legacy):
    with database("a" if legacy else "b") as db, TemporaryDirectory() as work, ExitStack() as stack:
        folder = Path(work)
        pg = folder / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        files = folder / "files"
        files.mkdir()
        if legacy:
            host = stack.enter_context(old(db, files))
            peer = host
        else:
            for name in ("0003_webhooks", "0004_realtime", "0005_notification_mail"):
                sql(db, (ROOT / f"server/migrations/{name}.up.sql").read_text())
            options = {"WEBHOOKS_CAPTURE": "1", "NOTIFICATION_MAIL_CAPTURE": "1"}
            host, peer = [stack.enter_context(candidate(db, files, **options)) + "/api" for _ in range(2)]
        yield Suite(db, host, peer, legacy)


class Suite:
    def __init__(self, db, host, peer, legacy):
        self.db, self.host, self.peer, self.legacy = db, host, peer, legacy
        _, *sessions = clients(host)
        self.tokens = {name: session.headers["Authorization"].split()[1]
                       for name, session in zip(NAMES, sessions, strict=True)}
        for session in sessions:
            session.close()
        self.old_duplicates = 0
        self.uid = {name: self.get("/user", name).json()["id"] for name in NAMES}
        self.pid = self.create("/projects", {"title": "Shared"})
        self.project = f"/projects/{self.pid}"
        for name, level in (("reader", 0), ("editor", 1)):
            self.get(self.project + "/users", data={"username": name, "permission": level}, code=201)
        share = self.get(self.project + "/shares", data={"permission": 1}, code=201).json()
        self.tokens["link"] = realtime["exchange"](host, share)
        self.task = self.create(self.project + "/tasks", {"title": "Main"})
        self.path = f"/tasks/{self.task}"
        self.comment = self.create(self.path + "/comments", {"comment": "Proof"})
        self.item = f"{self.path}/comments/{self.comment}"
        self.paths = [self.path + "/reactions", f"/comments/{self.comment}/reactions"]
        self.tag = self.create("/labels", {"title": "Selected"})
        self.label = f"/labels/{self.tag}"
        self.get(self.path + "/labels", data={"label_id": self.tag}, code=201)

    def get(self, path, actor="mapper", code=200, *, version=2, method=None, data=None, peer=False):
        return request(self.peer if peer else self.host, f"/v{version}" + path, code,
                       token=self.tokens[actor] if actor is not None else None, method=method, data=data)

    def create(self, path, data, actor="mapper"):
        value = self.get(path, actor, 201, data=data).json()["id"]
        assert type(value) is int and value > 0
        return value

    def sql(self, stmt):
        return sql(self.db, stmt)

    def setup(self):
        # The editor can attach the visible label to a third project that
        # the label's creator has never been able to read.
        self.projects = [self.pid]
        self.tasks = [(self.task, "reader")]
        for actor in ("mapper", "editor"):
            pid = self.create("/projects", {"title": "Independent"}, actor)
            tid = self.create(f"/projects/{pid}/tasks", {"title": "Separate"}, actor)
            self.get(f"/tasks/{tid}/labels", actor, 201, data={"label_id": self.tag})
            self.projects.append(pid)
            self.tasks.append((tid, actor))
        self.get(f"/tasks/{self.tasks[-1][0]}", code=403)
        self.spare = self.create("/labels", {"title": "Keep"})
        self.get(self.path + "/labels", data={"label_id": self.spare}, code=201)
        self.loose = self.create("/labels", {"title": "Unattached"})
        self.get(f"/subscriptions/project/{self.pid}", "reader", 201, method="POST")
        if not self.legacy:
            # Capture only. No HTTP, mail or webhook delivery jobs run.
            self.sql(f"""INSERT INTO webhooks(project_id,user_id,created_by_id,events,target_url,created,updated)
                SELECT p,0,{self.uid['mapper']},to_json(ARRAY['task.created','task.updated',
                    'task.comment.created','task.comment.edited','project.updated']),
                    'https://127.0.0.1:1/lab',now(),now() FROM unnest(ARRAY[{self.pids}]) AS k(p)""")

    @property
    def pids(self):
        return ",".join(map(str, self.projects))

    def observe(self):
        # xmin also detects an UPDATE in the same second as the previous one.
        tasks = ",".join(str(t) for t, _ in self.tasks)
        tables = [
            ("projects", "id,updated", f"id IN ({self.pids})"),
            ("tasks", "id,updated", f"id IN ({tasks})"),
            ("task_comments", "id,updated", f"id={self.comment}"),
            ("notifications", "id,notifiable_id,name", f"project_id IN ({self.pids})"),
            ("task_unread_statuses", "task_id,user_id", f"task_id IN ({tasks})"),
            ("subscriptions", "id,user_id", f"(entity_type=2 AND entity_id IN ({self.pids})) OR "
                                              f"(entity_type=3 AND entity_id IN ({tasks}))"),
        ]
        if not self.legacy:
            tables.extend([("astering_webhook_outbox", "id,event_name", "true"),
                           ("astering_notification_outbox", "id,notification_id", "true")])
        return self.sql(" UNION ALL ".join(
            f"SELECT '{table}',array_agg(row(xmin::text,{cols}) ORDER BY {cols})::text "
            f"FROM {table} WHERE {condition}" for table, cols, condition in tables) + " ORDER BY 1")

    def labels(self):
        def counts():
            return self.sql(f"""SELECT (SELECT count(*) FROM labels WHERE id={self.tag}),
                (SELECT count(*) FROM label_tasks WHERE label_id={self.tag}),
                (SELECT count(*) FROM labels WHERE id={self.loose}),
                (SELECT count(*) FROM label_tasks WHERE label_id={self.spare})""")

        for actor in ("link", "reader", "editor"):
            assert self.get(self.label, actor).json()["id"] == self.tag
            self.get(self.label, actor, 403, method="DELETE")
        self.get(self.label, "visitor", 403, method="DELETE")
        self.get(self.label, None, 401, method="DELETE")
        self.get(f"/labels/{self.loose}", "editor", 403, method="DELETE")
        assert counts() == "1|3|1|1"
        assert not self.get(self.label, code=204, method="DELETE").content
        assert counts() == "0|0|1|1"
        for tid, actor in self.tasks:
            tags = {t["id"] for t in self.get(f"/tasks/{tid}/labels", actor).json()["items"]}
            assert tags == ({self.spare} if tid == self.task else set())
        assert self.get(self.label, code=404, method="DELETE").json()["code"] == 8002
        self.get(self.label, "link", 403)
        self.get(f"/tasks/{self.tasks[-1][0]}", code=403)
        self.get(f"/labels/{self.loose}", code=204, method="DELETE")
        assert counts() == "0|0|0|1"
        print("PASS SDK-103 three projects, one private from label owner, guest/reader/editor/anonymous "
              "denials, retained unrelated association, unattached and repeated delete")

    def check_reactions(self, path, expected):
        for version in (1, 2):
            reply = self.get(path + "?per_page=2&page=2", "reader", version=version)
            payload = reply.json()
            if version == 1:
                assert int(reply.headers["X-Pagination-Result-Count"]) == len(expected)
                assert int(reply.headers["X-Pagination-Total-Pages"]) == (len(expected) + 1) // 2
            if not expected:
                assert payload == (None if version == 1 else {})
                continue
            assert set(payload) == set(expected)
            for value, names in expected.items():
                authors = payload[value]
                assert sorted(a["username"] for a in authors) == sorted(names)
                for author in authors:
                    assert set(author) == {"id", "username", "name", "created", "updated"}
                    assert author["id"] == self.uid[author["username"]]
        for actor in ("link", "editor"):
            assert self.get(path, actor).json() == (payload or {})

    def access(self, path):
        data = {"value": EMOJI}
        for actor, code in ((None, 401), ("reader", 403), ("link", 403), ("visitor", 403)):
            if actor in (None, "visitor"):
                self.get(path, actor, code)
            for suffix in ("", DELETE):
                self.get(path + suffix, actor, code, data=data)
            for suffix, method in (("", "PUT"), (DELETE, "POST")):
                self.get(path + suffix, actor, code, version=1, method=method, data=data)

    def delete(self, path, data, actor="mapper", version=2, peer=False):
        result = self.get(path + DELETE, actor, method="POST", version=version, data=data, peer=peer)
        if version == 1:
            assert result.content, "v1 POST reaction removal lost its response message"
            assert result.json() == {"message": "Successfully deleted."}
        else:
            assert not result.content

    def lifecycle(self, path):
        self.check_reactions(path, {})
        data = {"value": EMOJI}
        first = self.get(path, code=201, data=data).json()
        assert set(first) == {"value", "user", "created"} and first["user"] is None
        assert first["value"] == EMOJI and not first["created"].startswith("0001-")
        repeat = self.get(path, code=201, version=1, method="PUT", data=data).json()
        assert repeat["created"] == "0001-01-01T00:00:00Z"
        self.access(path)
        self.get(path, "editor", 201, version=1, method="PUT", data=data)
        self.check_reactions(path, {EMOJI: ("editor", "mapper")})
        other = self.paths[1 - self.paths.index(path)]
        self.check_reactions(other, {})
        self.delete(path, data, version=1)
        self.delete(path, data, version=1)
        self.delete(path, data)
        self.check_reactions(path, {EMOJI: ("editor",)})
        if path == self.paths[1]:
            comments = self.get(self.path + "/comments", "reader", version=1).json()
            assert [r["id"] for r in comments] == [self.comment]
            assert [u["username"] for u in comments[0]["reactions"][EMOJI]] == ["editor"]
            assert self.get(self.item, "reader", version=1).json()["reactions"] is None
        # These keys belong to the reaction map itself, even in v1.
        keys = ["items", "total_pages", "$schema", "max_permission"]
        for key in keys:
            self.get(path, code=201, data={"value": key})
        self.check_reactions(path, {**{k: ("mapper",) for k in keys}, EMOJI: ("editor",)})
        for key in keys:
            self.delete(path, {"value": key})
        self.delete(path, data, "editor")
        self.check_reactions(path, {})
        print("PASS SDK-367..369", path.split("/")[1],
              "distinct authors, ACL and link checks, v1/v2 pagination, reserved keys and repeat removal")

    def fields(self, path):
        for version in (1, 2):
            def add(data, code=201):
                return self.get(path, code=code, method="PUT" if version == 1 else "POST",
                                data=data, version=version)

            def remove(data, code):
                return self.get(path + DELETE, code=code, data=data, version=version, method="POST")

            for empty in ({}, {"value": ""}, {"value": None}):
                assert add(empty, 412 if version == 1 else 422).json()["code"] == 2002
                if version == 1:
                    self.delete(path, empty, version=1)
                else:
                    assert remove(empty, 422).json()["code"] == 2002
            if version == 1:
                self.delete(path, None, version=1)
            else:
                remove(None, 400)
            for bad in ({"value": False}, {"value": 4}, {"value": []}, {"value": {}},
                        {"value": "a", "created": "bad"}, {"value": "a", "user": False}):
                code = 400 if version == 1 else 422
                for response in (add(bad, code), remove(bad, code)):
                    if version == 1:
                        assert response.json()["code"] == 2004
            for key, value in (("entity_kind", 1), ("entity_id", 9), ("user_id", 1),
                               ("extra", "ignored"), ("user", {"unknown": 1})):
                data = {"value": "x", key: value}
                if version == 1:
                    add(data)
                    self.delete(path, data, version=1)
                else:
                    add(data, 422)
                    add({"value": "x"})
                    remove(data, 422)
                    assert "x" in self.get(path).json()
                    self.delete(path, {"value": "x"})
            for value in (" ", "星" * 20):
                body = {"Value": value, "$schema": "test", "created": "2020-01-01T00:00:00Z",
                        "user": {"id": self.uid["reader"]}}
                result = add(body).json()
                assert result["value"] == value and not result["created"].startswith("2020")
                if not self.legacy:
                    assert result["user"] is None
                self.check_reactions(path, {value: ("mapper",)})
                self.delete(path, body, version=version)
            oversize = {"value": "星" * 21}
            if self.legacy and version == 1:
                add(oversize, 500)
                self.delete(path, oversize, version=1)
            else:
                add(oversize, 422)
                remove(oversize, 422)
        self.check_reactions(path, {})
        print("PASS", path.split("/")[1], "required fields, malformed values, ignored read-only metadata, "
              "extra fields, no-body removal, 20/21 character boundary")

    def race(self, path, pool):
        # Distinct authors must survive a simultaneous add/delete on the same
        # key. Cross-version requests hit two Rust processes in candidate mode.
        kind = self.paths.index(path)
        entity = [self.task, self.comment][kind]
        where = f"entity_kind={kind} AND entity_id={entity}"
        for i in range(3):
            data = {"value": f"same-{i}"}

            def owner():
                return self.get(path, code=201, data=data)

            def peer(name):
                return self.get(path, name, 201, method="PUT", version=1, data=data, peer=True)

            compete(pool, owner, lambda: peer("editor"))
            self.check_reactions(path, {data["value"]: ("mapper", "editor")})
            compete(pool, lambda: self.delete(path, data), lambda: self.delete(path, data, version=1, peer=True))
            self.check_reactions(path, {data["value"]: ("editor",)})
            compete(pool, owner, lambda: self.delete(path, data, "editor", version=1, peer=True))
            self.check_reactions(path, {data["value"]: ("mapper",)})
            self.delete(path, data)
            compete(pool, owner, lambda: peer("mapper"))
            count = int(self.sql(f"SELECT count(*) FROM reactions WHERE {where}"))
            if self.legacy:
                assert count in (1, 2)
                self.old_duplicates += count - 1
            else:
                assert count == 1
            self.delete(path, data)
            assert self.sql(f"SELECT count(*) FROM reactions WHERE {where}") == "0"
        print("PASS", path.split("/")[1], "12 simultaneous pairs, all rows removed")

    def imported(self, path):
        # Reproduce a committed duplicate from an .81 race and one authorless
        # historical row, without assuming that a race wins on this run.
        kind = self.paths.index(path)
        entity = [self.task, self.comment][kind]
        editor = self.uid["editor"]
        rows = f"entity_kind={kind} AND entity_id={entity}"
        self.sql(f"""INSERT INTO reactions(user_id,entity_kind,entity_id,value,created)
                     SELECT u,{kind},{entity},'imported',now()
                     FROM unnest(ARRAY[{editor},{editor},0]) AS users(u)""")
        self.check_reactions(path, {"imported": ("editor", "editor")})
        self.delete(path, {"value": "imported"})
        assert self.sql(f"SELECT count(*) FROM reactions WHERE {rows}") == "3"
        self.delete(path, {"value": "imported"}, "editor")
        assert self.sql(f"SELECT user_id FROM reactions WHERE {rows}") == "0"
        self.check_reactions(path, {})
        self.sql(f"DELETE FROM reactions WHERE {rows} AND user_id=0")
        print("PASS", path.split("/")[1], "historical duplicate removal and absent author exclusion")

    def missing(self):
        for path, code in (("/tasks/999999999/reactions", 4002), ("/comments/999999999/reactions", 4015)):
            for suffix, data in [("", None), ("", {"value": EMOJI}), (DELETE, {"value": EMOJI})]:
                assert self.get(path + suffix, code=404, data=data).json()["code"] == code
        for suffix, data in [("", None), ("", {"value": EMOJI}), (DELETE, {"value": EMOJI})]:
            self.get("/labels/1/reactions" + suffix, code=422 if self.legacy else 404, data=data)

    def run(self):
        self.setup()
        with Peer(self.host + "/v2/ws") as stream, ThreadPoolExecutor(max_workers=2) as pool:
            stream.listen(self.tokens["reader"], "notification.created")
            control = self.create(self.project + "/tasks", {"title": CONTROL})
            assert stream.receive()["data"]["notification"]["task"]["id"] == control
            if not self.legacy:
                assert self.sql("SELECT count(*) FROM astering_webhook_outbox WHERE event_name='task.created'") == "1"
                assert int(self.sql("SELECT count(*) FROM astering_notification_outbox")) > 0
            time.sleep(1.05)  # .81 timestamps may have one-second precision.
            assert stream.receive(.25) is None
            before = self.observe()

            def quiet():
                assert stream.receive(.35) is None
                stream.barrier()
                after = self.observe()
                if after != before:
                    changed = [a.split("|")[0] for a, b in zip(after.splitlines(), before.splitlines()) if a != b]
                    raise AssertionError(("unexpected side effects", changed))

            self.labels()
            quiet()
            self.missing()
            for path in self.paths:
                self.lifecycle(path)
                self.fields(path)
                self.race(path, pool)
                self.imported(path)
                quiet()
            assert self.sql("SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"
            if self.legacy:
                print(".81 duplicate rows observed in six same-author races:", self.old_duplicates)
            print("PASS positive WebSocket control, no extra notifications, unread, subscriptions, "
                  "task/project/comment writes or deadlocks" +
                  ("" if self.legacy else ", mail and webhook capture unchanged"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", choices=("legacy", "rust", "both"), default="both")
    options = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    for engine in ("legacy", "rust"):
        if options.engine in (engine, "both"):
            print("Running", engine)
            with servers(engine == "legacy") as suite:
                suite.run()
