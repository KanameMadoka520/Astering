"""Verify Compass audience intersections, legacy writes, revision and media isolation."""

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from private_models_ui import same_origin
from restore import ROOT, database, drive, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql

SPACES = "/compass/spaces"
PRIVATE_TITLE = "Restricted Compass entry marker"


def exercise(db, base):
    req, owner, named, group, excluded = clients(base + "/api")

    def user_id(username):
        return int(sql(db, "SELECT id FROM users WHERE username='" + username + "'"))

    space_team = req("/teams", {"name": "Compass audience space team"}, status=201)["id"]
    group_team = req("/teams", {"name": "Compass audience functional team"}, status=201)["id"]
    for tid, memberships in ((space_team, ("reader", "editor", "visitor")), (group_team, ("editor",))):
        for username in memberships:
            req(f"/teams/{tid}/members", {"username": username}, status=201)
    named_id, group_id, excluded_id = map(user_id, ("reader", "editor", "visitor"))
    owner_id = user_id("mapper")
    sql(db, "UPDATE users SET name='Shared display name' WHERE username IN ('mapper','reader')")
    location = req(SPACES, {"title": "Compass permission fixture", "team_id": space_team}, status=201)
    root = f"{SPACES}/{location['id']}"
    library = root + "/entries"
    options = root + "/audience-options"
    members = req(options + "?kind=members")["items"]
    groups = req(options + "?kind=groups")["items"]
    assert {named_id, group_id, excluded_id}.issubset({row["id"] for row in members})
    assert group_team in {row["id"] for row in groups}

    upload = owner.post(base + "/api/v2/drive/files", files={"file": ("sample.png", drive["png"]())},
                        timeout=10)
    assert upload.ok, upload.status_code
    fid = upload.json()["file_id"]
    markup = f'<p>Classified fixture data</p><img data-compass-image="{fid}" alt="Restricted fixture">'
    image = root + f"/images/{fid}"
    shared = req(library, {"title": "Whole team entry"}, status=201)
    audience = {"member_ids": [named_id], "team_ids": [group_team]}
    item = req(library, dict(title=PRIVATE_TITLE, pinned=True, tags=["hidden-topic"],
                             category="hidden-category", content=markup, audience=audience), status=201)
    article = f"/compass/entries/{item['id']}"
    revisions = article + "/revisions"
    assert item["restricted"] and item["can_manage_audience"] and item["audience"] == audience
    assert item["created_by"] == item["updated_by"] == {
        "id": owner_id, "name": "Shared display name", "username": "mapper",
    }
    assert item["actions"] == ["created"]
    assert item["created_source"] == item["source"] == "account"
    assert req(article, who=named)["title"] == PRIVATE_TITLE
    assert req(article, who=group)["restricted"]
    assert not req(article, who=named).get("can_manage_audience")
    assert not req(article, who=named).get("audience")

    assert req(library, who=excluded)["total"] == 1
    assert req(library, who=excluded)["items"][0]["id"] == shared["id"]
    assert req(library + "?q=Restricted", who=excluded)["total"] == 0
    assert req(root, who=excluded)["entry_count"] == 1
    assert req(root, who=excluded)["pinned_count"] == 0
    assert "hidden-topic" not in repr(req(root + "/topics", who=excluded))
    for target in (article, revisions, revisions + "/1"):
        req(target, who=excluded, status=404)
    req(image, who=excluded, status=404)
    print("PASS member/group audiences across library, counts, search, topic and history routes")

    # A member allowed to edit the writing cannot publish it to the whole space.
    edit = {"title": "Edited by authorized member", "content": markup, "revision": 1,
            "pinned": True, "tags": item["tags"], "category": item["category"],
            "created_by_id": named_id, "updated_by_id": owner_id, "source": "arona",
            "actions": ["restored_revision"], "restored_from_revision": 1}
    req(article, dict(edit, audience=None), method="PUT", who=named, status=403)
    updated = req(article, edit, method="PUT", who=named)
    assert updated["revision"] == 2 and updated["restricted"]
    assert updated["created_by"] == item["created_by"]
    assert updated["updated_by"] == {
        "id": named_id, "name": "Shared display name", "username": "reader",
    }
    assert updated["source"] == "account" and updated["actions"] == ["edited"]
    assert "restored_from_revision" not in updated
    assert req(article, updated, method="PUT")["revision"] == 2
    req(article, edit, method="PUT", who=named, status=409)
    on_shelf = next(row for row in req(library, who=named)["items"] if row["id"] == item["id"])
    assert on_shelf["created_by"] == item["created_by"] and on_shelf["updated_by"] == updated["updated_by"]
    assert "content" not in on_shelf
    index = req(revisions, who=named)["items"]
    assert [row["actions"] for row in index] == [["edited"], ["created"]]
    assert [row["updated_by"] for row in index] == [updated["updated_by"], item["created_by"]]
    assert index[0]["created"] == updated["updated"]
    old = req(revisions + "/1", who=named)
    assert old["updated_by"] == item["created_by"] and old["updated"] == index[1]["created"]
    assert old["title"] == PRIVATE_TITLE
    req(article, who=excluded, status=404)
    req(library, {"title": "Cannot re-share an image", "content": markup}, who=named, status=409)

    picture = group.get(base + "/api/v2" + image, timeout=10)
    assert picture.status_code == 200 and picture.content == drive["png"]()
    tag = picture.headers["ETag"]
    req(f"/teams/{group_team}/members/editor", method="DELETE", status=204)
    req(article, who=group, status=404)
    denied = group.get(base + "/api/v2" + image, headers={"If-None-Match": tag}, timeout=10)
    assert denied.status_code == 404 and "ETag" not in denied.headers
    assert req(article, who=named)["revision"] == 2
    print("PASS ordinary edit, forbidden re-share and immediate revocation of conditional media reads")

    changed = req(revisions + "/1/restore", {"expected_revision": 2})
    assert changed["revision"] == 3 and changed["audience"] == audience
    assert changed["created_by"] == item["created_by"] == changed["updated_by"]
    assert changed["actions"] == ["restored_revision"] and changed["restored_from_revision"] == 1
    assert req(revisions + "/2")["updated_by"] == updated["updated_by"]
    req(article, who=excluded, status=404)
    opened = req(article, dict(changed, audience=None), method="PUT")
    assert not opened.get("restricted")
    assert opened["actions"] == ["audience_changed"]
    assert req(article, who=excluded)["revision"] == 4
    print("PASS restores retain current access, explicit audience reset restores space visibility")

    # Emulate imported revisions without an event kind or write source. The
    # revision event and its saved body may carry distinct historical metadata.
    entry_id = int(item["id"])
    sql(db, f"""UPDATE compass_revisions SET actions=NULL,source=NULL,
                snapshot=(snapshot::jsonb || jsonb_build_object('updated_by_id',{owner_id}::bigint,
                          'updated_by',jsonb_build_object('username','hidden@example.invalid'),
                          'actions',ARRAY['created'],'source','arona'))::text
                WHERE entry_id={entry_id} AND revision IN (1,2)""")
    legacy = req(revisions + "/2")
    assert legacy["updated_by"] == updated["updated_by"]
    assert all(field not in legacy for field in ("actions", "source", "created_source"))
    assert req(revisions + "/1")["actions"] == ["created"]
    sql(db, f"UPDATE compass_revisions SET updated_by_id=0 WHERE entry_id={entry_id} AND revision=2")
    unknown = req(revisions + "/2")
    assert unknown["updated_by_id"] == 0 and "updated_by" not in unknown

    departing = req(library, {"title": "A member can leave their writing behind"}, who=named, status=201)
    departing_path = f"/compass/entries/{departing['id']}"
    sql(db, "UPDATE users SET name='private@example.invalid' WHERE username='reader'")
    assert req(departing_path)["created_by"] == {"id": named_id, "username": "reader"}
    sql(db, "UPDATE users SET name='Shared display name' WHERE username='reader'")
    req(f"/teams/{space_team}/members/reader", method="DELETE", status=204)
    req(departing_path, who=named, status=403)
    after_leaving = req(departing_path)
    assert after_leaving["created_by_id"] == named_id and "created_by" not in after_leaving
    assert req(departing_path + "/revisions/1")["updated_by_id"] == named_id
    req(f"/teams/{space_team}/members", {"username": "reader"}, status=201)
    assert req(departing_path)["created_by"]["username"] == "reader"
    key = req("/tokens", {"title": "Synthetic Compass writer",
                         "expires_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
                         "permissions": {"compass_spaces_entries": ["create"]}}, who=named, status=201)
    token_write = named.post(base + "/api/v2" + library, json={"title": "Created with a scoped token"},
                             headers={"Authorization": "Bearer " + key["token"]}, timeout=10)
    assert token_write.status_code == 201
    written = token_write.json()
    assert written["created_by"]["username"] == "reader"
    assert written["source"] == written["created_source"] == "api_token"
    assert req(f"/compass/entries/{written['id']}/revisions")["items"][0]["source"] == "api_token"
    req(f"/tokens/{key['id']}", method="DELETE", who=named, status=204)
    print("PASS immutable author, distinct accounts, history, legacy uncertainty and private profile details")
    return location["id"]


def browser(db, work, space, web):
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(web).resolve(strict=True)
    assert web.is_relative_to(lab) and (web / "index.html").is_file()
    evidence = os.environ.get("COMPASS_EVIDENCE")
    if evidence:
        Path(evidence).mkdir(parents=True, exist_ok=True)
    for width, locale in ((1440, "en"), (390, "zh-CN"), (320, "en"), (320, "zh-CN")):
        sql(db, f"UPDATE users SET language='{locale}' WHERE username IN ('mapper','reader','visitor')")
        with candidate(db, work, WEB_ROOT=str(web), **same_origin()) as base:
            subprocess.run(
                ["node", "tests/compass-audience-ui.mjs"], cwd=ROOT / "web",
                env=browser_env(lab, "chromium"),
                input=json.dumps(dict(base=base, space=space, password=os.environ["LAB_LOGIN"],
                                      owner="mapper", member="reader", outsider="visitor",
                                      group="Compass audience functional team", width=width, locale=locale,
                                      evidence=evidence)),
                text=True, timeout=100, check=True,
            )


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        snapshot = root / "reference"
        restore(db, snapshot, dump("reference", snapshot))
        cli(db, root, "migrate", "up")
        with candidate(db, root) as service:
            space = exercise(db, service)
        if web := os.environ.get("A3_WEB"):
            browser(db, root, space, web)
