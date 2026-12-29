"""Check environment-only storage roots and loopback listeners on disposable copies."""

import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import socket
import subprocess as sp
from tempfile import TemporaryDirectory
import time
from zipfile import ZipFile

import requests

from objects_conversations import DRIVE, create
from restore import candidate_binary, compose, database, dump, lab, restore, session, verify_lab


def legacy_command(db, stage, interface=":3456"):
    for path in (stage, *stage.rglob("*")):
        os.chown(path, 1000, 1000)
    return [*compose, "run", "--rm", "--pull", "never", "--no-deps", "--volume", f"{stage}:/fixture",
            "--workdir", "/fixture/work", "-e", f"ASTERING_DATABASE_DATABASE={db}",
            "-e", "ASTERING_SERVICE_ROOTPATH=/fixture/site", "-e", "ASTERING_FILES_BASEPATH=files",
            "-e", f"ASTERING_SERVICE_INTERFACE={interface}"]


@contextmanager
def go(db, stage, interface=":3456"):
    cid = sp.check_output([*legacy_command(db, stage, interface), "-d", "baseline"], text=True).strip()
    try:
        yield cid
    finally:
        sp.run(["docker", "stop", "-t", "6", cid], check=True, stdout=sp.DEVNULL)


def rust_env(db):
    return {
        "DATABASE_URL": f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
        "ASTERING_SERVICE_SECRET": os.environ["LAB_SECRET"],
        "ASTERING_SERVICE_PUBLICURL": lab["ORIGIN"] + "/",
    }


def cli(stage, env, *args):
    p = sp.run([candidate_binary(), *args], cwd=stage / "work", env=env,
               capture_output=True, timeout=30, text=True)
    for value in (os.environ["LAB_PASSWORD"], os.environ["LAB_SECRET"]):
        assert value not in p.stdout and value not in p.stderr
    assert p.returncode == 0, (args[0], p.stderr)


def wait_loopback(p, port):
    with requests.Session() as client:
        client.trust_env = False
        for _ in range(24):
            assert p.poll() is None, "Rust did not start with the configured loopback listener"
            for host in ("127.0.0.1", "[::1]"):
                base = f"http://{host}:{port}/api"
                try:
                    response = client.get(base + "/v2/health", timeout=0.25)
                    if response.ok:
                        return base
                except requests.RequestException:
                    pass
            time.sleep(0.1)
    raise AssertionError("Rust did not serve a loopback health request")


@contextmanager
def rust(stage, env, host="127.0.0.1"):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    bind = f"{host}:{port}"
    p = sp.Popen([candidate_binary(), "web"], cwd=stage / "work", stdout=sp.DEVNULL,
                 stderr=sp.DEVNULL, env={**env, "ASTERING_SERVICE_INTERFACE": bind})
    try:
        yield wait_loopback(p, port)
    finally:
        p.terminate()
        p.wait(timeout=12)


def root_path(db, stage):
    root = stage / "site"
    with go(db, stage) as cid:
        base = f"http://{lab['address'](cid)}:3456/api"
        lab["wait_for_service"](base)
        chat = create(session(base, "mapper"), "Synthetic private chat without files")
    [record] = (root / "files").glob(".tcymc-ai/conversations/*/*.enc")
    assert record.stem == chat.rsplit("/", 1)[1]
    entry = str(record.relative_to(root))
    assert not list((stage / "work" / "files").iterdir())
    sp.run([*legacy_command(db, stage), "baseline", "dump", "-f", "old-default"],
           check=True, capture_output=True, timeout=30)
    assert (root / "old-default.zip").is_file()

    env = {**rust_env(db), "ASTERING_SERVICE_ROOTPATH": str(root), "ASTERING_FILES_BASEPATH": "files"}
    cli(stage, env, "dump", "-f", "new-default")
    assert not (stage / "work" / "new-default.zip").exists(), "dump used cwd instead of service.rootpath"
    with ZipFile(root / "new-default.zip") as archive:
        assert archive.read(entry) == record.read_bytes()
    print("PASS environment-only dump defaults to service.rootpath and preserves private conversation ciphertext")

    payload = b"Original written by .81 under the configured root.\n"
    with go(db, stage) as cid:
        base = f"http://{lab['address'](cid)}:3456/api"
        lab["wait_for_service"](base)
        file_id = session(base, "mapper")(DRIVE, files={"file": ("old.txt", payload, "text/plain")}).json()["file_id"]
    assert (root / "files" / str(file_id)).read_bytes() == payload
    legacy_env = {**rust_env(db), "VIKUNJA_SERVICE_ROOTPATH": str(root), "VIKUNJA_FILES_BASEPATH": "files"}
    with rust(stage, legacy_env) as base:
        user = session(base, "mapper")
        assert user(f"{DRIVE}/{file_id}/download").content == payload
        added = b"Written by Rust under the same root.\n"
        new_id = user(DRIVE, files={"file": ("new.txt", added, "text/plain")}).json()["file_id"]
    assert (root / "files" / str(new_id)).read_bytes() == added
    assert not list((stage / "work" / "files").iterdir())
    with rust(stage, {**rust_env(db), "ASTERING_SERVICE_ROOTPATH": str(root)}) as base:
        assert session(base, "mapper")(f"{DRIVE}/{file_id}/download").content == payload
    print("PASS old alias, relative and default file paths use the configured root for reads and writes")


def loopback(db, stage):
    with go(db, stage, "localhost:3456") as cid:
        for _ in range(20):
            probe = sp.run(["docker", "run", "--rm", "--pull", "never", "--network", "container:" + cid,
                            "--entrypoint", "wget", "postgres:18.7-alpine", "-T", "2", "-qO-",
                            "http://127.0.0.1:3456/api/v2/health"], capture_output=True, timeout=8)
            if probe.returncode == 0:
                break
            time.sleep(0.15)
        assert probe.returncode == 0
    env = {**rust_env(db), "ASTERING_FILES_BASEPATH": str(stage / "site" / "files")}
    cli(stage, {**env, "ASTERING_SERVICE_INTERFACE": "localhost:3456"}, "healthcheck")
    with rust(stage, env, host="localhost") as base:
        assert session(base, "mapper")("/user").ok
    print("PASS .81 and Rust serve localhost; the database-only healthcheck accepts the same deployment configuration")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", choices=("all", "root", "listener"), default="all")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    for name, run in (("root", root_path), ("listener", loopback)):
        if args.case not in ("all", name):
            continue
        with database("a") as db, TemporaryDirectory(prefix=f"astering-config-{name}-") as temporary:
            root = Path(temporary)
            source = root / "baseline.pgdump"
            restore(db, source, dump("reference", source))
            stage = root / "mounted"
            for name in ("site", "work"):
                (stage / name / "files").mkdir(parents=True)
            run(db, stage)


if __name__ == "__main__":
    main()
