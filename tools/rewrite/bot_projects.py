"""Cross-version bot project ownership. Only the internal reference laboratory."""
from datetime import datetime, timezone, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
import os

from restore import created, database, dump, restore, verify_lab, drive
from traffic_http import candidate, previous, login, request, sql

BASE = "/api/v2"
PROJECTS = BASE + "/projects"


def project(pid):
    return PROJECTS + "/" + str(pid)


def check(db, work):
    assert db in created
    files = work / "files"
    files.mkdir()
    with candidate(db, files) as base:
        owner = login(base)
        uid = int(request(base, BASE + "/user", token=owner).json()["id"])
        name = "bot-" + uuid4().hex[:12]
        bots = BASE + "/user/bots"
        bot = int(request(base, bots, 201, token=owner, data={"username": name}).json()["id"])
        bearer = request(base, BASE + "/tokens", 201, token=owner, data={
            "title": "Project fixture", "owner_id": bot,
            "permissions": {"projects": ["create", "duplicate", "read_one", "update"]},
            "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()}).json()["token"]
        private = request(base, PROJECTS, 201, token=owner, data={"title": "Personal"}).json()["id"]
        request(base, project(private), 403, token=bearer)
        request(base, PROJECTS, 403, token=bearer,
                data={"title": "Private child", "parent_project_id": private})
        request(base, project(private) + "/duplicate", 403, token=bearer, data={})
        print("PASS project creation privilege grants no access to the owner's other projects")

    def verify(base, pid, active=True):
        assert sql(db, f"SELECT owner_id FROM projects WHERE id={pid}") == str(uid)
        assert sql(db, f"SELECT permission FROM users_projects WHERE project_id={pid} AND user_id={bot}") == (
            "2" if active else "")
        for key in ([owner, bearer] if active else [owner]):
            current = request(base, project(pid), token=key).json()
            assert current["id"] == pid and current["max_permission"] == 2

    def create(base, title):
        row = request(base, PROJECTS, 201, token=bearer, data={"title": title}).json()
        return int(row["id"])

    with previous(db, files) as base:
        original = create(base, "Cross-version source")
        verify(base, original)
        print("PASS .81 project creation by Rust bot key, human owner and explicit access")
    with candidate(db, files) as base:
        verify(base, original)
        other = request(base, BASE + "/login",
                        data={"username":"reader", "password":os.environ["LAB_LOGIN"]}).json()["token"]
        request(base, project(original) + "/users", 201, token=owner,
                data={"username": "reader", "permission": 0})
        task = request(base, project(original) + "/tasks", 201, token=owner,
                       data={"title": "Attachment"}).json()["id"]
        upload = drive["client"](base + "/api", owner)
        png = drive["png"]()
        upload(f"/tasks/{task}/attachments", files={"files": ("test.png", png, "image/png")}, code=201)

        fresh = create(base, "New project")
        verify(base, fresh)
        copies = []
        replicas = []
        for share in [False, True]:
            response = request(base, project(original) + "/duplicate", 201, token=bearer,
                               data={"duplicate_shares": share}).json()
            pid = int(response["duplicated_project"]["id"])
            copies.append(pid)
            verify(base, pid)
            request(base, project(pid), 200 if share else 403, token=other)
            replica = sql(db, f"""SELECT a.task_id,a.id FROM task_attachments a
                            JOIN tasks t ON t.id=a.task_id WHERE t.project_id={pid}""").split("|")
            tid, attachment = map(int, replica)
            replicas.append(BASE + f"/tasks/{tid}/attachments/{attachment}")
            assert request(base, replicas[-1], token=owner).content == png
        print("PASS project copy with or without grants, single explicit bot grant, replica content")

        sql(db, """CREATE FUNCTION reject_grant() RETURNS trigger LANGUAGE plpgsql AS $$
                       BEGIN RAISE EXCEPTION 'intentional grant rejection'; END;
                    $$;
                    CREATE CONSTRAINT TRIGGER reject_grant AFTER INSERT ON users_projects
                       DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE PROCEDURE reject_grant()""")
        try:
            def counts():
                return sql(db, """SELECT (SELECT count(*) FROM projects),
                         (SELECT count(*) FROM project_views),(SELECT count(*) FROM users_projects)""")
            before = counts()
            disk = set(files.rglob("*"))
            request(base, PROJECTS, 500, token=bearer, data={"title": "Rollback"})
            request(base, project(fresh) + "/duplicate", 500, token=bearer, data={})
            request(base, project(original) + "/duplicate", 500, token=bearer, data={})
            assert counts() == before
            assert set(files.rglob("*")) == disk
        finally:
            sql(db, "DROP TRIGGER reject_grant ON users_projects")
        print("PASS deferred grant failure rolls back project, view and share rows")

        for actor in [uid, bot]:
            sql(db, f"UPDATE users SET status=2 WHERE id={actor}")
            try:
                request(base, PROJECTS, 401, token=bearer, data={"title": "Should not exist"})
                request(base, project(fresh), 401, token=bearer)
            finally:
                sql(db, f"UPDATE users SET status=0 WHERE id={actor}")
        request(base, project(fresh) + "/users/" + name, 204, token=owner, method="DELETE")
        request(base, project(fresh), 403, token=bearer)
        verify(base, fresh, False)
        print("PASS either disabled identity stops new work, human can revoke only this grant")

    with previous(db, files) as base:
        verify(base, fresh, False)
        for pid in copies:
            verify(base, pid)
    with candidate(db, files) as base:
        request(base, bots + "/" + str(bot), 204, token=owner, method="DELETE")
        request(base, project(original), 401, token=bearer)
        for pid in [original, fresh, *copies]:
            verify(base, pid, False)
        for path in replicas:
            assert request(base, path, token=owner).content == png
        print("PASS .81 reads Rust copies and permissions, human retains projects and files after bot removal")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("b") as current, TemporaryDirectory() as stage:
        root = Path(stage)
        pg = root / "base"
        restore(current, pg, dump("reference", pg))
        pg.unlink()
        check(current, root)
