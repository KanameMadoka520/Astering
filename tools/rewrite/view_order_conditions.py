"""Verify guarded manual-list positions against real, disposable task data."""

import argparse
from contextlib import ExitStack
import json
import os
import re
import signal
from urllib.parse import quote, urlencode

import requests

from browser_apps import app_copy, terminate
from preview import preview_root
from restore import candidate_binary, verify_lab
from view_order_race import digest


class Actor:
    def __init__(self, stack, origin, username):
        assert re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d+", origin)
        self.api = origin + "/api/v2"
        self.session = stack.enter_context(requests.Session())
        self.session.trust_env = False
        account = self.request("POST", "/login", {"username": username, "password": os.environ["LAB_LOGIN"]})
        self.session.headers["Authorization"] = "Bearer " + account["token"]
        self.id = self.request("GET", "/user")["id"]

    def request(self, method, path, body=None, *, status=200, headers=None):
        response = self.session.request(method, self.api + path, json=body, headers=headers,
                                        timeout=10, allow_redirects=False)
        assert response.status_code == status, (method, path, status, response.status_code)
        return response.json()

    def position(self, view, task, value, *, snapshot=None, status=200):
        headers = None if snapshot is None else {
            "X-Astering-List-Order": json.dumps(snapshot, separators=(",", ":"), ensure_ascii=True)
        }
        return self.request("PUT", f"/tasks/{task}/position", {"project_view_id": view, "position": value},
                            headers=headers, status=status)

    def done(self, task, done):
        return self.request("PATCH", f"/tasks/{task}", [{"op": "replace", "path": "/done", "value": done}],
                            headers={"Content-Type": "application/json-patch+json"})


def new_project(owner, title, size, *, unfiltered=False):
    p = owner.request("POST", "/projects", {"title": title}, status=201)["id"]
    project = f"/projects/{p}"
    for username, permission in (("editor", 1), ("mapper", 0)):
        owner.request("POST", project + "/users", {"username": username, "permission": permission}, status=201)
    if unfiltered:
        view = owner.request("POST", project + "/views",
                             {"title": "All work", "view_kind": "list"}, status=201)["id"]
    else:
        view = list_view(owner, p)
    tasks = []
    for index in range(size):
        task = owner.request("POST", project + "/tasks", {"title": f"Field task {index + 1}"}, status=201)["id"]
        owner.position(view, task, (index + 1) * 100)
        tasks.append(task)
    return p, view, tasks


def list_view(actor, project):
    views = actor.request("GET", f"/projects/{project}")["views"]
    return next(view["id"] for view in views if view["view_kind"] == "list")


def query(page=1, **filters):
    return urlencode(dict(page=page, per_page=50, sort_by="position", order_by="asc",
                          filter_timezone="GMT", **filters), quote_via=quote)


def rows(actor, project, view, search):
    result = actor.request("GET", f"/projects/{project}/views/{view}/tasks?{search}")
    return [(item["id"], item["position"]) for item in result["items"]]


def task_ids(records):
    return [task for task, _ in records]


def snapshot(project, search, records, to, **edges):
    return dict(project_id=project, query=search, task_ids=task_ids(records), to=to, **edges)


def boundary(owner, editor, stale):
    project, view, tasks = new_project(owner, "Boundary anchors", 53)
    page1, page2 = query(1), query(2)
    first = rows(owner, project, view, page1)
    second = rows(owner, project, view, page2)
    assert task_ids(first) == tasks[:50] and task_ids(second) == tasks[50:]

    header = snapshot(project, page2, second, 0, previous=tasks[49])
    editor.position(view, tasks[49], 50)
    surviving = [rows(editor, project, view, search) for search in (page1, page2)]
    assert surviving[0][-1][0] == tasks[48] and surviving[1] == second
    owner.position(view, tasks[52], 5050, snapshot=header, status=stale)
    actual = [rows(editor, project, view, search) for search in (page1, page2)]
    if stale == 409:
        assert actual == surviving
    else:
        assert task_ids(actual[1]) == [tasks[52], tasks[50], tasks[51]]
    print("Page 2 first | previous page anchor changed, current page unchanged |", stale, flush=True)
    if stale == 200:
        owner.position(view, tasks[52], 5300)
    owner.position(view, tasks[52], 5000,
                   snapshot=snapshot(project, page2, surviving[1], 0, previous=tasks[48]))
    assert task_ids(rows(editor, project, view, page2)) == [tasks[52], tasks[50], tasks[51]]
    print("Page 2 first | a new drop using the current previous anchor succeeds", flush=True)

    owner.position(view, tasks[52], 5300)
    owner.position(view, tasks[49], 5000)
    assert rows(owner, project, view, page1) == first
    assert rows(owner, project, view, page2) == second
    header = snapshot(project, page1, first, 49, next=tasks[50])
    editor.position(view, tasks[50], 5500)
    surviving = [rows(editor, project, view, search) for search in (page1, page2)]
    assert surviving[0] == first and surviving[1][0][0] == tasks[51]
    owner.position(view, tasks[0], 5050, snapshot=header, status=stale)
    actual = [rows(editor, project, view, search) for search in (page1, page2)]
    if stale == 409:
        assert actual == surviving
    else:
        assert task_ids(actual[0]) == tasks[1:50] + [tasks[0]]
    print("Page 1 last | next page anchor changed, current page unchanged |", stale, flush=True)
    if stale == 200:
        owner.position(view, tasks[0], 100)
    owner.position(view, tasks[0], 5100,
                   snapshot=snapshot(project, page1, surviving[0], 49, next=tasks[51]))
    assert task_ids(rows(editor, project, view, page1)) == tasks[1:50] + [tasks[0]]
    print("Page 1 last | a new drop using the current next anchor succeeds", flush=True)


def repair(owner, editor, stale):
    project, view, tasks = new_project(owner, "Position normalization", 5)
    search = query()
    before = rows(owner, project, view, search)
    assert before == list(zip(tasks, [100, 200, 300, 400, 500]))
    editor.position(view, tasks[0], 0)
    surviving = rows(editor, project, view, search)
    assert task_ids(surviving) == tasks and surviving[0][1] > 250
    owner.position(view, tasks[-1], 250, snapshot=snapshot(project, search, before, 2), status=stale)
    actual = rows(editor, project, view, search)
    if stale == 409:
        assert actual == surviving
    else:
        assert task_ids(actual) == [tasks[-1], *tasks[:-1]]
    print("Position normalization | unchanged IDs and order, all stored positions changed |", stale, flush=True)


def filtered(owner, editor, reader, stale):
    project, view, (a, hidden, b, c, x) = new_project(owner, "Open work", 5, unfiltered=True)
    owner.done(hidden, True)
    search = query(filter="done = false")
    before = rows(owner, project, view, search)
    assert task_ids(before) == [a, b, c, x]
    editor.position(view, hidden, 50)
    assert rows(owner, project, view, search) == before
    owner.position(view, x, 350, snapshot=snapshot(project, search, before, 2))
    after = rows(editor, project, view, search)
    assert task_ids(after) == [a, b, x, c]
    assert rows(editor, project, view, query())[0] == (hidden, 50)
    assert rows(reader, project, view, search) == after
    reader.position(view, x, 250, snapshot=snapshot(project, search, after, 1), status=403)
    assert rows(owner, project, view, search) == after
    print("Open-only filter | hidden task move does not block a valid drag, reader is denied", flush=True)

    editor.done(b, True)
    surviving = rows(editor, project, view, search)
    assert task_ids(surviving) == [a, x, c]
    owner.position(view, x, 250, snapshot=snapshot(project, search, after, 1), status=stale)
    actual = rows(editor, project, view, search)
    if stale == 409:
        assert actual == surviving
    else:
        assert dict(actual)[x] == 250 and actual != surviving
    print("Open-only filter | another writer completed an on-page task |", stale, flush=True)


def saved_filter(owner, editor, stale):
    project, _, (a, b, c, x) = new_project(owner, "Saved filter source", 4)
    saved = owner.request("POST", "/filters", {"title": "Field open tasks",
                          "filters": {"filter": f"project = {project} && done = false"}}, status=201)
    virtual = -saved["id"] - 1
    view = list_view(owner, virtual)
    for index, task in enumerate((a, b, c, x)):
        owner.position(view, task, (index + 1) * 100)
    search = query()
    before = rows(owner, virtual, view, search)
    assert task_ids(before) == [a, b, c, x]
    owner.position(view, x, 250, snapshot=snapshot(virtual, search, before, 2))
    after = rows(owner, virtual, view, search)
    assert task_ids(after) == [a, b, x, c]
    editor.done(b, True)
    surviving = rows(owner, virtual, view, search)
    assert task_ids(surviving) == [a, x, c]
    owner.position(view, x, 150, snapshot=snapshot(virtual, search, after, 1), status=stale)
    actual = rows(owner, virtual, view, search)
    if stale == 409:
        assert actual == surviving
    else:
        assert dict(actual)[x] == 150 and actual != surviving
    print("Saved filter | own live projection succeeds, changed membership checked |", stale, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", help="already built candidate bundle in the experiment directory")
    parser.add_argument("--expect", choices=("guarded", "unguarded"), default="guarded")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    web = preview_root(args.bundle)
    stale = 409 if args.expect == "guarded" else 200
    print("Server", digest(candidate_binary()), flush=True)
    print("HTTP steps", digest(__file__), flush=True)
    with app_copy("candidate", web) as (origin, _), ExitStack() as stack:
        owner, editor, reader = (Actor(stack, origin, name) for name in ("reader", "editor", "mapper"))
        assert len({owner.id, editor.id, reader.id}) == 3
        boundary(owner, editor, stale)
        repair(owner, editor, stale)
        filtered(owner, editor, reader, stale)
        saved_filter(owner, editor, stale)
    return 0


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, terminate)
    raise SystemExit(main())
