"""Two Rust processes, three users and independent private sockets. Synthetic DBs only."""

from contextlib import ExitStack
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import requests

from restore import created, database, dump, restore, verify_lab
from traffic_http import BIN, Peer, candidate, config, request, sql

EVENT = "project.access.changed"


def upgrade(db, files):
    assert db in created
    result = subprocess.run(
        [BIN, "migrate", "up"], env=config(db, files), capture_output=True, timeout=40
    )
    assert result.returncode == 0, "could not prepare private migration"
    assert (
        sql(db, "SELECT to_regprocedure('public.astering_project_access_signal()') IS NOT NULL")
        == "t"
    )


def run():
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work, ExitStack() as stack:
        root = Path(work)
        seed = root / "seed"
        files = root / "files"
        files.mkdir()
        restore(db, seed, dump("reference", seed))
        seed.unlink()
        upgrade(db, files)
        first = stack.enter_context(candidate(db, files, MAILER_ENABLED="false"))
        second = stack.enter_context(candidate(db, files, MAILER_ENABLED="false"))

        def login(name):
            body = {"username": name, "password": os.environ["LAB_LOGIN"]}
            return request(first, "/api/v2/login", data=body).json()["token"]

        owner = login("reader")
        member = login("editor")
        stranger = login("visitor")
        user = request(second, "/api/v2/user", token=member).json()["id"]

        def write(path, body=None, method="POST", code=201):
            response = request(first, "/api/v2" + path, code, method=method, token=owner, data=body)
            return response.json() if response.content else None

        def check(grant, target=None):
            route = target or project
            response = request(second, route + "?expand=permissions", None, token=member)
            if grant is None:
                assert response.status_code in (403, 404)
            else:
                assert response.status_code == 200 and response.json()["max_permission"] == grant

        board = write("/projects", {"title": "Shared access probe"})["id"]
        project = f"/api/v2/projects/{board}"
        direct = f"/projects/{board}/users"
        team = write("/teams", {"name": "Field observers"})["id"]
        members = f"/teams/{team}/members"
        teams = f"/projects/{board}/teams"
        live = stack.enter_context(Peer(second + "/api/v2/ws"))
        live.send(action="auth", token=member, watch_project_access=True)
        assert live.receive() == {"action": "auth.success", "success": True, "subscribed": [EVENT]}
        twin = stack.enter_context(Peer(first + "/api/v1/ws"))
        twin.listen(member, EVENT)
        unrelated = stack.enter_context(Peer(second + "/api/v2/ws"))
        unrelated.listen(stranger, EVENT)
        classic = stack.enter_context(Peer(first + "/api/v2/ws"))
        classic.auth(member)

        def received():
            for peer in (live, twin):
                assert peer.receive() == {"event": EVENT, "data": {"user_id": user}}

        check(None)
        write(direct, {"username": "editor", "permission": 1})
        received()
        check(1)
        # One rolled-back transaction, followed by three updates in a single commit.
        # Neither the rollback nor duplicate notifications should reach a browser.
        update = f"UPDATE public.users_projects SET permission=0 WHERE user_id={user} AND project_id={board};"
        sql(db, "BEGIN;" + update + "ROLLBACK;")
        assert live.receive(0.35) is None and twin.receive(0.25) is None
        check(1)
        sql(db, "BEGIN;" + update * 3 + "COMMIT;")
        received()
        assert live.receive(0.35) is None and twin.receive(0.25) is None
        check(0)
        write(direct + "/editor", method="DELETE", code=204)
        received()
        check(None)
        print(
            "PASS direct grant, rollback, one hint per commit, downgrade and revoke across v1/v2 processes"
        )
        write(members, {"username": "editor"})
        received()
        write(teams, {"team_id": team, "permission": 1})
        received()
        check(1)
        write(teams + f"/{team}", method="DELETE", code=204)
        received()
        check(None)
        write(teams, {"team_id": team, "permission": 0})
        received()
        check(0)
        write(members + "/editor", method="DELETE", code=204)
        received()
        check(None)
        write(direct, {"username": "editor", "permission": 0})
        received()
        folder = write("/projects", {"title": "Parent", "parent_project_id": board})["id"]
        received()
        child = write("/projects", {"title": "Survey", "parent_project_id": folder})["id"]
        received()
        inherited = f"/api/v2/projects/{child}"
        check(0, inherited)
        with requests.Session() as client:
            client.trust_env = False
            for dest, permission in ((0, None), (folder, 0)):
                response = client.patch(
                    first + inherited,
                    headers={
                        "Authorization": "Bearer " + owner,
                        "Content-Type": "application/merge-patch+json",
                    },
                    json={"parent_project_id": dest},
                    timeout=8,
                    allow_redirects=False,
                )
                assert response.status_code == 200, response.status_code
                received()
                check(permission, inherited)
        # Ownership is independent of the direct share. In this synthetic
        # database move the private parent twice without rewriting any grant.
        original = sql(db, f"SELECT owner_id FROM public.projects WHERE id={board}")
        assert original.isdecimal()
        for owner_id, permission in ((user, 2), (int(original), 0)):
            sql(db, f"UPDATE public.projects SET owner_id={owner_id} WHERE id={board}")
            received()
            check(permission)
        print("PASS implicit descendant grant, detach, reattach and owner changes")
        assert unrelated.receive(0.35) is None and classic.receive(0.35) is None
        live.auth(member)
        twin.barrier()
        unrelated.barrier()
        classic.barrier()
        print(
            "PASS team grant, team revoke, member exit, unrelated subscriber, silent legacy peer, renewal"
        )


if __name__ == "__main__":
    run()
