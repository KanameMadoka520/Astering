"""Verify Compass audience intersections, legacy writes, revision and media isolation."""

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
    edit = {"title": "Edited by authorized member", "content": markup, "revision": 1}
    req(article, dict(edit, audience=None), method="PUT", who=named, status=403)
    updated = req(article, edit, method="PUT", who=named)
    assert updated["revision"] == 2 and updated["restricted"]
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
    req(article, who=excluded, status=404)
    opened = req(article, {"title": PRIVATE_TITLE, "content": markup, "revision": 3, "audience": None},
                 method="PUT")
    assert not opened.get("restricted")
    assert req(article, who=excluded)["revision"] == 4
    print("PASS restores retain current access, explicit audience reset restores space visibility")
    return location["id"]


def browser(db, work, space, web):
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(web).resolve(strict=True)
    assert web.is_relative_to(lab) and (web / "index.html").is_file()
    with candidate(db, work, WEB_ROOT=str(web), **same_origin()) as base:
        for width, locale in ((1440, "en"), (390, "zh-CN")):
            sql(db, f"UPDATE users SET language='{locale}' WHERE username IN ('mapper','reader','visitor')")
            subprocess.run(
                ["node", "tests/compass-audience-ui.mjs"], cwd=ROOT / "web",
                env=browser_env(lab, "chromium"),
                input=json.dumps(dict(base=base, space=space, password=os.environ["LAB_LOGIN"],
                                      owner="mapper", member="reader", outsider="visitor",
                                      group="Compass audience functional team", width=width, locale=locale)),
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
