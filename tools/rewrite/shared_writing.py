"""Exercise multi-account note contracts on an isolated, migrated .81 fixture."""
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from archive_http import cli
from restore import database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql


def exercise(db, url):
    req, owner, reader, editor, guest = clients(url + "/api")
    title = "Notebook sharing fixture " + uuid4().hex
    previous = "Text removed before invite " + uuid4().hex
    created = req("/notes", {"title": title, "content": previous}, status=201)
    path = "/notes/" + str(created["id"])
    assert not created["shared"] and created["role"] == "owner"
    assert created["member_count"] == 1 and created["collab_version"] == 1

    def missing(user):
        for suffix in ["", "/collaboration", "/updates?since=1", "/activity", "/segments"]:
            req(path + suffix, who=user, status=404)
        for scope in ["all", "mine", "incoming", "shared"]:
            assert title not in str(req("/notes?scope=" + scope, who=user))

    def grant(name, role, version, user=owner, status=200, **extra):
        return req(path + "/members", dict(username=name, role=role,
                   expected_version=version, **extra), method="PUT", who=user, status=status)

    def edit(revision, start, end, text):
        return dict(client_id=str(uuid4()), expected_revision=revision,
                    changes=[{"from": start, "to": end, "insert": text}])

    def pulse():
        return dict(session=str(uuid4()), revision=2, editing=True, head=1, anchor=1)

    body = dict(title=title, content="🪐 first", expected_revision=1)
    assert req(path, body, method="PUT")["revision"] == 2
    missing(guest)
    grant("edit", "editor", 1, status=422)
    grant("reader", "viewer", 1)
    grant("editor", "editor", 1, status=409)
    roster = grant("editor", "editor", 2)
    assert {m["role"] for m in roster["members"]} == {"owner", "editor", "viewer"}
    assert req(path, who=editor)["role"] == "editor"
    assert req(path, who=reader)["role"] == "viewer"
    for user in [editor, reader]:
        assert title in str(req("/notes?scope=incoming", who=user))
        assert title not in str(req("/notes?scope=mine", who=user))
        assert previous not in str(req(path + "/activity", who=user))
        reset = req(path + "/updates?since=1", who=user)
        assert reset["reset"] and not reset["changes"] and previous not in str(reset)
        grant("visitor", "editor", 3, user=user, status=403)
        req(path, method="DELETE", who=user, status=404)
    req(path, dict(body, expected_revision=2), method="PUT", who=reader, status=403)
    req(path + "/presence", pulse(), who=reader)
    peer = req(path + "/presence", pulse())["peers"][0]
    assert not peer["editing"] and "head" not in peer and "anchor" not in peer
    print("PASS private defaults, exact invites, scope, pre-join history and viewer presence")

    change = edit(2, 2, 2, " edited")
    req(path + "/edits", change, who=reader, status=403)
    req(path + "/edits", edit(2, 1, 1, "invalid"), who=editor, status=422)
    first = req(path + "/edits", change, who=editor)
    assert first["revision"] == 3 and req(path + "/edits", change, who=editor) == first
    req(path + "/edits", dict(change, pinned=True), who=editor, status=409)
    req(path + "/edits", edit(2, 2, 2, "stale"), status=409)
    delta = req(path + "/updates?since=2", who=reader)
    assert not delta["reset"] and len(delta["changes"]) == 1
    assert delta["changes"][0]["client_id"] == change["client_id"]
    assert req(path)["content"] == "🪐 edited first"
    assert req(path)["last_editor"]["username"] == "editor"
    print("PASS UTF-16 offsets, auto-save receipts, author identity and stale edits")

    import_body = {"client_id": str(uuid4()), "text": "recorded", "start_ms": 0,
                   "end_ms": 500, "append_to_article": False}
    req(path + "/segments/import", import_body, who=reader, status=403)
    req(path + "/segments/import", import_body, who=editor, status=201)
    assert req(path + "/segments", who=reader)["items"][0]["author"]["username"] == "editor"
    req(path + "?expected_revision=3&expected_segments=0", method="DELETE", status=409)
    assert req(path)["segment_count"] == 1
    grant("editor", "viewer", 3)
    req(path + "/edits", edit(3, 0, 0, "-"), who=editor, status=403)
    who = next(m["user"]["id"] for m in roster["members"] if m["user"]["username"] == "editor")
    grant("editor", "remove", 4, user_id=who)
    req(path + "/presence", pulse(), who=editor, status=404)
    missing(editor)
    req(path + "/leave", {"expected_version": 5}, who=reader, status=204)
    missing(reader)
    assert not req(path)["shared"]
    private = uuid4().hex
    req(path + "/edits", edit(3, 0, 0, private))
    req(path + "/edits", edit(4, 0, len(private), ""))
    grant("editor", "editor", 6)
    assert private not in str(req(path + "/activity", who=editor))
    assert private in str(req(path + "/activity"))
    assert req(path + "/updates?since=3", who=editor)["reset"]
    req(path + "?expected_revision=5&expected_segments=1", method="DELETE", status=204)
    assert sql(db, "SELECT count(*) FROM astering_note_members WHERE note_id=" + str(created["id"])) == "0"
    assert sql(db, "SELECT count(*) FROM astering_note_activity WHERE note_id=" + str(created["id"])) == "0"
    print("PASS transcript attribution, confirmed segment count, downgrade, leave, re-invite and cleanup")


if __name__ == "__main__":
    verify_lab()
    with database("a") as test_db, TemporaryDirectory() as work:
        root = Path(work)
        snapshot = root / "snapshot"
        restore(test_db, snapshot, dump("reference", snapshot))
        cli(test_db, root, "migrate", "up")
        with candidate(test_db, root) as address:
            exercise(test_db, address)
