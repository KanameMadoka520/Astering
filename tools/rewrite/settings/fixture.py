"""Create one synthetic browser account on the verified private candidate DB.

Invoked inside tools/rewrite/preview.py. The regular preview service never
changes its registration policy. No credentials in argv, stdout or evidence.
"""
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import re
import runpy
import socket
import subprocess
import sys
import tempfile


def create():
    root = Path(__file__).resolve().parents[3]
    lab = runpy.run_path(str(root / "server/crates/identity/tests/interop.py"))
    db = lab["output"](*lab["COMPOSE"], "ps", "-q", "db")
    pg = lab["address"](db)
    if (not pg or pg != os.environ["LAB_PG"]
            or not os.environ["DATABASE_URL"].endswith("@" + pg + ":5432/candidate")
            or not re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", os.environ["LAB_ORIGIN"])
            or lab["output"]("docker", "network", "inspect", "-f",
                             "{{.Internal}}", lab["NETWORK"]) != "true"):
        raise SystemExit("Synthetic candidate lab only")
    signup = json.load(sys.stdin)
    user = signup["username"]
    if (not re.fullmatch(r"(?:studio|profile)[0-9a-f]{10}", user)
            or not re.fullmatch(r"[0-9a-f]{40}", signup["password"])):
        raise SystemExit("Expected a disposable fixture")
    binary = root / "server/target" / os.environ.get("ASTERING_TEST_PROFILE", "debug") / "astering"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    addr = f"127.0.0.1:{port}"
    with tempfile.TemporaryDirectory() as temp:
        env = {
            "DATABASE_URL": os.environ["DATABASE_URL"],
            "ASTERING_SERVICE_INTERFACE": addr,
            "ASTERING_SERVICE_PUBLICURL": "http://" + addr + "/",
            "ASTERING_SERVICE_SECRET": os.environ["ASTERING_SERVICE_SECRET"],
            "ASTERING_FILES_BASEPATH": temp,
            "ASTERING_SERVICE_ENABLEREGISTRATION": "true",
        }
        app = subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL)
        try:
            lab["wait_for_service"]("http://" + addr + "/api")
            if app.poll() is not None:
                raise SystemExit("Candidate port collision")
            signup = {"username": user, "password": signup["password"],
                      "language": "zh-CN", "email": user + "@example.test"}
            connection = HTTPConnection("127.0.0.1", port, timeout=15)
            connection.request("POST", "/api/v2/register", json.dumps(signup),
                               headers={"Content-Type": "application/json"})
            status = connection.getresponse().status
            connection.close()
            if status != 201:
                raise SystemExit(f"Candidate registration returned {status}")
        finally:
            app.terminate()
            app.wait(timeout=10)


if __name__ == "__main__":
    create()
