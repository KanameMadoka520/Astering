"""Private account retirement, household handover and loopback mail compatibility."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
import os
from pathlib import Path
import re
import secrets
from tempfile import TemporaryDirectory
import time

from identity_contract import login
from record_contention import compete
from recovery_contract import (fixture, mail, old_server, proofs, relay, request, request_reset,
                               snapshot, unpack)
from restore import ROOT, database, dump, lab, restore, verify_lab
from traffic_http import candidate, sql

BASE = "/user/deletion/"
APPLY = BASE + "request"
CONFIRM = BASE + "confirm"
CANCEL = BASE + "cancel"


@contextmanager
def new_server(db, root):
    with relay() as channel, candidate(db, root, JOBS_MAIL="1", MAILER_QUEUETIMEOUT="1",
                                      **mail(channel.server_address[1])) as server:
        yield server + "/api", channel


@dataclass(repr=False)
class Account:
    uid: int
    name: str
    address: str
    password: str
    key: str

    def send(self, base, path, body=None, **options):
        return request(base, path, body, self.key, **options)

    def verify(self, base, path, **options):
        return self.send(base, path, {"password": self.password}, **options)

    def create(self, base, path, **data):
        return self.send(base, path, data, code=201).json()["id"]


def account(db, host, channel, peer):
    uid, details, address = fixture(db, host, channel, peer)
    key, _ = login(peer, details)
    return Account(uid, details["username"], address, details["password"], key)


def letter(channel, actor, modern):
    message = channel.messages.get(timeout=10)
    to, text = unpack(message)
    assert to == actor.address and actor.password not in text and actor.key not in text
    links = re.findall(r"(https?://[^\s<>]+)#accountDeletionConfirm=([a-zA-Z0-9_-]+)", text)
    assert len(links) == 1
    base, proof = links[0]
    assert base.rstrip("/") == lab["ORIGIN"].rstrip("/")
    assert proof not in str(message["Subject"]) and "delet" in str(message["Subject"]).lower()
    body = text.replace(proof, "")
    assert "delet" in body.lower() and "\ufffd" not in body and "24" in body
    if modern:
        assert "确认注销" in str(message["Subject"]) and "取消注销" in body and "72" in body
        assert "cancel deletion" in body and "24 hours" in body and "72 hours" in body
    else:
        assert "3" in body
    return proof


def apply(actor, base, channel, modern=True, version=2):
    reply = actor.verify(base, APPLY, version=version, code=204 if version == 2 else 200)
    if version == 2:
        assert not reply.content
    else:
        assert reply.json()["message"]
    return letter(channel, actor, modern)


def check_status(reply, expected, code=None):
    assert reply.status_code == expected, (expected, reply.status_code)
    if code is not None:
        assert reply.json().get("code") == code, (code, reply.json().get("code"))
    if expected == 204:
        assert not reply.content


def confirm(actor, base, link, status=204, code=None, version=2):
    reply = actor.send(base, CONFIRM, {"token": link}, version=version, code=status)
    check_status(reply, status, code)


def cancel(actor, base, version=2):
    check_status(actor.verify(base, CANCEL, code=204, version=version), 204)


def active(db, actor, pending):
    observed = sql(db, f"""SELECT CASE
        WHEN deletion_scheduled_at-(clock_timestamp() AT TIME ZONE 'UTC') BETWEEN
          interval '71 hours 58 minutes' AND interval '72 hours 1 minute' THEN 'scheduled'
        WHEN deletion_scheduled_at IS NULL AND deletion_last_reminder_sent IS NULL THEN 'none'
        ELSE 'unexpected' END FROM users WHERE id={actor.uid}""")
    assert observed == ("scheduled" if pending else "none"), observed


def invalid(db, host, channel, peer):
    for version in (1, 2):
        actor = account(db, host, channel, peer)
        before = snapshot(db, actor.uid)
        for action in (CONFIRM, CANCEL, APPLY):
            key = "token" if action == CONFIRM else "password"
            unauthorized = request(host, action, {}, version=version, code=None)
            assert unauthorized.status_code == 401
            shape = (400,) if version == 1 else (422,)
            missing = (412, 2002) if version == 1 else ((422,) if action == CONFIRM else (403, 1011))
            extra = (400, 1028) if action == CONFIRM else (403, 1011)
            for data, result in (({}, missing), ({key: None}, missing), ({key: 1}, shape), (["x"], shape),
                                 ({key: "x", "extra": 1}, extra if version == 1 else shape)):
                check_status(actor.send(host, action, data, version=version, code=None), *result)
        assert before == snapshot(db, actor.uid)
        active(db, actor, False)
        assert channel.messages.empty()
    print("PASS 316 317 318 v1/v2 invalid input, anonymous access and no side effects")


def cross(db, host, channel, peer, baseline):
    other = account(db, host, channel, peer)
    for version in (1, 2):
        actor = account(db, host, channel, peer)
        reset = request_reset(host, channel, actor.address)
        one = apply(actor, host, channel, not baseline, version)
        two = apply(actor, host, channel, not baseline, version)
        assert one != two
        active(db, actor, False)
        # .81 keeps unconfirmed links across repeated requests and even
        # cancellation. Rust explicitly revokes every outstanding link.
        if baseline:
            proofs(db, actor.uid, 3, one, two)
        else:
            proofs(db, actor.uid, 3, two)
        cancel(actor, host, version)
        if baseline:
            proofs(db, actor.uid, 3, one, two)
        cancel(actor, peer, version)
        proofs(db, actor.uid, 3)
        confirm(actor, peer, two, 400, 1028, version)
        fresh = apply(actor, host, channel, not baseline, version)
        confirm(other, peer, fresh, 403, 1029, version)
        confirm(actor, peer, reset, 400, 1028, version)
        active(db, other, False)
        proofs(db, actor.uid, 3, fresh)
        confirm(actor, peer, fresh, version=version)
        active(db, actor, True)
        confirm(actor, host, fresh, 400, 1028, version)
        for endpoint in (host, peer):
            profile = actor.send(endpoint, "/user", method="GET").json()
            assert not profile["deletion_scheduled_at"].startswith("0001-")
        sql(db, f"UPDATE users SET deletion_last_reminder_sent=now() WHERE id={actor.uid}")
        cancel(actor, host, version)
        active(db, actor, False)
        cancel(actor, peer, version)
        active(db, actor, False)
        proofs(db, actor.uid, 3)
        proofs(db, actor.uid, 1, reset)
        assert channel.messages.empty()
    print("PASS 316 317 318 v1/v2 signed-in swap, real mail, ownership, 72 hours, repeat, replay and cancellation")


def parallel(db, root, app, smtp):
    actor = account(db, app, smtp, app)
    other = account(db, app, smtp, app)
    with new_server(db, root) as (peer, sink), ThreadPoolExecutor(2) as pool:
        def send(service, target, link):
            return target.send(service, CONFIRM, {"token": link}, code=None)
        expired = apply(actor, app, smtp)
        sql(db, f"UPDATE user_tokens SET created=now()-interval '25 hours' WHERE user_id={actor.uid} AND kind=3")
        confirm(actor, peer, expired, 400, 1028)
        active(db, actor, False)
        access = apply(actor, peer, sink)
        result = compete(pool, lambda: send(app, actor, access), lambda: send(peer, actor, access))
        assert sorted(r.status_code for r in result) == [204, 400]
        active(db, actor, True)
        cancel(actor, peer)
        access = apply(actor, app, smtp)
        response, _ = compete(pool, lambda: send(app, actor, access), lambda: cancel(actor, peer))
        assert response.status_code in (204, 400)
        active(db, actor, False)
        proofs(db, actor.uid, 3)
        confirm(actor, peer, access, 400, 1028)
        print("PASS 316 317 two independent instances, expiry, confirmation and cancellation races")
        left = apply(actor, app, smtp)
        right = apply(other, peer, sink)
        team = actor.create(app, "/teams", name="两位管理员")
        members = f"/teams/{team}/members"
        actor.send(app, members, {"username": other.name}, code=201)
        confirm(actor, peer, left, 409, 1053)
        assert actor.send(app, members + "/" + other.name + "/admin", {}).json()["admin"]
        replies = compete(pool, lambda: send(app, actor, left), lambda: send(peer, other, right))
        assert sorted(r.status_code for r in replies) == [204, 409]
        for owner, link, reply in zip((actor, other), (left, right), replies):
            active(db, owner, reply.status_code == 204)
            if reply.status_code == 409:
                check_status(reply, 409, 1053)
                proofs(db, owner.uid, 3, link)
        for owner in (actor, other):
            cancel(owner, peer)
        print("PASS 317 simultaneous scheduling cannot remove both active team administrators")


def identity_change(db, app, smtp):
    actor = account(db, app, smtp, app)
    sql(db, f"UPDATE users SET issuer='external-fixture' WHERE id={actor.uid}")
    for version in (1, 2):
        for action in (APPLY, CANCEL):
            for body in ({"password": None}, {"unexpected": True}):
                actor.send(app, action, body, code=422, version=version)
    proofs(db, actor.uid, 3)
    assert smtp.messages.empty()
    actor.send(app, APPLY, {}, code=204)
    proof = letter(smtp, actor, True)
    confirm(actor, app, proof)
    sql(db, f"UPDATE users SET issuer='local' WHERE id={actor.uid}")
    check_status(actor.send(app, CANCEL, {}, code=403), 403, 1011)
    active(db, actor, True)
    cancel(actor, app)
    active(db, actor, False)
    print("PASS 316 318 strict external confirmation, current local credentials required after issuer change")


def migrate(db):
    for name in ("0002_account_cleanup", "0005_notification_mail", "0006_account_warnings", "0013_compass_audience"):
        migration = ROOT / "server/migrations" / (name + ".up.sql")
        sql(db, "BEGIN;" + migration.read_text() + " COMMIT;")


def wait(db, predicate):
    for _ in range(60):
        if sql(db, "SELECT " + predicate) == "t":
            return
        time.sleep(.1)
    raise AssertionError("retirement worker did not reach expected state")


def reminders(db, root):
    with new_server(db, root) as (app, smtp):
        actor = account(db, app, smtp, app)
        other = account(db, app, smtp, app)
        for target in (actor, other):
            confirm(target, app, apply(target, app, smtp))
        sql(db, f"UPDATE users SET language='zh-CN',timezone='Asia/Shanghai' WHERE id={actor.uid}")
        deadline = sql(db, f"""SELECT to_char((deletion_scheduled_at AT TIME ZONE 'UTC') AT TIME ZONE
                          'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') FROM users WHERE id={actor.uid}""")
        assert sql(db, f"""SELECT count(*) FROM users WHERE deletion_scheduled_at>now() AND
                   id NOT IN ({actor.uid},{other.uid})""") == "0"
        with relay() as mailbox:
            config = dict(**mail(mailbox.server_address[1]), JOBS_ACCOUNT_WARNINGS="1",
                          NOTIFICATION_MAIL_CAPTURE="1")
            with candidate(db, root, **config):
                wait(db, "2=(SELECT count(*) FROM astering_account_warnings WHERE kind='deletion.3')")
            cancel(other, app)
            with candidate(db, root, JOBS_NOTIFICATION_MAIL="1", **config):
                wait(db, "NOT EXISTS(SELECT FROM astering_account_warnings WHERE finished_at IS NULL)")
                to, text = unpack(mailbox.messages.get(timeout=8))
                assert to == actor.address and "取消注销" in text and "Asia/Shanghai" in text
                assert deadline in text and "/user/settings/deletion" in text
                assert "accountDeletionConfirm" not in text and actor.password not in text
            assert mailbox.messages.empty()
        with candidate(db, root, SERVICE_ENABLEUSERDELETION="false", **mail(smtp.server_address[1])) as disabled:
            endpoint = disabled + "/api"
            actor.verify(endpoint, APPLY, code=404)
            cancel(actor, endpoint)
        active(db, actor, False)
        active(db, other, False)
        print("PASS 316 317 local deadline, cancellation suppresses queued mail, disabled applications still allow undo")


def household(db, root):
    with new_server(db, root) as (app, smtp), candidate(db, root) as offline:
        owner = account(db, app, smtp, app)
        partner = account(db, app, smtp, app)
        witness = account(db, app, smtp, app)
        # Keep collaboration traffic separate from the account SMTP worker.
        base = offline + "/api"
        bot = owner.create(base, "/user/bots", username="bot-" + secrets.token_hex(7))
        sibling = partner.create(base, "/user/bots", username="bot-" + secrets.token_hex(7))
        note = owner.create(base, "/notes", title="Personal", content="Discard")
        kept_note = partner.create(base, "/notes", title="Another member", content="Keep")
        own_space = owner.create(base, "/compass/spaces", title="Personal", theme="solar")
        private = owner.create(base, "/projects", title="个人项目")
        child = owner.create(base, "/projects", title="个人子项目", parent_project_id=private)
        personal = owner.create(base, f"/projects/{child}/tasks", title="个人日程")
        family = partner.create(base, "/projects", title="家庭事务")
        common = partner.create(base, f"/projects/{family}/tasks", title="轮值")
        access = apply(owner, app, smtp)

        def protected(error):
            check_status(owner.verify(app, APPLY, code=409), 409, error)
            confirm(owner, app, access, 409, error)
            proofs(db, owner.uid, 3, access)
            active(db, owner, False)

        sql(db, f"UPDATE users SET is_admin=true WHERE id={bot}")
        protected(1050)
        sql(db, f"UPDATE users SET is_admin=false WHERE id={bot}")
        owner.send(base, f"/projects/{private}/users", dict(username=partner.name, permission=1), code=201)
        protected(1051)
        owner.send(base, f"/projects/{private}/users/{partner.name}", method="DELETE", code=204)
        # Model a legacy mixed tree only for the guard, then restore its
        # original parent and closure before running either expiry worker.
        sql(db, f"UPDATE projects SET parent_project_id={family} WHERE id={child}")
        protected(1052)
        sql(db, f"UPDATE projects SET parent_project_id={private} WHERE id={child}")
        team = owner.create(base, "/teams", name="家庭协作")
        members = f"/teams/{team}/members"
        owner.send(base, members, dict(username=partner.name), code=201)
        protected(1053)
        assert owner.send(base, f"{members}/{partner.name}/admin", {}).json()["admin"]
        partner.send(base, f"/projects/{family}/teams", dict(team_id=team, permission=1), code=201)
        space = owner.create(base, "/compass/spaces", title="家庭资料", team_id=team, theme="ink")
        entry = owner.create(base, f"/compass/spaces/{space}/entries", title="轮值计划", state="active",
                             kind="principle", theme="inherit", content="Keep this")
        comment = owner.create(base, f"/tasks/{common}/comments", comment="交接完成")
        private_label = owner.create(base, "/labels", title="仅个人")
        shared_label = owner.create(base, "/labels", title="共享轮值")
        bot_label = owner.create(base, "/labels", title="机器人的私人标签")
        sql(db, f"UPDATE labels SET created_by_id={bot} WHERE id={bot_label}")
        retained = partner.create(base, "/labels", title="其他成员的私人标签")
        history = owner.create(base, "/labels", title="只在团队历史中使用")
        owner.send(base, f"/tasks/{personal}/labels", dict(label_id=private_label), code=201)
        owner.send(base, f"/tasks/{common}/labels", dict(label_id=shared_label), code=201)
        owner.send(base, f"/tasks/{common}/labels", dict(label_id=history), code=201)
        partner.send(base, f"/projects/{family}/versions", dict(name="轮值交接", request_id=secrets.token_hex(16)))
        owner.send(base, f"/tasks/{common}/labels/{history}", method="DELETE", code=204)
        assert sql(db, f"""SELECT count(*) FROM project_version_entities WHERE kind='label'
                             AND entity_id='{common}:{history}'""") == "1"
        print("PASS 317 318 recheck bot admin, shared project, mixed tree and team handover on request and confirmation")
        confirm(owner, app, access)
        confirm(witness, app, apply(witness, app, smtp))
        active(db, owner, True)
        assert partner.send(base, f"/teams/{team}", method="GET").json()["max_permission"] == 2
        check_status(partner.send(base, f"{members}/{partner.name}/admin", {}, code=400), 400, 6011)
        assert owner.send(base, f"/tasks/{personal}", method="GET").json()["id"] == personal
        assert smtp.messages.empty()

    # Simulate the deadline only when the old application is stopped.
    # An unavailable successor must block this family without affecting a
    # later eligible account in the same scan.
    due = (owner.uid, witness.uid)
    assert sql(db, "SELECT count(*) FROM users WHERE deletion_scheduled_at>timestamp '0001-01-01'") == "2"
    sql(db, f"""UPDATE users SET status=2 WHERE id={partner.uid};
        UPDATE users SET deletion_scheduled_at=now()-interval '1 minute' WHERE id IN {due}""")
    with candidate(db, root, JOBS_ACCOUNT_EXPIRY="1"):
        wait(db, f"NOT EXISTS(SELECT FROM users WHERE id={witness.uid})")
    assert sql(db, f"SELECT count(*) FROM users WHERE id IN ({owner.uid},{bot})") == "2"
    assert sql(db, f"SELECT count(*) FROM tasks WHERE id={personal}") == "1"
    assert sql(db, f"SELECT count(*) FROM team_members WHERE team_id={team} AND admin") == "2"
    sql(db, f"UPDATE users SET status=0 WHERE id={partner.uid}")
    print("PASS 317 inactive successor at expiry defers the household and does not block a later eligible account")

    with candidate(db, root, JOBS_ACCOUNT_EXPIRY="1"):
        wait(db, f"NOT EXISTS(SELECT FROM users WHERE id={owner.uid}) AND NOT EXISTS(SELECT FROM astering_account_cleanup)")
    assert sql(db, f"""SELECT
        (SELECT count(*) FROM users WHERE id IN ({owner.uid},{bot})),
        (SELECT count(*) FROM sessions WHERE user_id IN ({owner.uid},{bot})),
        (SELECT count(*) FROM users WHERE id IN ({partner.uid},{sibling})),
        (SELECT count(*) FROM projects WHERE id IN ({private},{child})),
        (SELECT count(*) FROM tasks WHERE id={personal}),
        (SELECT count(*) FROM aster_notes WHERE id={note}),
        (SELECT count(*) FROM compass_spaces WHERE id={own_space}),
        (SELECT count(*) FROM team_members WHERE team_id={team} AND user_id={partner.uid} AND admin),
        (SELECT count(*) FROM task_comments WHERE id={comment} AND author_id={owner.uid}),
        (SELECT count(*) FROM compass_entries WHERE id={entry} AND created_by_id={owner.uid}),
        (SELECT count(*) FROM label_tasks WHERE task_id={common} AND label_id={shared_label})""") == "0|0|2|0|0|0|0|1|1|1|1"
    assert sql(db, f"SELECT count(*) FROM labels WHERE id IN ({shared_label},{history},{retained})") == "3"
    assert sql(db, f"SELECT count(*) FROM labels WHERE id IN ({private_label},{bot_label})") == "0"
    print("PASS 317 private human and bot labels removed, unrelated, current and version-only labels kept")
    with old_server(db) as (old, legacy), candidate(db, root) as peer:
        for host in (old, peer + "/api"):
            owner.send(host, "/user", method="GET", code=401)
            def read(path):
                return partner.send(host, path, method="GET").json()

            assert read(f"/teams/{team}")["max_permission"] == 2
            assert read(f"/tasks/{common}")["id"] == common
            assert read(f"/notes/{kept_note}")["content"] == "Keep"
            assert read(f"/compass/entries/{entry}")["id"] == entry
            assert read(f"/user/bots/{sibling}")["id"] == sibling
        assert legacy.messages.empty()
    print("PASS 317 original and rollback clients read surviving household, team space, note, bot and task")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        pg.unlink()
        for baseline in (True, False):
            with old_server(db) as (old, legacy), new_server(db, root) as (new, modern):
                host, channel, peer = (old, legacy, new) if baseline else (new, modern, old)
                print("Checking", ".81 -> Rust" if host == old else "Rust -> .81")
                invalid(db, host, channel, peer)
                cross(db, host, channel, peer, host == old)
        with new_server(db, root) as (new, modern):
            identity_change(db, new, modern)
            parallel(db, root, new, modern)
        migrate(db)
        reminders(db, root)
        household(db, root)
        assert sql(db, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()") == "0"
