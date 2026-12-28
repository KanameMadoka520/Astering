"""Use two independent synthetic sites so an origin mix-up would address a real but unrelated note."""
from contextlib import contextmanager
import json
import socket
import subprocess as sp
import uuid

import requests

from browser_accounts import proxy
from restore import database, dump, restore, verify_lab
from traffic_http import candidate


@contextmanager
def site(root, stage, archive, digest, env):
    work = root / stage
    files = work / "files"
    files.mkdir(parents=True)
    with database(stage) as db:
        restore(db, archive, digest)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        home = "https://127.0.0.1:" + str(port)
        with candidate(db, files, SERVICE_PUBLICURL=home + "/", SERVICE_ENABLEREGISTRATION="true",
                       SERVICE_IPEXTRACTIONMETHOD="xff", SERVICE_TRUSTEDPROXIES="127.0.0.1/32") as base, \
                proxy(work, port, base), requests.Session() as session:
            session.trust_env = False
            sp.run(["keytool", "-importcert", "-noprompt", "-alias", stage, "-file", "test.pem",
                    "-keystore", root / "loopback.jks", "-storetype", "JKS", "-storepass", "publiccerts"],
                   cwd=work, env=env, check=True, timeout=15)

            def exchange(path, payload=None, token=None, status=200):
                headers = {"Origin": home}
                if token:
                    headers["Authorization"] = "Bearer " + token
                session.cookies.clear()
                response = session.request("POST" if payload else "GET", home + "/api/v2" + path,
                                           json=payload, headers=headers, allow_redirects=False,
                                           verify=str(work / "test.pem"), timeout=12)
                assert response.status_code == status, (path, response.status_code)
                return response

            def login(credentials):
                response = exchange("/login", credentials)
                cookies = [c for c in response.cookies if c.name == "vikunja_refresh_token"]
                assert len(cookies) == 2 and cookies[0].value == cookies[1].value
                return {"origin": home, "cookie": cookies[0].name + "=" + cookies[0].value,
                        "token": response.json()["token"]}

            def register():
                username = "native-" + uuid.uuid4().hex[:12]
                credentials = {"username": username, "password": uuid.uuid4().hex}
                response = exchange("/register", {**credentials, "email": username + "@example.test"}, status=201)
                identity = login(credentials)
                identity["id"] = response.json()["id"]
                return identity, credentials

            owner, account = register()
            note = exchange("/notes", {"title": "离线演练"}, owner["token"], 201).json()["id"]
            owner.update(note=note, client_id=str(uuid.uuid4()), text="合成录音-" + uuid.uuid4().hex)

            def check(other):
                token = login(account)["token"]
                path = "/notes/" + str(note)
                rows = exchange(path + "/segments", token=token).json()["items"]
                assert len(rows) == 1 and rows[0]["client_id"] == owner["client_id"]
                assert rows[0]["text"] == owner["text"]
                article = exchange(path, token=token).json()["content"]
                assert article.count(owner["text"]) == 1 and other["text"] not in article
                assert "older sample" not in article

            yield owner, register, lambda: {**login(account), "id": owner["id"]}, check


def verify(work, env, classpath):
    verify_lab()
    root = work / "session"
    root.mkdir()
    archive = root / "base"
    digest = dump("reference", archive)
    with site(root, "a", archive, digest, env) as (first, register, again, check_first), \
            site(root, "b", archive, digest, env) as (second, _, _, check_second):
        assert first["id"] == second["id"] and first["note"] == second["note"]
        peer, _ = register()
        payload = {"first": first, "peer": peer, "second": second, "returning": again()}
        sp.run(["java", "-ea", "-Xmx192m", "-Djavax.net.ssl.trustStore=" + str(root / "loopback.jks"),
                "-Djavax.net.ssl.trustStoreType=JKS", "-cp", classpath, "space.tcymc.astering.SessionCheck"],
               cwd=root, env=env, input=json.dumps(payload).encode(), check=True, timeout=85)
        check_first(second)
        check_second(first)
        print("PASS two independent Rust databases with equal IDs each received only their own segment and article")
