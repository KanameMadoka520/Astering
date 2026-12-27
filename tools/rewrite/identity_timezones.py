"""Timezone catalog and persisted preference compatibility on a private .81 clone."""
from identity_contract import call, error, login, pair_servers, sql, user

GENERAL = "/v2/user/settings/general"
LEGACY_ONLY = {"Europe/Uzhhorod", "Europe/Zaporizhzhia"}
DATABASE_ONLY = {"America/Ciudad_Juarez", "America/Coyhaique", "Pacific/Kanton"}
ALIASES = {"Europe/Uzhgorod", "Europe/Zaporozhye", "Europe/Kiev", "Europe/Kyiv"}


def catalog(db, legacy, rust, token):
    def names(host, version):
        path = f"/v{version}/user/timezones"
        call(host, path, code=401)
        items = call(host, path, token=token).json()
        assert len(items) == len(set(items))
        if host == rust:
            assert items == sorted(items)
        return set(items)

    old, new = names(legacy, 2), names(rust, 2)
    assert names(legacy, 1) == old and names(rust, 1) == new
    # Exercise actual time conversions in two seasons, in addition to
    # comparing names. Flag drift when the private lab's tzdata changes.
    supported = sql(db, """SELECT name FROM pg_catalog.pg_timezone_names
        WHERE name NOT LIKE 'posix/%' AND name NOT LIKE 'right/%'
        AND name NOT IN ('localtime','posixrules')
        AND timezone(name,timestamptz '2026-01-15 12:00Z') IS NOT NULL
        AND timezone(name,timestamptz '2026-07-15 12:00Z') IS NOT NULL""")
    assert set(supported.splitlines()) == new
    assert old - new == LEGACY_ONLY and new - old == DATABASE_ONLY
    assert ALIASES <= old & new and "Local" not in old | new
    print("PASS authenticated v1/v2 catalogs, .81", len(old), "Rust", len(new),
          "PostgreSQL conversion for every Rust name")


def stored(db, uid):
    return sql(db, f"SELECT coalesce(timezone,'<null>') FROM users WHERE id={uid}")


def check_reads(hosts, token, zone):
    for host in hosts:
        assert call(host, GENERAL, token=token).json()["timezone"] == zone
        assert call(host, "/v2/user", token=token).json()["settings"]["timezone"] == zone


def roundtrip(db, uid, token, legacy, rust):
    for writer in (legacy, rust):
        for zone in sorted(ALIASES | DATABASE_ONLY):
            call(writer, GENERAL, token=token, method="PATCH", data={"timezone": zone})
            assert stored(db, uid) == zone
            check_reads((legacy, rust), token, zone)
        before = call(rust, GENERAL, token=token).json()
        for invalid in sorted(LEGACY_ONLY | {"unknown/timezone"}):
            error(writer, GENERAL, 400, 1025, token=token, method="PATCH",
                  data={"timezone": invalid, "week_start": (before["week_start"] + 1) % 7})
            assert stored(db, uid) == before["timezone"]
            assert call(rust, GENERAL, token=token).json() == before
    print("PASS both writers, seven accepted names preserved, unsupported spellings rejected atomically")


def replacement(db, uid, token, legacy, rust):
    for writer, zone in ((legacy, "Europe/Uzhgorod"), (rust, "America/Coyhaique")):
        body = call(writer, GENERAL, token=token).json()
        body.pop("$schema", None)
        settings = {"timezone": zone, "week_start": 4,
                    "frontend_settings": {"calendar": {"zone": zone, "week": [4, 5]}}}
        body.update(settings)
        call(writer, GENERAL, method="PUT", data=body, code=401)
        call(writer, GENERAL, token=token, method="PUT", data=body)
        error(writer, GENERAL, 400, 1025, token=token, method="PUT",
              data={**body, "timezone": "Europe/Uzhhorod", "week_start": 2})
        assert stored(db, uid) == zone
        for reader in (legacy, rust):
            after = call(reader, GENERAL, token=token).json()
            assert all(after[k] == v for k, v in settings.items())
    print("PASS settings PUT both ways, nested preference readback, anonymous and invalid update refused")


def retained(db, uid, token, legacy, rust):
    other, stranger = user(rust)
    second, _ = login(rust, stranger)
    initial = stored(db, other)
    call(legacy, GENERAL, token=token, method="PATCH", data={"timezone": "Local"})
    assert stored(db, uid) == "Local"
    check_reads((legacy, rust), token, "Local")
    for zone in ["Local", *sorted(LEGACY_ONLY)]:
        if zone != "Local":
            # Neither writer accepts these spellings. Simulate an imported row.
            sql(db, f"UPDATE users SET timezone='{zone}' WHERE id={uid}")
        check_reads((legacy, rust), token, zone)
        error(rust, GENERAL, 400, 1025, token=second, method="PATCH", data={"timezone": zone})
        assert stored(db, other) == initial
        call(rust, GENERAL, token=token, method="PATCH", data={"timezone": zone}, code=304)
        call(rust, GENERAL, token=token, method="PATCH", data={"week_start": 1})
        call(rust, GENERAL, token=token, method="PATCH",
             data=[{"op": "replace", "path": "/week_start", "value": 2}])
        assert stored(db, uid) == zone
        body = call(rust, GENERAL, token=token).json()
        assert body["week_start"] == 2 and body["timezone"] == zone
        body.pop("timezone")
        body.pop("$schema", None)
        stale = {**body, "timezone": zone, "week_start": 5}
        call(rust, GENERAL, token=token, method="PUT", data=stale)
        assert call(rust, GENERAL, token=token).json()["week_start"] == 5
        call(rust, GENERAL, token=token, method="PUT", data=body)
        assert stored(db, uid) == zone
        call(rust, "/v1/user/settings/general", token=token, method="POST", data=body)
        assert stored(db, uid) == zone
        call(rust, GENERAL, token=token, method="PATCH", data={"timezone": "Asia/Shanghai"})
        error(rust, GENERAL, 400, 1025, token=token, method="PATCH", data={"timezone": zone})
        error(rust, GENERAL, 400, 1025, token=token, method="PUT", data=stale)
        assert call(rust, GENERAL, token=token).json()["week_start"] == 2
        assert stored(db, uid) == "Asia/Shanghai"
        check_reads((legacy, rust), token, "Asia/Shanghai")
    print("PASS Local from .81 and two imported spellings preserved on unrelated changes, no new adoption")

    for change in ({"timezone": ""}, {"timezone": None}, [{"op": "remove", "path": "/timezone"}]):
        call(legacy, GENERAL, token=token, method="PATCH", data={"timezone": "Local"})
        call(rust, GENERAL, token=token, method="PATCH", data=change)
        assert stored(db, uid) == "GMT"
    for value, expected, start in (("NULL", "<null>", 3), ("''", "", 4)):
        sql(db, f"UPDATE users SET timezone={value} WHERE id={uid}")
        call(rust, GENERAL, token=token, method="PATCH", data={"week_start": start})
        assert stored(db, uid) == expected
        check_reads((rust,), token, "GMT")
    assert stored(db, other) == initial
    print("PASS explicit reset resolves site default, inherited NULL and empty remain unmodified")

    call(rust, "/v2/logout", token=token, data={})
    for path in ("/v1/user/timezones", "/v2/user/timezones", GENERAL):
        call(rust, path, token=token, code=401)
    for method in ("PATCH", "PUT"):
        call(rust, GENERAL, token=token, method=method, data=stale, code=401)
    assert stored(db, uid) == "" and stored(db, other) == initial
    print("PASS revoked SID refused on catalog, read and write, persisted values untouched")


if __name__ == "__main__":
    with pair_servers() as (db, _, legacy, rust):
        uid, owner = user(legacy)
        token, _ = login(legacy, owner)
        catalog(db, legacy, rust, token)
        roundtrip(db, uid, token, legacy, rust)
        replacement(db, uid, token, legacy, rust)
        retained(db, uid, token, legacy, rust)
