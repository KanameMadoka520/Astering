"""Only for the synthetic, unpublished, one-writer Compose replacement test."""

from base64 import b64encode
from hashlib import sha256
from ipaddress import ip_address
from pathlib import Path
import json
import os
import re
import secrets
import time

import requests

from package import check
from host_plan import FILES, RECIPE, SOCKET, validate

BASELINE = "sha256:b03e1f3d442ed669f1ccfe2e023c0c0b469fac1343ba5469e75c80b5f01a711c"
MODEL = "sha256:1b00e7291b7c1a9f5c77ef5a9e0e4c52d1a6bbabb5782e0dfbbf6f5b29c51549"
SAMPLE = "5b523e6d97c68fba6f9281d94051edd6b40485c56fcd31821a71ed23ff824b4a"


def check_sessions(value):
    """Reject every other client, including probes. Never print query text."""
    data = json.loads(value)
    keys = {"other", "local", "remote", "transactions", "readiness"}
    check(
        isinstance(data, dict)
        and data.keys() == keys
        and all(type(n) is int and n >= 0 for n in data.values())
        and data["other"] == data["local"] + data["remote"],
        "Malformed database connection counts",
    )
    check(
        not any(data.values()),
        "Application database is not isolated: " + json.dumps(data, sort_keys=True),
    )


SESSIONS = """
    SELECT json_build_object(
        'other', count(*),
        'local', count(*) FILTER (WHERE client_addr IS NULL),
        'remote', count(*) FILTER (WHERE client_addr IS NOT NULL),
        'transactions', count(*) FILTER (WHERE xact_start IS NOT NULL),
        'readiness', count(*) FILTER (WHERE application_name = 'pg_isready')
    )
    FROM pg_stat_activity
    WHERE datname=current_database() AND backend_type='client backend'
        AND pid<>pg_backend_pid()
"""


def check_activity(report, revision, *, rollback):
    """Additional fixture invariants. A snapshot never replaces the writer fence."""
    check(
        report["format"] == 1
        and report["observation_only"] is True
        and report["standby"] is False
        and report["schema_revision"] == revision
        and "legacy_exports_and_process_queues" in report["not_observed"],
        "Unexpected database activity report",
    )
    work = report["work"]
    check(
        {"import_claims", "import_upload_refs", "file_purges", "notes_queued", "notes_running"}
        <= work.keys()
        and not any(work.values()),
        "Unsettled background work in the host sample",
    )
    check(
        report["connections"]["prepared_transactions"] == 0,
        "An in-doubt database transaction remains",
    )
    holds = report["rollback_holds"]
    check(bool(holds) == (revision > 0), "Queue inventory does not match the host revision")
    if rollback:
        check(not any(holds.values()), "Resolve jobs and receipts before testing rollback")


def fixture(work, postgres):
    # This file never references a production path or exports a host port.
    for name in ("files", "navigation-run"):
        path = work / name
        path.mkdir()
        os.chown(path, 1000, 1000)
        path.chmod(0o750 if name == "files" else 0o700)
    mounts = ["./files:" + FILES, "./navigation-run:" + SOCKET + ":ro"]
    for name in ("uptime", "meminfo", "stat", "loadavg"):
        mounts.append(f"/proc/{name}:/run/aster-host-proc/{name}:ro")
    return {
        "networks": {"default": {"internal": True}},
        "volumes": {"pg": {}},
        "services": {
            "postgres": {
                "image": postgres,
                "pull_policy": "never",
                "environment": {
                    "POSTGRES_USER": "lab",
                    "POSTGRES_DB": "demo",
                    "POSTGRES_PASSWORD": "${HOST_TEST_PASSWORD:?}",
                },
                "volumes": ["pg:/var/lib/postgresql"],
                "mem_limit": "512m",
                "cpus": 1,
                "healthcheck": {
                    # Check the cluster on its maintenance DB. A probe that
                    # joins demo races the strict no-other-client assertion.
                    "test": ["CMD", "pg_isready", "-U", "lab", "-d", "postgres"],
                    "interval": "2s",
                    "timeout": "3s",
                    "retries": 30,
                },
            },
            "astering": {
                "image": BASELINE,
                "pull_policy": "never",
                "cpus": 1.5,
                "mem_limit": "768m",
                "environment": {
                    "ASTERING_DATABASE_USER": "lab",
                    "ASTERING_DATABASE_DATABASE": "demo",
                    "ASTERING_DATABASE_HOST": "postgres",
                    "ASTERING_DATABASE_TYPE": "postgres",
                    "ASTERING_DATABASE_PASSWORD": "${HOST_TEST_PASSWORD:?}",
                    "ASTERING_DATABASE_MAXOPENCONNECTIONS": "10",
                    "ASTERING_SERVICE_SECRET": "${HOST_TEST_SECRET:?}",
                    "ASTERING_SERVICE_ENABLEREGISTRATION": "${HOST_TEST_SEED:-false}",
                    "ASTERING_SERVICE_PUBLICURL": "http://127.0.0.1:13458/",
                    "ASTERING_SERVICE_TIMEZONE": "Asia/Shanghai",
                    "ASTERING_SERVICE_ENABLEEMAILREMINDERS": "false",
                    "ASTERING_MAILER_ENABLED": "false",
                    "ASTERING_NAVIGATION_SOCKET": SOCKET + "/recognize.sock",
                },
                "volumes": mounts,
                "healthcheck": {
                    "test": ["CMD", "/app/astering/astering", "healthcheck"],
                    "interval": "3s",
                    "timeout": "4s",
                    "retries": 15,
                },
            },
        },
    }


class Probe:
    def __init__(self, audio):
        self.password = secrets.token_hex(22)
        self.parts = []
        self.audio = audio
        self.transcripts = None

    def turn(self, url, phase):
        with requests.Session() as client:
            client.trust_env = False

            def call(path, body=None, files=None, status=200):
                response = client.request(
                    "POST" if body is not None or files else "GET",
                    url + "/api/v2" + path,
                    json=body,
                    files=files,
                    timeout=16,
                    allow_redirects=False,
                )
                check(
                    response.status_code == status,
                    f"{phase} {path} unexpected HTTP {response.status_code}",
                )
                return response

            # Registration is used only to seed two disposable accounts in a
            # blank, internal legacy instance before testing the closed site.
            info = call("/info").json()
            check(
                info["auth"]["local"]["registration_enabled"] is (phase == "seed"),
                "Registration policy",
            )

            def login(name):
                return {"username": name, "password": self.password}

            if phase == "seed":
                for name in ("helper", "visitor"):
                    call(
                        "/register",
                        {**login(name), "email": name + "@example.test", "language": "en"},
                        status=201,
                    )
                return
            call("/projects", status=401)
            client.headers["Authorization"] = (
                "Bearer " + call("/login", login("helper")).json()["token"]
            )
            check(call("/user").json()["username"] == "helper", "Wrong account")
            # No provider APIs: the exact recognized strings must survive each
            # change of the serving process. The model service has no network.
            caps = call("/ai/navigation").json()
            check(caps.get("local") and caps.get("alternate"), "Local speech service unavailable")
            text = []
            for mode in ("balanced", "clear"):
                data = call(
                    "/ai/navigation/transcribe",
                    {
                        "audio": b64encode(self.audio).decode(),
                        "site_engine": mode,
                        "source": "local",
                    },
                ).json()
                check(len(data["text"].strip()) >= 4, "Missing local transcription")
                text.append(data["text"])
            check(
                self.transcripts is None or self.transcripts == text, "Changed local speech results"
            )
            self.transcripts = text
            task_id = None
            if phase != "verify":
                project = call("/projects", {"title": phase}, status=201).json()
                task = call(
                    f"/projects/{project['id']}/tasks", {"title": "Case " + phase}, status=201
                ).json()
                task_id = task["id"]
                payload = ("Synthetic " + phase).encode()
                item = call(
                    f"/tasks/{task_id}/attachments",
                    files={"files": (phase + ".txt", payload)},
                    status=201,
                ).json()["success"][0]
                self.parts.append((task_id, task["title"], item["id"], item["file"]["id"], payload))
            for tid, title, aid, fid, payload in self.parts:
                check(call(f"/tasks/{tid}").json()["title"] == title, "Task changed")
                for path in (f"/tasks/{tid}/attachments/{aid}", f"/drive/files/{fid}/download"):
                    check(call(path).content == payload, "Missing or changed original")
            call("/logout", {})
            client.headers.clear()
            client.cookies.clear()
            client.headers["Authorization"] = (
                "Bearer " + call("/login", login("visitor")).json()["token"]
            )
            for tid, _, aid, fid, _ in self.parts:
                for path in (
                    f"/tasks/{tid}",
                    f"/tasks/{tid}/attachments/{aid}",
                    f"/drive/files/{fid}/download",
                ):
                    response = client.get(url + "/api/v2" + path, timeout=10, allow_redirects=False)
                    check(response.status_code in (403, 404), "Another account saw private content")
            call("/logout", {})
            print(
                f"PASS {phase} local ASR x2, {len(self.parts)} write sets, attachment, drive and account isolation"
            )


def exercise(work: Path, docker, clean, image, postgres, sample):
    check(os.geteuid() == 0, "Test creates temporary Linux 1000:1000 bind mounts")
    check(
        sample.is_file() and not sample.is_symlink() and sample.stat().st_size <= 480044,
        "Invalid fixture",
    )
    audio = sample.read_bytes()
    check(sha256(audio).hexdigest() == SAMPLE, "Unrecognized audio fixture")
    docker("image", "inspect", BASELINE, MODEL, postgres, "--format", "{{.Id}}")
    job = "a3host" + secrets.token_hex(8)
    env = {
        **clean,
        "HOST_TEST_PASSWORD": secrets.token_hex(32),
        "HOST_TEST_SECRET": secrets.token_hex(48),
        "ASTERING_NAVIGATION_IMAGE": MODEL,
        "ASTERING3_IMAGE": image,
    }
    (work / "site.json").write_text(json.dumps(fixture(work, postgres)))
    (work / "candidate.yml").write_bytes(RECIPE.read_bytes())
    # This exact companion is used on the .81 host. Pin the image, shorten
    # only synthetic health polling, and never reach the host's actual socket.
    companion = (RECIPE.parent / "compose.navigation.yml").read_text()
    (work / "navigation.yml").write_text(
        companion.replace("interval: 60s", "interval: 4s").replace(
            "restart: unless-stopped", "restart: 'no'"
        )
    )

    def compose(*args, candidate=False, seed=False):
        cmd = [
            "compose",
            "--project-name",
            job,
            "-f",
            "site.json",
            "-f",
            "navigation.yml",
            "--env-file",
            "/dev/null",
        ]
        if candidate:
            cmd += ["-f", "candidate.yml"]
        return docker(*cmd, *args, env={**env, "HOST_TEST_SEED": "true" if seed else "false"})

    plans = [
        json.loads(compose("config", "--format", "json", candidate=new)) for new in (False, True)
    ]
    validate(*plans, inspect_paths=False, image=image)
    for service in plans[1]["services"].values():
        check(not service.get("ports"), "Published port in lab")
        check(service["image"] in {BASELINE, MODEL, postgres, image}, "Wrong local image")
        for mount in service.get("volumes", []):
            if mount["type"] == "bind":
                check(
                    mount["source"] in (str(work / "navigation-run"), str(work / "files"))
                    or (
                        mount["source"]
                        in {"/proc/" + s for s in ("stat", "meminfo", "uptime", "loadavg")}
                        and mount["read_only"]
                    ),
                    "Unexpected source in private fixture",
                )
    up = ["up", "--wait", "-d", "--wait-timeout", "100", "--pull", "never", "--no-build"]

    def ident(service):
        value = compose("ps", "-q", service)
        check(re.fullmatch(r"[a-f0-9]{64}", value), "Container is not uniquely identified")
        return value

    def maintenance(*args):
        return compose(
            "run", "--rm", "--no-deps", "-T", "--pull", "never", "astering", *args, candidate=True
        )

    def inactive():
        check(not compose("ps", "-q", "astering"), "Previous service still running")
        counts = compose(
            "exec",
            "-T",
            "postgres",
            "psql",
            "-XAt",
            "-U",
            "lab",
            "-d",
            "demo",
            "-c",
            SESSIONS,
        )
        check_sessions(counts)

    def epoch(phase):
        new = phase in ("after", "verify")
        compose(*up, "--no-deps", "astering", candidate=new, seed=phase == "seed")
        container = ident("astering")
        info = json.loads(docker("inspect", container))[0]
        check(info["Image"] == (image if new else BASELINE), "Wrong running revision")
        check(
            not info["HostConfig"]["PortBindings"] and not info["HostConfig"]["Privileged"],
            "Unisolated application",
        )
        check(set(info["NetworkSettings"]["Networks"]) == {job + "_default"}, "Unexpected network")
        addr = ip_address(info["NetworkSettings"]["Networks"][job + "_default"]["IPAddress"])
        check(addr.version == 4 and addr.is_private and not addr.is_loopback, "Not internal")
        if new:
            check(
                info["Config"]["User"] == "1000:1000" and info["HostConfig"]["ReadonlyRootfs"],
                "Wrong runtime access",
            )
            check(info["Config"].get("StopTimeout") == 1800, "Wrong stop timeout")
        check((ident("postgres"), ident("navigation")) == peers, "Replaced a companion")
        probe.turn(f"http://{addr}:3456", phase)
        start = time.monotonic()
        compose("stop", "--timeout", "55", "astering", candidate=new)
        state = json.loads(docker("inspect", container))[0]["State"]
        check(state["ExitCode"] == 0 and not state["OOMKilled"], "Unclean stop")
        compose("rm", "-f", "astering", candidate=new)
        inactive()
        print(f"PASS {phase} drain + writer check {time.monotonic() - start:.2f}s")

    for kind in ("container", "volume", "network"):
        check(
            not docker(
                kind,
                "ls",
                "-aq" if kind == "container" else "-q",
                "--filter",
                "label=com.docker.compose.project=" + job,
            ),
            "Project collision",
        )
    print("Private deployment rehearsal", job, sha256(RECIPE.read_bytes()).hexdigest())
    try:
        compose(*up, "postgres", "navigation")
        check(
            json.loads(docker("network", "inspect", job + "_default"))[0]["Internal"],
            "Network must be private",
        )
        peers = ident("postgres"), ident("navigation")
        check(
            json.loads(docker("inspect", peers[1]))[0]["HostConfig"]["NetworkMode"] == "none",
            "Model must have no network",
        )
        validate(*plans, image)
        probe = Probe(audio)
        epoch("seed")
        epoch("before")
        revision = 0
        for operation, phase in (
            ("up", "after"),
            ("rollback-additions", "returned"),
            ("up", "verify"),
        ):
            inactive()
            check_activity(
                json.loads(maintenance("migrate", "activity")),
                revision,
                rollback=operation == "rollback-additions",
            )
            inactive()
            maintenance("migrate", operation)
            summary = maintenance("migrate", "status")
            match = re.fullmatch(r"base=\.81 revisions=(\d+)/(\d+) action=status", summary)
            check(
                match
                and int(match[2]) > 0
                and int(match[1]) == (0 if phase == "returned" else int(match[2])),
                "Migration state mismatch",
            )
            revision = int(match[1])
            check_activity(json.loads(maintenance("migrate", "activity")), revision, rollback=False)
            print("PASS activity sampled on both sides of", operation)
            if phase != "returned":
                maintenance("doctor")
            inactive()
            print("PASS", operation, summary)
            epoch(phase)
    finally:
        compose("down", "--volumes", "--timeout", "55")
    for kind in ("container", "volume", "network"):
        check(
            not docker(
                kind,
                "ls",
                "-aq" if kind == "container" else "-q",
                "--filter",
                "label=com.docker.compose.project=" + job,
            ),
            "Test resource left behind",
        )
    print("PASS one writer, both models and no peer replacement across three switches")
