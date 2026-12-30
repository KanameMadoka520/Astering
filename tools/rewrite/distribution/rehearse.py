"""Build a verified, locally produced archive on a disposable internal Compose network.

This runner accepts only the digest of a trusted local build. Its project,
container names, database credentials, volumes and image tag are fresh for
every run. It never uses the active preview project or its environment.
"""

import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile

import requests

from package import INVENTORY, MAX_BYTES, check, sha, verify
from encoded_assets import verify_transfers

REPO = Path(__file__).resolve().parents[3]
PREVIEW = "tools/rewrite/preview/"
POSTGRES = "postgres:18.7-alpine"


def terminate(_signal, _frame):
    raise SystemExit(143)


def source(revision, name):
    return subprocess.check_output(["git", "show", revision + ":" + PREVIEW + name], cwd=REPO)


def inspect_service(docker, compose, project, image):
    network = project + "_default"
    details = json.loads(docker("network", "inspect", network))[0]
    check(
        details["Internal"] and details["Labels"]["com.docker.compose.project"] == project,
        "Unexpected network",
    )
    services = {}
    for service in ("db", "candidate"):
        identity = compose("ps", "-q", service)
        check(re.fullmatch(r"[a-f0-9]{64}", identity), "Ambiguous service")
        # Do not log inspect output. It includes the disposable DB login.
        info = json.loads(docker("container", "inspect", identity))[0]
        check(info["Config"]["Labels"]["com.docker.compose.project"] == project, "Wrong project")
        check(info["State"]["Health"]["Status"] == "healthy", "Service not healthy")
        check(
            not info["HostConfig"]["PortBindings"]
            and not any(info["NetworkSettings"]["Ports"].values()),
            "Host port mapped",
        )
        check(set(info["NetworkSettings"]["Networks"]) == {network}, "Extra network")
        check(not info["HostConfig"]["Privileged"], "Privileged container")
        for mount in info["Mounts"]:
            check(
                mount["Type"] == "tmpfs"
                or (mount["Type"] == "volume" and mount["Name"].startswith(project + "_")),
                "External volume",
            )
        services[service] = info
    app = services["candidate"]
    check(app["Image"] == image and app["HostConfig"]["ReadonlyRootfs"], "Wrong image or root")
    check(
        app["Config"]["User"] == "10001:10001" and "ALL" in app["HostConfig"]["CapDrop"],
        "Unexpected process permissions",
    )
    address = ipaddress.ip_address(app["NetworkSettings"]["Networks"][network]["IPAddress"])
    check(address.is_private and not address.is_loopback and address.version == 4, "Wrong origin")
    return "http://" + str(address) + ":3456", {k: v["Id"] for k, v in services.items()}


def read_assets(origin, record):
    with requests.Session() as client:
        client.trust_env = False
        ready = client.get(origin + "/ready", timeout=5, allow_redirects=False)
        check(ready.status_code == 200 and not ready.content, "Application not ready")
        for path in (
            "index.html",
            "web-version.json",
            "sw.js",
            "manifest.webmanifest",
            "favicon.ico",
        ):
            # The SPA entry is served at / and known deep links. Unknown
            # file names, including /index.html, deliberately return 404.
            url = origin + ("/" if path == "index.html" else "/" + path)
            result = client.get(url, timeout=10, allow_redirects=False)
            check(result.status_code == 200, f"Failed to fetch {path} (HTTP {result.status_code})")
            expected = record["files"]["site/" + path]["sha256"]
            check(hashlib.sha256(result.content).hexdigest() == expected, "Changed asset " + path)
        if "inventory" in record:
            for path in INVENTORY:
                if path not in record["files"]:
                    continue
                public = path.removeprefix("site")
                result = client.get(origin + public, timeout=12, allow_redirects=False)
                mime = "application/json" if public.endswith(".json") else "text/plain"
                check(
                    result.status_code == 200 and result.headers["Content-Type"].startswith(mime),
                    "Missing or unexpected response for " + path,
                )
                check(
                    hashlib.sha256(result.content).hexdigest() == record["files"][path]["sha256"],
                    "Component documentation differs from package",
                )
            print("PASS delivered component documentation, types and bytes")
        verify_transfers(client, origin, record["files"])
        print("PASS served entry, version, worker, manifest and favicon match package")


def execute(work, args):
    bundle = work / "source.tar.gz"
    check(
        args.archive.is_file() and args.archive.stat().st_size <= MAX_BYTES, "Not a local archive"
    )
    shutil.copyfile(args.archive, bundle)
    record = verify(bundle, args.commit, args.sha256)
    dockerfile = source(args.commit, "Dockerfile")
    check(
        hashlib.sha256(dockerfile).hexdigest() == record["files"]["Dockerfile"]["sha256"]
        and (REPO / PREVIEW / "Dockerfile").read_bytes() == dockerfile,
        "Review recipe changes before running the probe",
    )
    base = re.search(rb"^FROM (debian:trixie-slim@sha256:[a-f0-9]{64})$", dockerfile, re.M)
    check(base is not None, "Runtime base must be pinned")
    trust = re.search(rb"^FROM (alpine:3\.24@sha256:[a-f0-9]{64}) AS trust$", dockerfile, re.M)
    if b"COPY --from=trust" in dockerfile:
        check(trust is not None, "The CA bundle image must be pinned")
    for name in ("smoke.py", "compose.yml"):
        content = source(args.commit, name)
        check(content == (REPO / PREVIEW / name).read_bytes(), "Review probe changes " + name)
        (work / name).write_bytes(content)
    job = "a3dist" + secrets.token_hex(8)
    tag = "astering3-qa:" + job
    login = secrets.token_urlsafe(34)
    clean = dict(
        PATH=os.environ["PATH"],
        HOME=str(work),
        DOCKER_CONFIG=str(work / ".docker"),
        DOCKER_HOST="unix:///var/run/docker.sock",
        LANG="C.UTF-8",
    )
    credentials = dict(
        PREVIEW_PASSWORD=secrets.token_urlsafe(32),
        PREVIEW_SECRET=secrets.token_urlsafe(48),
        PREVIEW_IMAGE=tag,
    )

    def docker(*argv, env=None, **kwargs):
        out = subprocess.run(
            ["docker", *argv],
            env=env or clean,
            cwd=work,
            stdout=subprocess.PIPE,
            check=True,
            timeout=180,
            **kwargs,
        )
        return out.stdout.decode().strip()

    def compose(*argv, **kwargs):
        return docker(
            "compose",
            "--project-name",
            job,
            "-f",
            "compose.yml",
            "--env-file",
            "/dev/null",
            *argv,
            env={**clean, **credentials},
            **kwargs,
        )

    images = [POSTGRES, base.group(1).decode()]
    if trust:
        images.append(trust.group(1).decode())
    docker("image", "inspect", *images, "--format", "{{.Id}}")
    check(not docker("image", "ls", "-q", tag), "Tag collision")
    for resource in ("network", "volume", "container"):
        check(
            not docker(resource, "ls", "-q", "--filter", "label=com.docker.compose.project=" + job),
            "Project already exists",
        )
    print(
        "Probe",
        job,
        "source",
        record["revision"],
        "files",
        len(record["files"]),
        "sha256",
        sha(bundle),
    )
    built = False
    try:
        # Docker receives the same verified bytes. No checkout or environment
        # files are added to the build context.
        with bundle.open("rb") as stream:
            docker("build", "--network=none", "--pull=false", "-t", tag, "-", stdin=stream)
        built = True
        info = json.loads(docker("image", "inspect", tag))[0]
        image = info["Id"]
        config = info["Config"]
        check(
            config["User"] == "10001:10001"
            and config["StopSignal"] == "SIGTERM"
            and config["Entrypoint"] == ["/usr/local/bin/astering"]
            and config["Cmd"] == ["serve"]
            and "linux-" + info["Architecture"] == record["platform"],
            "Unexpected image defaults",
        )
        actual = docker(
            "run",
            "--network=none",
            "--read-only",
            "--rm",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--pull=never",
            image,
            "version",
        )
        check(actual == "Astering " + record["version"], "Wrong binary")
        print("PASS offline non-root runtime", actual, image, info["Size"])
        up = ["up", "-d", "--wait", "--wait-timeout", "105", "--no-build", "--pull", "never"]
        try:
            compose(*up, "db")

            def migrate(operation):
                return compose(
                    "run",
                    "--rm",
                    "-T",
                    "--no-deps",
                    "--pull",
                    "never",
                    "candidate",
                    "migrate",
                    operation,
                )

            check(migrate("status") == "empty", "New project did not start with a blank database")
            migrate("init")
            status = migrate("status")
            versions = re.fullmatch(r"base=\.81 revisions=(\d+)/(\d+) action=status", status)
            check(
                versions and int(versions[1]) > 0 and versions[1] == versions[2],
                "Schema creation failed",
            )
            print("PASS initialized fresh private database")
            compose(*up, "candidate")
            origin, first = inspect_service(docker, compose, job, image)
            compose(
                "exec",
                "-T",
                "candidate",
                "astering",
                "user",
                "create",
                "--password-stdin",
                "-u",
                "preview",
                "-e",
                "preview@example.test",
                input=(login + "\n").encode(),
            )
            for expected in ("created", "reused"):
                if expected == "reused":
                    compose(*up, "--no-deps", "--force-recreate", "candidate")
                    origin, second = inspect_service(docker, compose, job, image)
                    check(
                        first["db"] == second["db"] and first["candidate"] != second["candidate"],
                        "Did not replace just the app",
                    )
                read_assets(origin, record)
                evidence = subprocess.check_output(
                    [sys.executable, "-B", "smoke.py"],
                    cwd=work,
                    env={**clean, "PREVIEW_LOGIN": login, "PREVIEW_ORIGIN": origin},
                    timeout=90,
                ).decode()
                check(
                    evidence.strip().endswith("passed. " + expected),
                    "Unexpected persistence result",
                )
                print(evidence.strip())
        finally:
            compose("down", "--volumes", "--timeout", "45")
        if args.host_sample:
            from legacy_host import exercise

            exercise(work, docker, clean, image, POSTGRES, args.host_sample)
    finally:
        if built:
            docker("image", "rm", tag)
    for resource in ("network", "volume", "container"):
        check(
            not docker(resource, "ls", "-q", "--filter", "label=com.docker.compose.project=" + job),
            "Temporary resource remains",
        )
    print("PASS isolated replacement and cleanup", job)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument(
        "--host-sample",
        type=Path,
        help="Also test the .81 Compose overlay with pinned synthetic speech and private fixtures",
    )
    args = parser.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    with tempfile.TemporaryDirectory(prefix="astering3-package-") as directory:
        execute(Path(directory), args)
