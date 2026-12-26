"""Synthetic API key /user checks against both .81 and the candidate service."""
from pathlib import Path
import runpy
import secrets

test = runpy.run_path(str(Path(__file__).with_name("interop.py")))
identity, drive, issue, sql, client = [test[k] for k in ("identity", "drive", "issue", "sql", "client")]


def compare(go, base, key, uid, parent=None):
    for path in ["/user", "/../v1/user"]:
        before = identity["normalized"](client(go, key)(path))
        after = identity["normalized"](client(base, key)(path))
        # Do not export the pending email to automation either.
        before.pop("pending_email", None)
        assert not {"email", "pending_email", "password", "secret", "subject"}.intersection(after)
        assert after["id"] == uid and after.get("bot_owner_id") == parent
        assert before == after, [k for k in before.keys() | after.keys() if before.get(k) != after.get(k)]


def checks(go, base):
    uid, _, token, _ = drive["acl"]["register"](base)
    owner, previous = client(base, token), client(go, token)
    sql(f"UPDATE users SET pending_email='pending-{uid}@example.test' WHERE id={uid}")
    assert "pending_email" in owner("/user").json()
    key = issue(previous, {"other": ["user"]})
    compare(go, base, key["token"], uid)
    current = client(base, key["token"])
    assert current("/user?user_id=0").json()["id"] == uid
    print("PASS .81 profile only, v1/v2, account settings and mailbox redaction")
    for path in ["/users", "/user/sessions", "/user/settings/general", "/user/settings/avatar/provider",
                 "/system/settings-access", "/system/accounts", "/tokens",
                 "/projects", "/drive/files", "/notes", "/user?expand=comments"]:
        current(path, code=401)
    current("/user", method="HEAD", code=401)
    current("/user/account-sessions", code=403)
    assert current("/user/account-sessions", **{"X-Astering-Account-Intent":"manage"}).json()["accounts"]==[]
    current("/user/token", method="POST", code=401)
    listing = issue(previous, {"other": ["users"]})
    client(base, listing["token"])("/user", code=401)
    print("PASS sibling grants, private tabs, expansions, HEAD and privileged login excluded")
    bot = previous("/user/bots", body={
        "username": "bot-" + secrets.token_hex(7), "name": "Directory", "status": 0
    }, code=201).json()
    bid = int(bot["id"])
    bot_key = issue(previous, {"other": ["user"]}, owner_id=bid)
    compare(go, base, bot_key["token"], bid, uid)
    remote = client(base, bot_key["token"])
    for target in [bid, uid]:
        sql(f"UPDATE users SET status=2 WHERE id={target}")
        try:
            remote("/user", code=401)
        finally:
            sql(f"UPDATE users SET status=0 WHERE id={target}")
    owner(f"/tokens/{bot_key['id']}", method="DELETE", code=204)
    remote("/user", code=401)
    owner(f"/tokens/{key['id']}", method="DELETE", code=204)
    current("/user", code=401)
    print("PASS bot identity, parent status and revocation")
    fresh = issue(owner, {"other": ["user"]})
    compare(go, base, fresh["token"], uid)
    owner(f"/tokens/{fresh['id']}", method="DELETE", code=204)
    print("PASS new scoped token usable by the .81 API")


if __name__ == "__main__":
    with identity["servers"]() as services:
        checks(*services)
