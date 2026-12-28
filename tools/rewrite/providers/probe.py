"""Loopback driver. Invoked only inside provider_native.py's disposable container."""

import base64
from contextlib import contextmanager
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import time
import wave
from urllib.parse import urlsplit, parse_qs


ROOT = Path("/work")
STATE = ROOT / "session"
HOST = "127.0.0.1"
PORT = 13457
ORIGIN = f"http://{HOST}:{PORT}"
REJECTED = []
SETTINGS = "/ai/settings"
SHARES = "/ai/connection-shares"
CLOUD = {"microsoft-todo": 115, "todoist": 122, "trello": 125}
STEPS = []
RESULTS = set()


def call(path, token=None, data=None, code=200, *, method=None, reason=None, headers=None):
    assert path.startswith("/") and "//" not in path
    connection = http.client.HTTPConnection(HOST, PORT, timeout=12)
    auth = {"Authorization": "Bearer " + token} if token else {}
    fields = {"Origin": ORIGIN, "Content-Type": "application/json", **auth, **(headers or {})}
    try:
        method = method or ("POST" if data is not None else "GET")
        connection.request(
            method,
            "/api/v2" + path,
            body=None if data is None else json.dumps(data),
            headers=fields,
        )
        reply = connection.getresponse()
        STEPS[:] = [f"HTTP expected {code} got {reply.status}"]
        raw = reply.read(4 << 20)
        assert reply.status == code
        assert all(
            value.encode() not in raw and value not in str(reply.headers) for value in REJECTED
        )
        if reply.status >= 400:
            route = re.sub(r"^/projects/[0-9]+/", "/projects/{project}/", path.partition("?")[0])
            RESULTS.add(
                (method, route.replace("/images/invalid!", "/images/{image}"), reply.status)
            )
        body = json.loads(raw) if raw else {}
        if reason is not None:
            assert body.get("code") == reason
        return body
    finally:
        connection.close()


@contextmanager
def application(operator=None):
    env = {
        "ASTERING_DATABASE_USER": "rehearsal",
        "ASTERING_DATABASE_DATABASE": "rehearsal",
        "ASTERING_DATABASE_HOST": "127.0.0.1:5432",
        "ASTERING_DATABASE_SSLMODE": "disable",
        "ASTERING_DATABASE_PASSWORD_FILE": "/db-source",
        "ASTERING_SERVICE_SECRET_FILE": "/service-source",
        "ASTERING_SERVICE_PUBLICURL": ORIGIN + "/",
        "ASTERING_SERVICE_INTERFACE": f"{HOST}:{PORT}",
        "ASTERING_SERVICE_ENABLEREGISTRATION": "false" if operator else "true",
        "ASTERING_FILES_BASEPATH": "/work/files",
        "TOKIO_WORKER_THREADS": "2",
        "ASTERING_BACKGROUNDS_ENABLED": "true",
        "ASTERING_BACKGROUNDS_PROVIDERS_UNSPLASH_ENABLED": "true",
        "ASTERING_BACKGROUNDS_PROVIDERS_UNSPLASH_ACCESSTOKEN": REJECTED[0],
        "ASTERING_BACKGROUNDS_PROVIDERS_UNSPLASH_APPLICATIONID": "synthetic",
    }
    if operator:
        # Only the first account created here may grant or revoke a shared
        # model. Keep the second account an ordinary recipient.
        assert operator["username"] == "providerfirst" and type(operator["id"]) is int
        env["ASTERING_SUPERADMIN_IDS"] = str(operator["id"])
    for kind in CLOUD:
        prefix = "ASTERING_MIGRATION_" + kind.upper().replace("-", "") + "_"
        env[prefix + "ENABLE"] = "true"
        env[prefix + ("KEY" if kind == "trello" else "CLIENTID")] = "synthetic"
        if kind != "trello":
            env[prefix + "CLIENTSECRET"] = REJECTED[0]
    with subprocess.Popen(
        ["/astering"],
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as child:
        try:
            for _ in range(140):
                assert child.poll() is None
                try:
                    info = call("/info")
                    break
                except ConnectionRefusedError:
                    time.sleep(0.1)
            else:
                raise TimeoutError
            assert {*CLOUD, "planka"} <= set(info["available_migrators"])
            assert "unsplash" in info["enabled_background_providers"]
            yield
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    raise


def register(name):
    password = secrets.token_hex(18)
    REJECTED.append(password)
    credentials = {"username": name, "password": password}
    account = call("/register", data=dict(credentials, email=name + "@example.test"), code=201)
    return {
        "id": account["id"],
        "username": name,
        "token": call("/login", data=credentials)["token"],
    }


def grant(user, kind):
    url = urlsplit(call(f"/migration/{kind}/auth", user)["url"])
    assert url.scheme == "https"
    fields = parse_qs(url.query)
    if kind == "trello":
        callback = urlsplit(fields["return_url"][0])
        assert callback._replace(query="").geturl() == ORIGIN + "/migrate/trello"
        fields = parse_qs(callback.query)
    else:
        assert fields["redirect_uri"] == [ORIGIN + "/migrate/" + kind]
        assert fields["code_challenge_method"] == ["S256"]
    assert len(fields["state"][0]) >= 32
    return fields["state"][0]


def prepare(key):
    owner, peer = register("providerfirst"), register("providersecond")
    project = call("/projects", owner["token"], {"title": "Synthetic provider checks"}, 201)
    session = {
        "owner": owner,
        "peer": peer,
        "project": project["id"],
        "key": key,
        "grants": {kind: grant(owner["token"], kind) for kind in CLOUD},
    }
    STATE.write_text(json.dumps(session))
    print("CHECK prepared two synthetic sessions and three authorization states")


def credentials(url, key):
    rows = []
    for kind, name, protocol in [
        ("chat", "text", "openai-chat"),
        ("transcription", "file", "openai-transcription"),
        ("transcription", "live", "dashscope-asr"),
    ]:
        target = url.replace("https:", "wss:") if name == "live" else url
        rows.append(
            dict(
                name=name,
                id=name,
                model="lab-" + name,
                api_key=key,
                base_url=target,
                kind=kind,
                protocol=protocol,
            )
        )
    return {"connections": rows, "assistant": "text", "cleanup": "text", "transcription": "file"}


def audio():
    # 100 ms of silence, no devices or recordings.
    data = io.BytesIO()
    with wave.open(data, "wb") as stream:
        stream.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        stream.writeframes(bytes(3200))
    return {"filename": "silence.wav", "audio": base64.b64encode(data.getvalue()).decode()}


def model_files():
    files = ROOT / "files" / ".tcymc-ai"
    assert files.is_dir()
    result = {}
    for path in files.rglob("*"):
        assert not path.is_symlink()
        if path.is_file() and not path.name.endswith(".lock"):
            result[path] = hashlib.sha256(path.read_bytes()).digest()
    assert result
    return result


def voice_and_text(state, url):
    owner, peer = state["owner"]["token"], state["peer"]["token"]
    cfg = credentials(url, state["key"])
    call(SETTINGS, owner, cfg)
    saved = call(SETTINGS, owner)
    assert {item["id"] for item in saved["connections"] if item.get("has_key")} == {
        "text",
        "live",
        "file",
    }
    assert not call(SETTINGS, peer).get("connections")
    before = model_files()
    sample = audio()
    REJECTED.extend([sample["audio"], secrets.token_hex(30)])
    clean = {"expected_id": "text", "text": REJECTED[-1]}
    problem = call("/ai/cleanup", owner, clean, 400)
    assert problem["detail"] == "ai_provider_unavailable"
    call("/ai/cleanup", owner, dict(clean, expected_id="other"), 409)
    call("/ai/cleanup", None, clean, 401)
    print("CHECK SDK-023 saved cleanup refused 400, stale selection 409, anonymous 401")
    source = {"id": "text", "base_url": url, "protocol": "openai-chat", "kind": "chat"}
    call("/ai/models", owner, source, 422)
    call("/ai/models", owner, dict(source, base_url=url + "/changed"), 422)
    call("/ai/models", owner, dict(source, api_key=state["key"], id="draft"), 422)
    call("/ai/models", None, source, 401)
    print("CHECK SDK-046 saved and draft destinations refused 422, anonymous 401")
    for name in ("text", "live", "file"):
        test = {"connection_id": name, **(sample if name == "file" else {})}
        call("/ai/test", owner, test, 422)
        call("/ai/test", peer, test, 404)
    print("CHECK SDK-061 chat, speech upload and WSS probe refused 422, peer 404")
    for name in ("file", "live"):
        upload = dict(sample, connection_id=name, cleanup=True)
        assert call("/ai/transcribe", owner, upload, 400)["detail"] == "ai_provider_unavailable"
        assert call("/ai/transcribe", peer, upload, 400)["detail"] == "ai_connection_unavailable"
    assert call(SETTINGS, owner) == saved
    assert model_files() == before
    share(state, sample, saved)
    print("CHECK SDK-062 speech refused 400, shared endpoint redacted and grant revoked")


def share(state, sample, saved):
    owner, peer = state["owner"]["token"], state["peer"]["token"]
    version = next(c["version"] for c in saved["share_controls"] if c["connection_id"] == "live")
    target = {k: state["peer"][k] for k in ("id", "username")}
    command = dict(
        connection_id="live", version=version, recipients=[target], days=1, allow_automations=False
    )
    assert call(SHARES, owner, command, 201)["added"] == 1
    shared = call(SETTINGS, peer)["shared_connections"][0]
    assert not {"base_url", "api_key", "speech", "user_id"} & shared.keys()
    key = shared["id"].removeprefix("shared-")
    shown = call("/notes/live-connections", peer)
    assert shown[0]["endpoint"] == "shared:" + key and HOST not in json.dumps(shown)
    command = dict(sample, connection_id=shared["id"], cleanup=False)
    assert call("/ai/transcribe", peer, command, 400)["detail"] == "ai_provider_unavailable"
    call(SHARES + "/" + key, owner, method="DELETE", code=204)
    assert not call("/notes/live-connections", peer)
    assert call("/ai/transcribe", peer, command, 400)["detail"] == "ai_connection_unavailable"


def planka(state, url):
    owner = state["owner"]["token"]
    path = "/migration/planka"
    body = dict(url=url + "/api", token=state["key"])
    call(path + "/migrate", None, body, 401)
    call(
        path + "/migrate", owner, dict(body, url=url.replace("https:", "http:")), 400, reason=14203
    )
    call(path + "/migrate", owner, body, 400, reason=14204)
    form = dict(url=url, username="person", password=state["key"])
    call(path + "/migrate", owner, form, 400, reason=14204)
    assert call(path + "/status", owner)["id"] == 0
    print("CHECK SDK-117 both login methods refused 400 14204, no migration claim")


def pictures(state):
    # Never provide a fetchable search or image to an authorized caller.
    owner, peer = state["owner"]["token"], state["peer"]["token"]
    root = "/backgrounds/unsplash"
    photo = root + "/images/invalid!"
    for path in (photo, photo + "/thumb", root + "/search?page=-1"):
        call(path, code=401)
        call(path, owner, code=422)
    target = "/projects/" + str(state["project"]) + root
    body = {"id": "invalid!"}
    call(target, owner, body, 422, method="PUT")
    call(target, peer, body, 403, method="PUT")
    call(target, owner, body, 412, method="PUT", headers={"If-Match": '"old"'})
    print("CHECK SDK-065 066 067 rejected 401 and 422, SDK-167 rejected 403 412 and 422")


def busy(state, url):
    owner, peer = state["owner"]["token"], state["peer"]["token"]
    assert call("/migration/csv/status", owner)["id"] > 0
    assert call("/migration/csv/status", peer)["id"] == 0
    call("/migration/planka/migrate", owner, {"url": url, "token": state["key"]}, 412, reason=14005)
    # Check that a syntactically valid grant is consumed *before* checking
    # the active migration claim, without proceeding to an external exchange.
    for kind, sdk in CLOUD.items():
        path = "/migration/" + kind + "/migrate"
        original = {"state": state["grants"][kind], "code": state["key"]}
        call(path, owner, original, 400, reason=14019)
        active = dict(original, state=grant(owner, kind))
        other = next(k for k in CLOUD if k != kind)
        call(path, peer, active, 400, reason=14019)
        call("/migration/" + other + "/migrate", owner, active, 400, reason=14019)
        call(path, owner, active, 412, reason=14005)
        call(path, owner, active, 400, reason=14019)
        assert call("/migration/" + kind + "/status", owner)["id"] == 0
        print(
            f"CHECK SDK-{sdk} state bound to owner and provider, busy refusal 412, replay and restart 400"
        )
    assert not call(SETTINGS, peer).get("shared_connections")
    assert len(call(SETTINGS, owner)["connections"]) == 3


def main(phase):
    assert __debug__ and Path.cwd() == ROOT and os.geteuid() == 10001
    assert [name for _, name in socket.if_nameindex()] == ["lo"]
    os.umask(0o077)
    (ROOT / "files").mkdir(exist_ok=True)
    record = json.loads(STATE.read_text()) if phase != "prepare" else {}
    REJECTED.extend([secrets.token_hex(18), record.get("key") or secrets.token_hex(24)])
    if record:
        REJECTED.extend([record["owner"]["token"], record["peer"]["token"]])
    # A listening port, not a closed port, distinguishes rejection before
    # connection from TLS or server failure. Keep the queue until app exit.
    with socket.socket() as watch:
        watch.bind((HOST, 0))
        watch.listen(128)
        url = f"https://{HOST}:{watch.getsockname()[1]}/v1"
        with application(record.get("owner")):
            if phase == "prepare":
                prepare(REJECTED[1])
            elif phase == "local":
                voice_and_text(record, url)
                planka(record, url)
                pictures(record)
            elif phase == "busy":
                busy(record, url)
            else:
                raise ValueError
        watch.setblocking(False)
        try:
            peer, _ = watch.accept()
        except BlockingIOError:
            pass
        else:
            peer.close()
            raise AssertionError
        print("CHECK no provider connection accepted or queued")
    for method, route, status in sorted(RESULTS):
        print("RESULT", method, route, status)
    print("CHECK phase complete")


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Exception as error:
        import traceback

        lines = [
            str(x.lineno)
            for x in traceback.extract_tb(error.__traceback__)
            if x.filename == __file__
        ]
        print("STOP", type(error).__name__, *lines, *STEPS)
        raise SystemExit(1)
