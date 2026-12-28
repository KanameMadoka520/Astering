"""Only disposable MCP settings. The protocol is never opened to any remote site."""

from pathlib import Path
from tempfile import TemporaryDirectory

from mcp_contract import Client, ENDPOINT, KEY, MCP, REMOTE, TEST, config, same
from restore import database, dump, new, restore, verify_lab


def run(account, peer, reader):
    empty = account.get()
    other = reader.get()
    assert not empty["connections"]
    initial = REMOTE | dict(api_key=KEY, allow_write=True, allow_delete=True)
    state = account.save(config(empty["revision"], initial))
    previous = state["connections"][0]
    assert previous["has_key"] and not previous.get("api_key")
    for field, value in (("url", ENDPOINT + "/second"), ("transport", "sse"), ("preset", "wallos")):
        current = state["connections"][0]
        changed = current | {field: value, "api_key": KEY, "has_key": False}
        before = state["revision"]
        account.request("PUT", MCP, config(before, changed), 400)
        account.request("PATCH", MCP, {"connections": [changed]}, 400)
        account.request(
            "PATCH", MCP, [dict(op="replace", path="/connections/0/" + field, value=value)], 400
        )
        # A stale test must also fail before building a transport.
        account.request("POST", TEST, current | {field: value}, 400)
        assert same(account.get(), state) and same(peer.get(), state)
        assert same(reader.get(), other)

        cleared = changed | dict(
            enabled=False, allow_write=False, allow_delete=False, read_tools=[], api_key=""
        )
        staged = account.save(config(before, cleared))
        inactive = staged["connections"][0]
        assert inactive["revision"] != current["revision"]
        assert not inactive.get("has_key") and not inactive.get("api_key")
        assert not any(
            inactive.get(k) for k in ("enabled", "allow_write", "allow_delete", "read_tools")
        )
        peer.request("PUT", MCP, config(before, current), 409)
        peer.request("PUT", MCP, config(staged["revision"], inactive | dict(enabled=True)), 400)
        assert same(peer.get(), staged)
        fresh = inactive | dict(
            enabled=True, api_key=KEY, read_tools=["inspect"], allow_write=True, allow_delete=True
        )
        state = peer.save(config(staged["revision"], fresh))
        live = state["connections"][0]
        assert live["has_key"] and live["enabled"] and live["read_tools"] == ["inspect"]
        assert live["allow_write"] and live["allow_delete"]
        assert not live.get("api_key") and live["revision"] != inactive["revision"]
        assert same(account.get(), state) and same(reader.get(), other)
        print("PASS", field, "requires inactive revision, key replacement and new grants")

    old = state["connections"][0]
    next_key = KEY[::-1]
    result = account.request("PUT", MCP, config(state["revision"], old | dict(api_key=next_key)))
    assert next_key not in result.text
    rotated = result.json()["connections"][0]
    assert old["revision"] != rotated["revision"]
    assert rotated == old | dict(revision=rotated["revision"])
    assert same(peer.get(), result.json()) and same(reader.get(), other)
    print("PASS same-target rotation preserves rights, revisions invalidate old selections")
    return result.json()


def main():
    verify_lab()
    with TemporaryDirectory() as work, database("a") as db:
        root = Path(work)
        files = root / "mcp"
        files.mkdir()
        restore(db, root / "dump", dump("reference", root / "dump"))
        with new(db, files) as base, new(db, files) as other:
            outcome = run(Client(base), Client(other), Client(other, "reader"))
        with new(db, files) as restarted:
            assert same(Client(restarted).get(), outcome)
            assert not Client(restarted, "reader").get()["connections"]
        print("PASS independent processes and restart, reader unchanged")


if __name__ == "__main__":
    main()
