"""Internal HTTPS fixture. Never publish ports or copy the generated CA private key to the peer."""
from contextlib import contextmanager
import subprocess as sp
import time

from database_http import certificate
from restore import lab, out


@contextmanager
def private_peer(root, domain, program, documents):
    peer=root/"peer"
    peer.mkdir()
    for name in ("ca","untrusted"):
        certificate(root,root,name,"Private "+name,
                    "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign")
    certificate(root,root,"server","ephemeral",
                "basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:"+domain)
    for path in ("server.crt","server.key"):
        (peer/path).write_bytes((root/path).read_bytes())
    (peer/"peer.py").write_text(program)
    (peer/"mode").write_text("normal")
    for name, value in documents.items():
        assert name.isalnum()
        (peer/name).write_bytes(value)
    container=out("docker","run","--rm","--pull","never","-d","--network",lab["NETWORK"],"--memory=96m",
                  "--read-only","--cap-drop=ALL","--security-opt=no-new-privileges",
                  "-v",str(peer)+":/test:ro","-w","/test","python:3.12.16-slim-bookworm","python","-Bu","peer.py")
    try:
        def events():
            return sp.check_output(["docker","logs",container],stderr=sp.DEVNULL,text=True,timeout=5).splitlines()
        for _ in range(100):
            if events()==["ready"]:
                break
            time.sleep(.1)
        else:
            raise TimeoutError("Synthetic TLS peer failed to bind")
        yield lab["address"](container), events, peer/"mode"
    finally:
        sp.run(["docker","stop","-t","2",container],stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=10)
