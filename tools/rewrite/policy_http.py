"""Legacy switches on a fresh synthetic DB. Never start the old app with enabled egress."""
from pathlib import Path
import json
import os
from secrets import token_hex
import subprocess as sp
from tempfile import TemporaryDirectory
from restore import database, verify_lab, restore, dump
from traffic_http import BIN, config

INACTIVE = """
database:
  type: postgres
  path: retired-do-not-open.sqlite
  tls: false
sentry:
  enabled: false
  frontendenabled: false
  dsn: https://PRIVATE@logs.example.test/1
  frontenddsn: https://PRIVATE@logs.example.test/2
autotls:
  enabled: false
  email: tls@example.test
  renewbefore: 720h
outgoingrequests:
  allownonroutableips: false
  timeoutseconds: 1
  proxyurl: ''
  proxypassword: ''
webhooks:
  allownonroutableips: false
  proxyurl: ''
  proxypassword: ''
plugins:
  enabled: false
  loader: native
  dir: never-import
"""


def check(db, work):
    path = work / "site.yml"
    marker = token_hex(14)
    path.write_text(INACTIVE.replace("PRIVATE", marker))
    root = work / "files"
    root.mkdir()

    def doctor(ok, clue, old=False, **kwargs):
        env = config(db, root)
        env.update({("VIKUNJA_" if old else "ASTERING_") + k: v for k, v in kwargs.items()})
        result = sp.run([BIN, "--config", path, "doctor"], cwd=work, env=env, capture_output=True, timeout=15)
        assert marker.encode() not in result.stderr + result.stdout
        assert (result.returncode == 0) == ok, clue
        assert clue.lower().encode() in (result.stdout + result.stderr).lower(), clue

    doctor(True, "PostgreSQL")
    doctor(True, "PostgreSQL", OUTGOINGREQUESTS_TIMEOUTSECONDS="0", PLUGINS_LOADER="yaegi")
    assert not (work / "retired-do-not-open.sqlite").exists() and not (work / "never-import").exists()
    print("PASS inactive legacy settings load without SQLite files, plugins, external reports or ACME")

    for key, dsn in [("SENTRY_ENABLED","SENTRY_DSN"),("SENTRY_FRONTENDENABLED","SENTRY_FRONTENDDSN")]:
        doctor(True, "PostgreSQL", **{key:"true"})
        for value in ["", "http://"+marker+"@example.test/1", "https://"+marker+"@127.0.0.1/2",
                      "https://"+marker+"@bad.local/4", "https://"+marker+"@log.example.test/x"]:
            doctor(False, key.lower().replace("_", "."), **{key:"true", dsn:value})
    print("PASS error DSNs checked without sending, invalid targets rejected without logging secrets")
    doctor(False, "plugins.enabled", PLUGINS_ENABLED="true")
    tls=dict(AUTOTLS_ENABLED="true",SERVICE_PUBLICURL="https://coast.example.test/")
    doctor(True,"AutoTLS configured",**tls)
    doctor(False,"AutoTLS",AUTOTLS_ENABLED="true")
    doctor(False,"contact email",**tls,AUTOTLS_EMAIL="invalid")
    doctor(False,"renewbefore",**tls,AUTOTLS_RENEWBEFORE="one hour")
    doctor(False,"Unix socket",**tls,SERVICE_UNIXSOCKET=str(work/"unused.sock"))
    doctor(False,"public web root",**tls,WEB_ROOT=str(work))
    assert not (root/".certs").exists()
    print("PASS HTTPS contact, duration, listener conflict, public path and offline doctor")
    doctor(False, "plugins.loader", PLUGINS_LOADER="no-such-loader")
    doctor(False, "sslmode", DATABASE_TLS="true")
    doctor(False, "timeoutseconds", OUTGOINGREQUESTS_TIMEOUTSECONDS="-1")
    doctor(False, "timeoutseconds", OUTGOINGREQUESTS_TIMEOUTSECONDS="3601")
    print("PASS unsupported active services, MySQL TLS and invalid timeout rejected")

    for old in [False, True]:
        for prefix in ["WEBHOOKS_", "OUTGOINGREQUESTS_"]:
            doctor(False, "proxy", old=old, **{prefix+"PROXYURL": f"https://{marker}@proxy.example.test"})
            doctor(False, "proxy", old=old, **{prefix+"PROXYPASSWORD": marker})
            doctor(False, "allownonroutableips", old=old, **{prefix+"ALLOWNONROUTABLEIPS": "true"})
    print("PASS old and current deployment prefixes, deprecated webhook aliases and secret-free diagnostics")

    private = dict(user_id=42, connection_id="ledger", address="10.12.34.56",
                   url="https://billing.example.test:8443/api/agent/mcp.php")
    doctor(True, "PostgreSQL", MCP_PRIVATE_UPSTREAM=json.dumps(private))
    for override in [dict(user_id=0), dict(address="127.0.0.1"), dict(url="http://billing.example.test/mcp"),
                     dict(url="https://billing.example.test/mcp?q=" + marker), dict(api_key=marker),
                     dict(ca_pem=""), dict(ca_pem=None), dict(ca_pem=marker),
                     dict(ca_pem=f"-----BEGIN PRIVATE KEY-----\n{marker}\n-----END PRIVATE KEY-----"),
                     dict(ca_pem="-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----")]:
        doctor(False, "MCP_PRIVATE_UPSTREAM", MCP_PRIVATE_UPSTREAM=json.dumps(private | override))
    print("PASS one optional private HTTPS pin and invalid scope, endpoint and credential rejection")


if __name__ == "__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db, TemporaryDirectory() as work:
        root = Path(work)
        pg = root / "state"
        restore(db, pg, dump("reference", pg))
        check(db, root)
