"""Independent python-caldav 1.3.9 interop. Only run with tools/rewrite/lab."""
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from importlib.metadata import version
from ipaddress import ip_address
import logging
import os
from pathlib import Path
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
import time
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from caldav import DAVClient
from caldav.lib.error import AuthorizationError, NotFoundError
from caldav.lib.vcal import create_ical
import icalendar
from requests.adapters import HTTPAdapter

from identity_contract import login, user
from restore import compose, created, database, dump, lab, new, old, restore, verify_lab
from traffic_http import candidate, sql
from versions_contract import Account, Site

ZONE = "Europe/Berlin"

MINT = "/user/settings/token/caldav"
START = datetime(2028, 6, 6, 10, 15, tzinfo=ZoneInfo("Asia/Shanghai"))
DUE = START + timedelta(minutes=90)
DAY = START.date()
WEEKLY = {"FREQ": "WEEKLY", "INTERVAL": 2}
ARTICLE = "中文 **bold** 文本，含分号; 逗号, 和符号 &\n\n" + "折行测试" * 24
HEADER = {"Content-Type": "text/calendar; charset=utf-8"}


class CalendarOnly(HTTPAdapter):
    """Refuse redirects, proxies and URLs outside this one fixture before any I/O."""

    def __init__(self, base):
        super().__init__()
        origin = urlsplit(base)
        assert origin.scheme == "http" and ip_address(origin.hostname).is_private
        self.origin = origin.netloc
        self.history = []

    def send(self, request, **kwargs):
        url = urlsplit(request.url)
        assert url.netloc == self.origin and url.scheme == "http"
        assert not kwargs.get("proxies") and (url.path == "/dav" or url.path.startswith("/dav/"))
        response = super().send(request, **kwargs)
        assert not response.is_redirect
        self.history.append((request.method, response.status_code))
        return response


@contextmanager
def connect(site, account, credential):
    url = site.host.removesuffix("/api") + "/dav/"
    with DAVClient(url=url, username=account.name, password=credential["token"], timeout=14) as client:
        client.session.trust_env = False
        adapter = CalendarOnly(url)
        client.session.mount("http://", adapter)
        client.session.mount("https://", adapter)
        assert client.check_cdav_support()
        assert adapter.history[0] == ("PROPFIND", 401)
        assert ("PROPFIND", 207) in adapter.history
        yield client


def discover(client, project):
    found = [c for c in client.principal().calendars() if c.url.path.rstrip("/") == "/dav" + project]
    assert len(found) == 1
    return found[0]


def check(client, url, method, status, data="", **headers):
    # The high-level save() can retry on an error and does not send If-Match.
    # Use the same client's request method for explicit preconditions and denials.
    fields = HEADER.copy() if method == "PUT" else {}
    fields.update(headers)
    try:
        response = client.request(url, method, data, fields)
    except AuthorizationError:
        assert status in (401, 403)
        response = None
    else:
        assert response.status == status, (method, status, response.status)
        if status >= 400:
            assert "VTODO" not in str(response.raw) and "bold" not in str(response.raw)
    assert client.session.get_adapter(str(url)).history[-1] == (method, status)
    return response


def account(site):
    uid, details = user(site)
    token, _ = login(site, details)
    return Account(uid, details["username"], token)


def set_field(obj, key, value):
    comp = obj.icalendar_component
    comp.pop(key, None)
    comp.add(key, value)


def ids(items):
    result = [str(x.icalendar_component["UID"]) for x in items]
    assert len(set(result)) == len(result)
    return set(result)


def state(db, project):
    pid = int(project.rsplit("/", 1)[1])
    return sql(db, f"SELECT id, xmin, updated, deleted_at FROM tasks WHERE project_id={pid} ORDER BY id")


def rest(site, project, title):
    tasks = site(project + "/tasks?per_page=100")["items"]
    one, = (t for t in tasks if t["title"] == title)
    return one


def timed(cal, uid, shift=0):
    obj = cal.todo_by_uid(uid)
    fields = obj.icalendar_component
    assert fields.decoded("dtstart") == START + timedelta(days=shift)
    assert fields.decoded("due") == DUE + timedelta(days=shift)
    assert fields["STATUS"] == "NEEDS-ACTION" and "COMPLETED" not in fields
    assert fields["DESCRIPTION"] == ARTICLE
    if uid == "fortnight":
        assert fields["RRULE"]["FREQ"] == ["WEEKLY"] and fields["RRULE"]["INTERVAL"] == [2]
    return obj


def civil(cal, uid):
    obj = cal.todo_by_uid(uid)
    fields = obj.icalendar_component
    assert fields.decoded("dtstart") == DAY and fields.decoded("duration") == timedelta(days=3)
    assert "DUE" not in fields and "DTEND" not in fields
    return obj


def reject_only_due(cal, legacy):
    key = "due-without-start"
    body = create_ical(objtype="VTODO", uid=key, summary=key, due=DAY)
    url = cal.url.join(key + ".ics")
    check(cal.client, url, "PUT", 500 if legacy else 400, body)
    check(cal.client, url, "GET", 404)


def legacy_create(go, project, cal):
    cal.save_todo(uid="morning", summary="甲方，早会", description=ARTICLE, dtstart=START, due=DUE, rrule=WEEKLY)
    assert "RRULE" not in timed(cal, "morning").icalendar_component
    prior = rest(go, project, "甲方，早会")
    assert prior["repeat_after"] == 0 and prior["repeat_mode"] == 0
    assert "<strong>bold</strong>" in prior["description"]
    cal.save_todo(uid="civil", summary="三日全天", dtstart=DAY, due=DAY + timedelta(days=3))
    civil(cal, "civil")
    reject_only_due(cal, True)
    assert ids(cal.search(todo=True, summary="unmatched", include_completed=True)) == {"morning", "civil"}
    print("ok • .81 native creation, folded Markdown, TZID and DATE span, ignored RRULE and query filter")
    return prior


def queries(cal):
    def search(**kwargs):
        return ids(cal.search(todo=True, include_completed=True, expand=False, **kwargs))

    def window(a, b):
        return search(start=datetime.fromisoformat(a).replace(tzinfo=UTC),
                      end=datetime.fromisoformat(b).replace(tzinfo=UTC))

    all_rows = {"morning", "civil", "fortnight", "monthly"}
    assert search() == all_rows
    assert search(summary="unmatched") == set()
    assert search(uid="fort") == {"fortnight"}
    # python-caldav 1.3.9 explicitly requests i;octet (case sensitive).
    assert search(summary="MONTHLY") == set()
    assert search(summary="Monthly") == {"monthly"}
    assert search(description="分号; 逗号,") == {"morning", "fortnight"}
    assert search(no_description=True) == {"civil", "monthly"}
    assert search(summary="Monthly", description="bold") == set()
    assert window("2028-06-05", "2028-06-06") == set()
    assert window("2028-06-06T02:15:00", "2028-06-06T03:45:00") == all_rows
    assert window("2028-06-08", "2028-06-09") == {"civil", "monthly"}
    assert window("2028-06-09", "2028-06-10") == set()
    assert window("2028-06-20", "2028-06-21") == {"fortnight"}
    assert window("2028-07-07", "2028-07-08") == {"monthly"}
    assert window("2028-07-09", "2028-07-10") == set()
    assert ids(cal.todos()) == all_rows
    assert ids(cal.calendar_multiget([cal.todo_by_uid(k).url for k in ("monthly", "morning")])) == {"monthly", "morning"}
    print("ok • native UID, text, absence, multiget, UTC window, civil end, monthly and fixed intervals")


def candidate_create(db, rust, project, cal, prior):
    first = timed(cal, "morning")
    set_field(first, "SUMMARY", "保留正文")
    first.save()
    assert rest(rust, project, "保留正文")["description"] == prior["description"]
    original = civil(cal, "civil")
    set_field(original, "SUMMARY", "三日计划")
    original.save()
    civil(cal, "civil")
    reject_only_due(cal, False)
    cal.save_todo(uid="fortnight", summary="Biweekly", description=ARTICLE, dtstart=START, due=DUE, rrule=WEEKLY)
    timed(cal, "fortnight")
    assert rest(rust, project, "Biweekly")["repeat_after"] == 14 * 86400
    cal.save_todo(uid="monthly", summary="Monthly", dtstart=DAY, duration=timedelta(days=3),
                  rrule={"FREQ": "MONTHLY", "BYMONTHDAY": 6})
    month = civil(cal, "monthly")
    assert month.icalendar_component["RRULE"]["BYMONTHDAY"] == [6]
    set_field(month, "SUMMARY", "Monthly updated")
    month.save()
    assert rest(rust, project, "Monthly updated")["repeat_mode"] == 1
    print("ok • .81 → Rust title-only saves preserve HTML, local civil span and UTC instants")
    queries(cal)

    before = state(db, project)
    for extra in (
        {"rrule": {"FREQ": "MONTHLY", "BYMONTHDAY": 16}},
        {"rrule": {"FREQ": "WEEKLY", "COUNT": 4}},
        {"rrule": WEEKLY, "exdate": DAY + timedelta(days=14)},
        {"rdate": DAY + timedelta(days=2)},
    ):
        for key in ("monthly", "must-not-create"):
            body = create_ical(objtype="VTODO", uid=key, summary="do not apply", dtstart=DAY, **extra)
            check(cal.client, cal.url.join(key + ".ics"), "PUT", 501, body)
    assert state(db, project) == before
    assert civil(cal, "monthly").icalendar_component["SUMMARY"] == "Monthly updated"
    print("ok • eight unsupported recurrence writes leave all task versions intact, no stray creation")


def conflicts(db, site, project, cal):
    todo = cal.todo_by_uid("morning")
    client = cal.client
    held = check(client, todo.url, "GET", 200).headers["ETag"]
    check(client, todo.url, "GET", 200 if site.legacy else 304, **{"If-None-Match": held})
    # Both servers use a seconds-only task tag. Cross that boundary before the
    # successful edit so a second reader is demonstrably stale.
    time.sleep(1.05)
    stale = todo.data
    set_field(todo, "SUMMARY", "旧端修订" if site.legacy else "新端修订")
    check(client, todo.url, "PUT", 201, todo.data, **{"If-Match": held})
    current = check(client, todo.url, "GET", 200).headers["ETag"]
    assert current != held
    before = state(db, project)
    check(client, todo.url, "PUT", 412, stale, **{"If-None-Match": "*"})
    check(client, todo.url, "PUT", 412, stale, **{"If-Match": held})
    check(client, todo.url, "DELETE", 412, **{"If-Match": held})
    assert state(db, project) == before
    assert timed(cal, "morning").icalendar_component["SUMMARY"] == todo.icalendar_component["SUMMARY"]
    print("ok • %s conditional update, stale PUT/DELETE and duplicate create refused" %
          (".81" if site.legacy else "Rust"))


def member_access(db, site, project, member, secret):
    path = project + "/users/" + member.name
    site.grant(project, member, 0)
    with connect(site, member, secret) as client:
        cal = discover(client, project)
        item = timed(cal, "morning")
        tag = check(client, item.url, "GET", 200).headers["ETag"]
        check(client, item.url, "PUT", 403, item.data)
        check(client, item.url, "DELETE", 403)
        site(path, {"permission": 1}, method="PUT")
        set_field(item, "SUMMARY", "授权后编辑")
        check(client, item.url, "PUT", 201, item.data, **{"If-Match": tag})
        assert timed(cal, "morning").icalendar_component["SUMMARY"] == "授权后编辑"
        site(path, {"permission": 0}, method="PUT")
        check(client, item.url, "PUT", 403, item.data)
        site(path, method="DELETE", code=204)
        before = state(db, project)
        check(client, item.url, "GET", 404, **{"If-None-Match": tag})
        check(client, item.url, "PUT", 404 if site.legacy else 403, item.data)
        check(client, item.url, "DELETE", 404 if site.legacy else 403)
        assert not any(c.url.path.rstrip("/") == "/dav" + project for c in client.principal().calendars())
        assert state(db, project) == before
    print("ok • %s same client read-only → write → read-only → revoked, stale cache cannot grant access" %
          (".81" if site.legacy else "Rust"))


def completion(site, cal, project):
    obj = timed(cal, "fortnight")
    obj.complete(completion_timestamp=datetime.now(UTC), handle_rrule=False)
    again = timed(cal, "fortnight", shift=14)
    again.save()
    timed(cal, "fortnight", shift=14)
    assert not rest(site, project, "Biweekly")["done"]
    item = cal.save_todo(uid="single", summary="One-time", dtstart=START)
    item.complete(completion_timestamp=datetime.now(UTC))
    assert "single" not in ids(cal.todos())
    assert "single" in ids(cal.todos(include_completed=True))
    assert cal.todo_by_uid("single").icalendar_component["STATUS"] == "COMPLETED"
    item.uncomplete()
    assert "single" in ids(cal.todos())
    print("ok • one completion advances a fortnight once, ordinary completion and undo match pending list")


def boundaries(db, site, client):
    project = "/projects/" + str(site.add("/projects", title="Month boundaries"))
    cal = discover(client, project)
    item = cal.save_todo(uid="leap", summary="Leap month", dtstart=date(2028, 1, 31),
                         duration=timedelta(days=2), rrule={"FREQ": "MONTHLY", "BYMONTHDAY": 31})
    item.complete(completion_timestamp=datetime.now(UTC))
    leap = cal.todo_by_uid("leap")
    assert leap.icalendar_component.decoded("dtstart") == date(2028, 2, 29)
    assert leap.icalendar_component.decoded("duration") == timedelta(days=2)
    assert leap.icalendar_component["RRULE"]["BYMONTHDAY"] == [29]
    assert leap.icalendar_component["STATUS"] == "NEEDS-ACTION"
    # A partial PUT without DTSTART must compare against the locked task.
    for day, expected in ((29, 201), (31, 501)):
        before = state(db, project)
        body = create_ical(objtype="VTODO", uid="leap", summary="Edited leap month",
                           rrule={"FREQ": "MONTHLY", "BYMONTHDAY": day})
        check(client, leap.url, "PUT", expected, body)
        assert (state(db, project) == before) == (expected == 501)

    tid = site.add(project + "/tasks", title="From completion", repeat_mode=2, repeat_after=7200,
                   due_date="2000-01-01T00:00:00Z", start_date="1999-12-31T23:00:00Z")
    relative, = cal.search(todo=True, summary="From completion", include_completed=True)
    relative.save()
    assert site(f"/tasks/{tid}")["repeat_mode"] == 2
    relative.complete(completion_timestamp=datetime.now(UTC))
    saved = site(f"/tasks/{tid}")
    assert saved["repeat_mode"] == 2 and not saved["done"] and saved["repeat_after"] == 7200
    due = datetime.fromisoformat(saved["due_date"])
    assert due - datetime.fromisoformat(saved["done_at"]) == timedelta(hours=2)
    assert due - datetime.fromisoformat(saved["start_date"]) == timedelta(hours=1)
    print("ok • leap-year month clamp, partial BYMONTHDAY, repeat-from-completion and duration")
    return project, tid


def formats(site, cal, obj):
    client = cal.client
    expected = 1 if site.legacy else 0
    for window in ({}, {"start": datetime(2028, 6, 5, tzinfo=UTC), "end": datetime(2028, 6, 7, tzinfo=UTC)}):
        events = cal.search(event=True, expand=False, **window)
        assert len(events) == expected
        assert all("BEGIN:VTODO" in entry.data for entry in events)
    for media in ("text/calendar; charset=utf-8", "text/plain"):
        check(client, obj.url, "PUT", 201, obj.data, **{"Content-Type": media})
    result = check(client, obj.url, "GET", 200)
    assert result.headers["Content-Type"] == (
        "text/calendar; component=vcalendar" if site.legacy else "text/calendar; charset=utf-8")
    assert len(icalendar.Calendar.from_ical(result.raw).walk("VTODO")) == 1
    # icalendar 6.0.1's file-viewing CLI prints VEVENT components only.
    with NamedTemporaryFile(suffix=".ics") as local:
        local.write(result.raw)
        local.flush()
        command = subprocess.run(
            [sys.executable, "-B", "-m", "icalendar.cli", local.name],
            env={k: os.environ[k] for k in ("PATH", "LD_LIBRARY_PATH", "PYTHONNOUSERSITE") if k in os.environ},
            capture_output=True, timeout=10, check=True)
        assert not command.stdout
    query = str(cal.build_search_xml_query(todo=True)[0])
    for media in ("text/xml", "application/xml", "text/plain"):
        res = check(client, cal.url, "REPORT", 207, query, **{"Content-Type": media, "Depth": "1"})
        assert res.headers["Content-Type"] == (
            "text/xml; charset=utf-8" if site.legacy else "application/xml; charset=utf-8")
        assert len(res.tree.findall("{DAV:}response")) == 1
    print("ok • %s event probes, iCalendar file and CLI, text/plain compatibility and XML responses" %
          (".81" if site.legacy else "Rust"))


def delta(site, client, key):
    # A separate collection avoids tombstones from another test in the same
    # seconds-wide sync window. Only assert the changed and removed URLs.
    project = "/projects/" + str(site.add("/projects", title="Client inbox"))
    cal = discover(client, project)
    gone = cal.save_todo(uid=key, summary="Temporary", dtstart=START)
    formats(site, cal, gone)
    saved = cal.save_todo(uid=key + "-stay", summary="Keep")
    snapshot = cal.objects_by_sync_token(load_objects=True)
    assert ids(snapshot) == {key, key + "-stay"}
    token = snapshot.sync_token
    assert token.startswith('data:,"')
    time.sleep(1.05)
    set_field(saved, "SUMMARY", "Kept after sync")
    saved.save()
    gone.delete()
    changed, deleted = snapshot.sync()
    assert ids(changed) == {key + "-stay"} and len(deleted) == 1
    assert deleted[0].url.path == gone.url.path
    assert ids(snapshot) == {key + "-stay"}
    assert changed[0].icalendar_component["SUMMARY"] == "Kept after sync"
    print("ok • %s native incremental sync consumed one edit and one removal" %
          (".81" if site.legacy else "Rust"))
    return project, key, token


def replay(client, saved):
    project, key, token = saved
    cal = discover(client, project)
    changes = cal.objects_by_sync_token(token)
    assert {obj.url.path.rsplit("/", 1)[1] for obj in changes} == {key + ".ics", key + "-stay.ics"}
    check(client, cal.url.join(key + ".ics"), "GET", 404)
    assert cal.todo_by_uid(key + "-stay").icalendar_component["SUMMARY"] == "Kept after sync"


@contextmanager
def berlin_legacy(db):
    assert db in created
    container = subprocess.check_output([
        *compose, "run", "--rm", "--pull", "never", "--no-deps", "-d",
        "-e", "ASTERING_DATABASE_DATABASE=" + db, "-e", "ASTERING_SERVICE_TIMEZONE=" + ZONE, "baseline",
    ], text=True).strip()
    try:
        host = f'http://{lab["address"](container)}:3456/api'
        lab["wait_for_service"](host)
        yield host
    finally:
        subprocess.run(["docker", "stop", "-t", "10", container], check=True, stdout=subprocess.DEVNULL)


def floating(cal, legacy):
    # save_todo converts naive dates using the Python host's local zone.
    # icalendar.Todo retains real floating DATE-TIMEs on the wire.
    for label, local, utc in (
        ("summer", datetime(2028, 6, 6, 8, 15), "2028-06-06T06:15:00Z"),
        ("winter", datetime(2028, 1, 6, 8, 15), "2028-01-06T07:15:00Z"),
        ("shanghai", datetime(2028, 6, 6, 8, 15, tzinfo=ZoneInfo("Asia/Shanghai")), "2028-06-06T00:15:00Z"),
        ("utc", datetime(2028, 6, 6, 8, 15, tzinfo=UTC), "2028-06-06T08:15:00Z"),
        ("spring", datetime(2028, 3, 26, 2, 15), "2028-03-26T01:15:00Z" if legacy else None),
        ("fall", datetime(2028, 10, 29, 2, 15), "2028-10-29T01:15:00Z" if legacy else "2028-10-29T00:15:00Z"),
    ):
        uid = ("old-" if legacy else "new-") + label
        url = cal.url.join(uid + ".ics")
        doc, todo = icalendar.Calendar(), icalendar.Todo()
        doc.add("version", "2.0")
        doc.add("prodid", "-//Astering laboratory//EN")
        todo.add("uid", uid)
        todo.add("summary", uid)
        todo.add("dtstart", local)
        doc.add_component(todo)
        if utc is None:
            check(cal.client, url, "PUT", 400, doc.to_ical())
            check(cal.client, url, "GET", 404)
        else:
            check(cal.client, url, "PUT", 201, doc.to_ical())
            assert cal.todo_by_uid(uid).icalendar_component.decoded("dtstart") == datetime.fromisoformat(utc)


def zone_boundary(db, files, owner, secret):
    expected = {
        "start-only": dict(repeat_mode=1, start_date="2028-01-31T12:15:00Z"),
        "due-only": dict(repeat_mode=1, due_date="2028-02-29T13:15:00Z"),
        "split": dict(repeat_mode=1, start_date="2028-01-30T12:15:00Z", due_date="2028-01-31T02:15:00Z"),
        "east": dict(repeat_mode=1, start_date="2028-01-30T12:15:00Z", due_date="2028-01-31T23:15:00Z"),
        "civil": dict(repeat_mode=1, all_day=True, all_day_start="2028-01-31",
                      all_day_end="2028-02-02", due_date="2028-02-01T04:15:00Z"),
        "year": dict(repeat_after=31536000, start_date="2028-02-29T12:15:00Z", due_date="2028-02-29T13:15:00Z"),
    }
    days = {"start-only": 1, "due-only": 29, "split": 31, "east": 1, "civil": 31}
    with berlin_legacy(db) as host:
        go = Site(host, owner, True)
        project = "/projects/" + str(go.add("/projects", title="Berlin clock"))
        with connect(go, owner, secret) as client:
            cal = discover(client, project)
            for label, fields in expected.items():
                go.add(project + "/tasks", title=label, **fields)
            docs = {str(x.icalendar_component["SUMMARY"]): x for x in cal.todos(include_completed=True)}
            assert docs.keys() == expected.keys()
            for label, day in days.items():
                assert docs[label].icalendar_component["RRULE"]["BYMONTHDAY"] == [day]
            assert docs["year"].icalendar_component["RRULE"]["INTERVAL"] == [365]
            floating(cal, True)
    with candidate(db, files, SERVICE_TIMEZONE=ZONE) as host:
        rust = Site(host + "/api", owner)
        with connect(rust, owner, secret) as client:
            cal = discover(client, project)
            for label, obj in docs.items():
                url = cal.url.join(obj.url.path.rsplit("/", 1)[1])
                check(client, url, "PUT", 201, obj.data)
                now = cal.todo_by_uid(obj.icalendar_component["UID"]).icalendar_component
                if label == "year":
                    assert now["RRULE"]["FREQ"] == ["DAILY"] and now["RRULE"]["INTERVAL"] == [365]
                else:
                    assert now["RRULE"]["BYMONTHDAY"] == [29 if label == "due-only" else 31]
                row = rest(rust, project, label)
                assert all(row[field] == value for field, value in expected[label].items())
            before = state(db, project)
            for label in ("start-only", "east"):
                item = docs[label]
                set_field(item, "dtstart", datetime(2028, 1, 27, 8, tzinfo=UTC))
                check(client, cal.url.join(item.url.path.rsplit("/", 1)[1]), "PUT", 501, item.data)
            yearly = create_ical(objtype="VTODO", uid="yearly", summary="Invalid", dtstart=DAY,
                                 rrule={"FREQ": "YEARLY"})
            check(client, cal.url.join("yearly.ics"), "PUT", 400, yearly)
            assert state(db, project) == before
            print("ok • .81 monthly and 365-day exports replay with unchanged dates, changed anchors rejected")
            floating(cal, False)
            print("ok • Berlin floating times, seasonal offsets, explicit Asia/Shanghai and UTC, DST gap and fold")


def run(db, files):
    with old(db, files) as host:
        owner, member = account(host), account(host)
        go = Site(host, owner, True)
        project = "/projects/" + str(go.add("/projects", title="星群 & Calendar"))
        old_key = go(MINT, method="POST", code=201)
        reader_key = go(MINT, method="POST", code=201, actor=member)
        with connect(go, owner, old_key) as client:
            cal = discover(client, project)
            prior = legacy_create(go, project, cal)
            conflicts(db, go, project, cal)
            legacy_delta = delta(go, client, "old")
        member_access(db, go, project, member, reader_key)

    with new(db, files) as host:
        rust = Site(host, owner)
        new_key = rust(MINT, method="POST", code=201)
        with connect(rust, owner, old_key) as client:
            cal = discover(client, project)
            replay(client, legacy_delta)
            candidate_create(db, rust, project, cal, prior)
            conflicts(db, rust, project, cal)
            completion(rust, cal, project)
            special, tid = boundaries(db, rust, client)
            new_delta = delta(rust, client, "new")
            member_access(db, rust, project, member, reader_key)
            rust(MINT + "/" + str(old_key["id"]), code=204, method="DELETE")
            check(client, cal.url, "GET", 401)
            print("ok • .81 app credential revoked immediately on the same Rust client")

    with old(db, files) as host:
        go = Site(host, owner, True)
        with connect(go, owner, new_key) as client:
            cal = discover(client, project)
            replay(client, new_delta)
            month = discover(client, special).todo_by_uid("leap").icalendar_component
            assert month.decoded("dtstart") == date(2028, 2, 29) and month["RRULE"]["BYMONTHDAY"] == [29]
            assert go(f"/tasks/{tid}")["repeat_mode"] == 2
            timed(cal, "morning")
            assert rest(go, project, "授权后编辑")["description"] == prior["description"]
            assert civil(cal, "monthly").icalendar_component["RRULE"]["BYMONTHDAY"] == [6]
            obj = timed(cal, "fortnight", shift=14)
            set_field(obj, "SUMMARY", "旧端再次保存")
            obj.save()
            timed(cal, "fortnight", shift=14)
            assert rest(go, project, "旧端再次保存")["repeat_after"] == 14 * 86400
            cal.todo_by_uid("single").delete()
            print("ok • rollback .81 consumes Rust token, sync tombstone, recurrence, article and edit")

    with new(db, files) as host:
        rust = Site(host, owner)
        with connect(rust, owner, new_key) as client:
            cal = discover(client, project)
            assert ids(cal.todos(include_completed=True)) == {"morning", "civil", "fortnight", "monthly"}
            assert timed(cal, "fortnight", shift=14).icalendar_component["SUMMARY"] == "旧端再次保存"
            try:
                cal.todo_by_uid("single")
            except NotFoundError:
                pass
            else:
                raise AssertionError("deleted task returned after restart")
            print("ok • restart Rust retains downgrade edits and deletion without duplicating tasks")
    zone_boundary(db, files, owner, new_key)


def main():
    os.umask(0o077)
    logging.disable(logging.CRITICAL)
    assert version("caldav") == "1.3.9" and version("icalendar") == "6.0.1"
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        base, files = Path(work) / "base", Path(work) / "files"
        restore(db, base, dump("reference", base))
        base.unlink()
        files.mkdir()
        run(db, files)


if __name__ == "__main__":
    main()
