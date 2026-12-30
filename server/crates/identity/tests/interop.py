"""Cross-check a real .81 container and the Rust application on a disposable DB."""
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
import os
import secrets
import socket
import subprocess
import tempfile
import time

import requests

ROOT = Path(__file__).resolve().parents[4]
COMPOSE = ["docker", "compose", "-f", str(ROOT / "tools/rewrite/compose.yml")]
NETWORK = "astering3-lab_default"
ORIGIN = "http://127.0.0.1:13456"
DEVICE = "aster_device_accounts_dev"
REFRESH = "vikunja_refresh_token"


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def address(container):
    template = '{{(index .NetworkSettings.Networks "astering3-lab_default").IPAddress}}'
    return output("docker", "inspect", "-f", template, container)


def wait_for_service(base):
    for _ in range(100):
        try:
            if call(base, "/v2/health").ok:
                return
        except requests.ConnectionError:
            pass
        time.sleep(0.1)
    raise RuntimeError("lab service not ready")


@contextmanager
def servers(*, with_container=False, compass_schema=False):
    root = ROOT / "server/target"
    binary = root / os.environ.get("ASTERING_TEST_PROFILE", "debug") / "astering"
    if not binary.is_file():
        raise SystemExit("Build astering first")
    db = output(*COMPOSE, "ps", "-q", "db")
    if not db or not address(db) or os.environ.get("LAB_PG") != address(db):
        raise SystemExit("Use tools/rewrite/lab run on the isolated Linux lab")
    if output("docker", "network", "inspect", "-f", "{{.Internal}}", NETWORK) != "true":
        raise SystemExit("Lab egress must be disabled")
    # An existing isolated identity database must already be provisioned.
    psql = (*COMPOSE, "exec", "-T", "db", "psql", "-X",
            "-v", "ON_ERROR_STOP=1", "-U", "lab", "-d", "identity", "-qAtc")
    assert output(*psql, "SELECT current_database()") == "identity"
    schema = ROOT / "server/migrations"
    # Interop only uses ordinary entries. Install the ACL dependency inside
    # this isolated fixture and remove it again if we supplied it.
    needs_compass = compass_schema and output(
        *psql, "SELECT to_regclass('public.astering_compass_audiences') IS NULL"
    ) == "t"
    installed_compass = False

    # No references to production endpoints or credentials. The only service
    # sharing a database with this temporary v81 is the local candidate below.
    container = output(*COMPOSE, "run", "--pull", "never", "--rm", "--no-deps", "-d",
                       "-e", "ASTERING_DATABASE_DATABASE=identity", "baseline")
    try:
        if needs_compass:
            up = (schema / "0013_compass_audience.up.sql").read_text()
            output(*psql, "BEGIN; " + up + " COMMIT;")
            installed_compass = True
        go = f"http://{address(container)}:3456/api"
        wait_for_service(go)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            listen = f"127.0.0.1:{sock.getsockname()[1]}"
        rust = f"http://{listen}/api"
        with tempfile.TemporaryDirectory() as temp:
            env = {
                "DATABASE_URL": f"postgres://lab:{os.environ['LAB_PASSWORD']}@{address(db)}:5432/identity",
                "ASTERING_SERVICE_SECRET": os.environ["LAB_SECRET"],
                "ASTERING_FILES_BASEPATH": temp,
                "ASTERING_SERVICE_INTERFACE": listen,
                "ASTERING_SERVICE_PUBLICURL": ORIGIN + "/",
                "ASTERING_SERVICE_ENABLEREGISTRATION": "true",
            }
            server = subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL)
            try:
                wait_for_service(rust)
                if server.poll() is not None:
                    raise RuntimeError("temporary Rust process exited")
                yield (go, rust, container) if with_container else (go, rust)
            finally:
                server.terminate()
                server.wait(timeout=15)
    finally:
        try:
            subprocess.run(["docker", "stop", "-t", "5", container], check=True, stdout=subprocess.DEVNULL)
        finally:
            if installed_compass:
                down = (schema / "0013_compass_audience.down.sql").read_text()
                output(*psql, "BEGIN; " + down + " COMMIT;")


def call(base, path, *, token=None, cookie=None, data=None, code=200, method=None):
    with requests.Session() as client:
        client.trust_env = False
        headers = {"Origin": ORIGIN, "X-Astering-Account-Intent": "manage"}
        if token:
            headers["Authorization"] = "Bearer " + token
        if cookie:
            headers["Cookie"] = cookie
        method = method or ("GET" if data is None else "POST")
        resp = client.request(method, base + path, headers=headers, json=data, timeout=12, allow_redirects=False)
        if resp.status_code != code:
            raise RuntimeError(f"{path} expected {code}, received {resp.status_code}")
        if path != "/v2/health":
            assert "no-store" in resp.headers.get("Cache-Control", "")
        return resp


def pair(reply):
    cookies = list(reply.cookies)
    assert len(cookies) == 2
    assert {c.path for c in cookies} == {"/api/v1/user/token/refresh", "/api/v2/user/token/refresh"}
    assert all(c.name == REFRESH and c.has_nonstandard_attr("HttpOnly") for c in cookies)
    assert cookies[0].value == cookies[1].value and len(cookies[0].value) == 256
    assert cookies[0].value not in reply.text
    return reply.json()["token"], REFRESH + "=" + cookies[0].value


def normalized(reply):
    data = reply.json()
    schema = data.pop("$schema", "")
    if schema:
        data["$schema"] = schema.rsplit("/", 1)[-1]
    # RFC3339 has optional trailing zeros (Go Nano vs chrono AutoSi).
    def normalize_times(value):
        if isinstance(value, dict):
            for key, entry in value.items():
                if key in {"created", "updated", "last_active"} and entry:
                    value[key] = datetime.fromisoformat(entry.replace("Z", "+00:00"))
                else:
                    normalize_times(entry)
        elif isinstance(value, list):
            for entry in value:
                normalize_times(entry)
    normalize_times(data)
    return data


def preferences(go, rust, old, new):
    general = "/v2/user/settings/general"
    avatar = "/v2/user/settings/avatar/provider"
    snapshot = call(go, general, token=new).json()
    call(rust, general, token=old, method="PATCH", data={
        "timezone": "Asia/Shanghai", "week_start": 1, "name": "合成昵称",
        "frontend_settings": {"board": {"keep": True, "old": False}, "read": [1]}})
    call(go, general, token=new, method="PATCH", data={
        "frontend_settings": {"board": {"old": None, "more": True}}})
    for server in (go, rust):
        effective = call(server, general, token=new).json()
        assert effective["frontend_settings"] == {"board": {"keep": True, "more": True}, "read": [1]}
        assert effective["timezone"] == "Asia/Shanghai"
        assert "Asia/Shanghai" in call(server, "/v2/user/timezones", token=old).json()
        assert call(server, general, token=old, method="PATCH",
                    data={"timezone": "No/Unknown"}, code=400).json()["code"] == 1025
    call(rust, general, token=old, method="PUT", data=snapshot)
    assert normalized(call(rust, general, token=old)) == normalized(call(go, general, token=new))
    assert call(rust, avatar, method="PUT", data={"avatar_provider": "marble"},
                token=old).json()["avatar_provider"] == "marble"
    assert call(go, avatar, token=new).json()["avatar_provider"] == "marble"
    call(rust, avatar, method="PATCH", data={"avatar_provider": "initials"}, token=old)
    assert normalized(call(go, avatar, token=old)) == normalized(call(rust, avatar, token=new))
    print("ok • bidirectional nested preferences, timezone validation and avatar-provider updates")


def run(go, rust):
    username = "ident-" + secrets.token_hex(7)
    login = dict(username=username, password=secrets.token_hex(18), long_token=True)
    registered = call(go, "/v2/register", data=dict(username=username, password=login["password"], email=username + "@example.test"), code=201)
    old, legacy_cookie = pair(call(go, "/v2/login", data=login))
    new, fresh_cookie = pair(call(rust, "/v2/login", data=login))
    for path in ("/v1/user", "/v2/user", "/v2/user/settings/general", "/v2/token/test",
                 "/v2/user/settings/avatar/provider"):
        assert normalized(call(go, path, token=new)) == normalized(call(rust, path, token=old)), path
    print("ok • existing Go bcrypt hash, bidirectional JWT, identity/settings/provider projections")
    preferences(go, rust, old, new)
    rotated_go, _ = pair(call(go, "/v2/user/token/refresh", data={}, cookie=fresh_cookie))
    rotated_rust, from_rust = pair(call(rust, "/v1/user/token/refresh", data={}, cookie=legacy_cookie))
    call(go, "/v2/user", token=rotated_rust)
    call(rust, "/v2/user", token=rotated_go)
    for endpoint, cookie in ((go, legacy_cookie), (rust, fresh_cookie)):
        reply = call(endpoint, "/v2/user/token/refresh", data={}, cookie=cookie, code=401)
        assert not reply.cookies and reply.json()["code"] == 16002
    print("ok • cross-version rotation, invalidated cookies, native cookie shape")
    account = call(go, "/v2/user/account-sessions/remember", token=rotated_go, data={})
    dev = DEVICE + "=" + account.cookies[DEVICE]
    sid = account.json()["accounts"][0]["session_id"]
    assert normalized(account) == normalized(call(rust, "/v2/user/account-sessions", cookie=dev))
    switched, cookie = pair(call(rust, "/v2/user/account-sessions/switch", data={"session_id": sid}, cookie=dev))
    call(go, "/v2/user", token=switched)
    switched_back, _ = pair(call(go, "/v2/user/account-sessions/switch", data={"session_id": sid}, cookie=dev))
    call(rust, "/v2/user", token=switched_back)
    call(rust, "/v2/user/token/refresh", data={}, cookie=cookie, code=401)
    print("ok • existing remembered device, switch in both directions, SID retention")
    call(go, "/v2/logout", token=switched_back, data={})
    call(rust, "/v2/user", token=switched, code=401)
    call(rust, "/v2/user/account-sessions/switch", data={"session_id": sid}, cookie=dev, code=401)
    call(rust, "/v1/user/logout", token=rotated_rust, data={})
    call(go, "/v2/user/token/refresh", data={}, cookie=from_rust, code=401)
    print("ok • logout immediately invalidates the opposite service's refresh or JWT")

    name = "new-" + secrets.token_hex(7)
    password = secrets.token_hex(17)
    created = call(rust, "/v2/register", data=dict(username=name, password=password, email=name+"@example.test"), code=201)
    assert normalized(created).keys() == normalized(registered).keys()
    assert normalized(created)["$schema"] == normalized(registered)["$schema"]
    other, old_cookie = pair(call(go, "/v2/login", data=dict(username=name, password=password)))
    new, _ = pair(call(rust, "/v2/login", data=dict(username=name, password=password)))
    settings = normalized(call(go, "/v2/user", token=new))
    native = normalized(call(rust, "/v2/user", token=other))
    assert settings == native, [key for key in set(settings)|set(native) if settings.get(key)!=native.get(key)]
    project = settings["settings"]["default_project_id"]
    assert project > 0
    assert normalized(call(go, f"/v2/projects/{project}", token=new))["title"] == "Inbox"
    print("ok • Rust registration, default Inbox, bcrypt read by .81")
    alternate = "alt-" + name + "@example.test"
    call(rust, "/v2/user/settings/email", token=other, method="PUT",
         data=dict(password=password, new_email=alternate))
    assert normalized(call(go, "/v2/user", token=new))["email"] == alternate
    updated = secrets.token_hex(15)
    call(rust, "/v2/user/password", token=other, data=dict(old_password=password, new_password=updated))
    call(go, "/v2/user/token/refresh", data={}, cookie=old_cookie, code=401)
    call(rust, "/v2/user", token=new, code=401)
    signed, _ = pair(call(go, "/v2/login", data=dict(username=alternate, password=updated)))
    print("ok • Rust email, password rotation and all-session revocation read by .81")

    setup = normalized(call(rust, "/v2/user/settings/totp/enroll", token=signed, data={"password":updated}))
    legacy_setup = normalized(call(go, "/v2/user/settings/totp", token=signed))
    assert setup == legacy_setup, ([k for k in set(setup)|set(legacy_setup) if setup.get(k)!=legacy_setup.get(k)], legacy_setup.get("$schema"))
    for endpoint in (go,rust):
        image = call(endpoint, "/v2/user/settings/totp/qrcode", token=signed)
        assert image.headers["Content-Type"].startswith("image/jpeg") and image.content.startswith(b"\xff\xd8")
    print("ok • .81 reads Rust draft TOTP enrollment and both sides generate JPEG")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    with servers() as endpoints:
        run(*endpoints)
