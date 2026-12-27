"""Private per-run database. Test rollback without any paid entitlements."""
from contextlib import contextmanager
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time

from objects_http import BUCKET, ephemeral
from restore import created, database, drive, dump, new, restore, session, verify_lab
from traffic_http import candidate, sql


@contextmanager
def deny(db, table, operation="INSERT"):
    assert db in created and table in {
        "files", "task_attachments", "task_comments", "tasks", "task_assignees",
        "task_relations", "projects", "users", "label_tasks",
    }
    assert operation in {"INSERT", "UPDATE", "DELETE"}
    sql(db, f"""CREATE CONSTRAINT TRIGGER fail_change AFTER {operation} ON {table}
                DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE PROCEDURE fail_change()""")
    try:
        yield
    finally:
        sql(db, f"DROP TRIGGER fail_change ON {table}")


def create(own):
    project = int(own("/projects", body={"title": "Commit fixture"}, code=201).json()["id"])
    post = f"/projects/{project}/tasks"
    task = int(own(post, body={"title": "Before"}, code=201).json()["id"])
    return project, task


def mutations(db, base):
    owner = session(base, "mapper")
    viewer = session(base, "reader")
    uid = int(viewer("/user").json()["id"])
    project, task = create(owner)
    endpoint = f"/tasks/{task}"
    comments = endpoint + "/comments"
    viewer(comments, body={"comment": "private"}, code=403)
    owner(f"/projects/{project}/users", body={"username": "reader", "permission": 0}, code=201)
    viewer(comments, body={"comment": "read only"}, code=403)
    with deny(db, "task_comments"):
        owner(comments, body={"comment": "transient"}, code=500)
    assert not owner(comments).json()["items"]
    comment = owner(comments, body={"comment": "real"}, code=201).json()["id"]
    single = comments + "/" + str(comment)
    with deny(db, "task_comments", "UPDATE"):
        owner(single, method="PUT", body={"comment": "transient"}, code=500)
    with deny(db, "task_comments", "DELETE"):
        owner(single, method="DELETE", code=500)
    assert "real" in owner(single).json()["comment"]
    owner(single, method="DELETE", code=204)
    print("PASS private and read-only users rejected, commit failures preserve comment state")
    members = endpoint + "/assignees"
    with deny(db, "task_assignees"):
        owner(members, body={"user_id": uid}, code=500)
    owner(members, body={"user_id": uid}, code=201)
    route = members + "/" + str(uid)
    with deny(db, "task_assignees", "DELETE"):
        owner(route, method="DELETE", code=500)
    assert sql(db, f"SELECT user_id FROM task_assignees WHERE task_id={task}") == str(uid)
    owner(members + "/bulk", method="PUT", body={"assignees": []})
    assert not sql(db, f"SELECT user_id FROM task_assignees WHERE task_id={task}")
    owner(route, method="DELETE", code=204)
    print("PASS assignment rollback and bulk removal, idempotent subsequent delete")
    copy = owner(endpoint + "/duplicate", body={}, code=201).json()["duplicated_task"]
    other = int(copy["id"])
    relations = endpoint + "/relations"
    edge = {"other_task_id": other, "relation_kind": "subtask"}
    with deny(db, "task_relations"):
        owner(relations, body=edge, code=500)
    owner(relations, body=edge, code=201)
    remove = relations + "/subtask/" + str(other)
    with deny(db, "task_relations", "DELETE"):
        owner(remove, method="DELETE", code=500)
    assert sql(db, f"""SELECT count(*) FROM task_relations WHERE task_id IN ({task},{other})
                       AND relation_kind IN ('subtask','parenttask')""") == "2"
    owner(remove, method="DELETE", code=204)
    print("PASS both task-relation directions commit or roll back together")
    with deny(db, "tasks", "UPDATE"):
        owner(endpoint, method="PATCH", body=[{"op":"replace","path":"/title","value":"Other"}], code=500)
        owner(endpoint, method="DELETE", code=500)
    assert owner(endpoint).json()["title"] == "Before"
    owner(endpoint, method="DELETE", code=204)
    print("PASS update and soft-delete failures preserve task and ACL")


def originals(db, base, files, mc=None):
    owner = session(base, "mapper")
    project, task = create(owner)
    endpoint = f"/tasks/{task}"
    media = endpoint + "/attachments"
    png = drive["png"]()
    sample = ("fixture.png", png, "image/png")
    pair = [("files", sample), ("files", sample)]

    def keys():
        if mc:
            return set(mc("ls", "--recursive", "--json", "lab/" + BUCKET).stdout.splitlines())
        return {p.name for p in files.iterdir() if p.name.isdigit()}

    def verify(expected):
        for _ in range(24):
            if keys() == expected:
                return
            time.sleep(.12)
        raise AssertionError("Unexpected originals after confirmed rollback")

    with deny(db, "files"):
        owner("/drive/files", files={"file": sample}, code=500)
        owner("/user/settings/avatar", method="PUT", files={"avatar": sample}, code=500)
        owner(f"/projects/{project}/backgrounds/upload", method="PUT",
              files={"background": sample}, code=500)
    with deny(db, "task_attachments"):
        owner(media, files=pair, code=500)
    verify(set())
    print("PASS new private file, avatar, project background and both failed attachments cleaned up")
    items = owner(media, files=pair, code=201).json()["success"]
    assert len(items) == 2
    old = keys()
    assert len(old) == 2
    for item in items:
        fid = int(item["file"]["id"])
        body = {"task_id": task, "revision": 1}
        # Existing task links remain single even when reattached from Drive.
        with deny(db, "task_attachments"):
            row = owner(f"/drive/files/{fid}/attach", body=body).json()
        assert row["id"] == item["id"]
        owner(f"/drive/files/{fid}/attach", body=body, code=409)
    verify(old)
    with deny(db, "task_attachments"):
        owner(endpoint + "/duplicate", body={}, code=500)
        owner(f"/projects/{project}/duplicate", body={}, code=500)
    verify(old)
    for item in items:
        url = media + "/" + str(item["id"])
        with deny(db, "task_attachments", "DELETE"):
            owner(url, method="DELETE", code=500)
        assert owner(url).content == png
    assert len(owner(media).json()["items"]) == 2
    print("PASS failed duplication and detach preserve the two successful originals")


def run():
    verify_lab()
    os.umask(0o077)
    for bucket, name in [(False, "b"), (True, "a")]:
        with database(name) as db, TemporaryDirectory() as work:
            folder = Path(work)
            files = folder / "files"
            files.mkdir()
            pg = folder / "database"
            restore(db, pg, dump("reference", pg))
            pg.unlink()
            assert db in created
            sql(db, """CREATE FUNCTION fail_change() RETURNS trigger LANGUAGE plpgsql AS $$
                          BEGIN RAISE EXCEPTION 'intentional change rejected'; END;
                        $$""")
            if bucket:
                with ephemeral() as (options, mc), new(db, files, objects=options) as base:
                    originals(db, base, files, mc)
            else:
                target = folder / "blocked" / "audit.log"
                with candidate(db, files, AUDIT_ENABLED="1", AUDIT_LOGFILE=str(target)) as origin:
                    base = origin + "/api"
                    mutations(db, base)
                    originals(db, base, files)
                assert not target.parent.exists()
                print("PASS no audit file created without an active entitlement")


if __name__ == "__main__":
    run()
