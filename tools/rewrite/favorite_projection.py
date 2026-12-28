"""Only imported inside the disposable projection browser case after the fixture is seeded."""

import re
from roundtrip import clients
from shared_records import replace
from traffic_http import sql


def check(origin, db, fixture):
    assert re.fullmatch(r"rehearsal_[0-9a-f]{12}_b", db)
    assert re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", origin)
    view = int(fixture["fakeBoard"])
    task = int(fixture["task"])
    assert view > 0 and task > 0
    req, owner, other = clients(origin + "/api", ("reader", "editor"))
    path = f"/projects/-1/views/{view}/buckets"

    def cards(ids):
        buckets = req(path + "/tasks")
        assert buckets["total"] == len(buckets["items"]) == 1
        lane = buckets["items"][0]
        assert lane["count"] == len(ids)
        assert sorted(row["id"] for row in lane.get("tasks", [])) == sorted(ids)
        metadata = req(path)["items"]
        assert len(metadata) == 1 and metadata[0]["count"] == len(ids)
        assert not metadata[0].get("tasks")
        return int(lane["id"])

    def denied(account):
        for suffix in ("", "/tasks"):
            body = req(path + suffix, who=account, status=403)
            assert "Favorite fixture" not in str(body) and "items" not in body

    def place(item):
        assert (
            sql(
                db,
                f"""WITH placement AS (
            INSERT INTO task_buckets (task_id,bucket_id,project_view_id)
            VALUES ({int(item)}, {bucket}, {view}) RETURNING 1
        ) SELECT count(*) FROM placement""",
            )
            == "1"
        )

    bucket = cards([task])
    denied(other)
    req(path, {"title": "Forbidden column"}, status=403)
    req(path + "/" + str(bucket), method="DELETE", status=403)
    req(path + "/" + str(bucket) + "/tasks", {"task_id": task}, "PUT", status=403)
    req(f"/tasks/{task}", replace("is_favorite", False), "PATCH")
    cards([])
    req(f"/tasks/{task}", replace("is_favorite", True), "PATCH")
    cards([task])
    shelf = "/projects/" + str(
        req("/projects", {"title": "Cross-account shelf"}, who=other, status=201)["id"]
    )
    req(shelf + "/users", {"username": "reader", "permission": 1}, who=other, status=201)
    item = req(shelf + "/tasks", {"title": "Shared survey"}, who=other, status=201)["id"]
    place(item)
    cards([task])
    req(f"/tasks/{item}", replace("is_favorite", True), "PATCH", who=other)
    denied(other)
    cards([task])
    req(f"/tasks/{item}", replace("is_favorite", True), "PATCH")
    cards([task, item])
    for page in [1, 2, 3]:
        row = req(path + f"/tasks?per_page=1&page={page}")["items"][0]
        assert row["count"] == 2
        assert len(row.get("tasks", [])) == int(page < 3)
    req(shelf + "/users/reader", method="DELETE", who=other, status=204)
    cards([task])
    denied(other)
    assert not req(path + "/tasks?q=Shared%20survey")["items"][0].get("tasks")
    # Keep a stale favorite and a placement after the grant is gone.
    # Neither a manual assignment nor an imported favorite confers access.
    owner_id = int(req("/user")["id"])
    assert sql(
        db,
        f"""WITH stale AS (
        INSERT INTO favorites (user_id,kind,entity_id) SELECT {owner_id}, 1, {int(item)}
        WHERE NOT EXISTS (SELECT FROM favorites WHERE user_id={owner_id} AND kind=1 AND entity_id={int(item)})
        RETURNING 1
    ) SELECT count(*) FROM stale""",
    ) in ("0", "1")
    cards([task])
    # Foreign and unattributed columns must hide the entire projection.
    other_id = int(req("/user", who=other)["id"])
    extra = int(
        sql(
            db,
            f"""INSERT INTO buckets(title,project_view_id,position,created_by_id,created,updated)
        VALUES ('Other column',{view},200,{other_id},now(),now()) RETURNING id""",
        )
    )
    denied(owner)
    denied(other)
    sql(db, f"UPDATE buckets SET created_by_id=0 WHERE id={extra}")
    denied(owner)
    sql(db, f"DELETE FROM buckets WHERE id={extra}")
    cards([task])
    for account in (owner, other):
        account.close()
    print(
        "PASS stored favorite board: independent grants, metadata, counts, pagination, revoke, mixed owners, read-only",
        flush=True,
    )
