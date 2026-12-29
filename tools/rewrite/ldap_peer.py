"""One temporary OpenLDAP service on the private fixture network. No published ports."""
from base64 import b64encode
from contextlib import contextmanager
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import ssl
import subprocess as sp
import time

from database_http import certificate
from restore import lab,out,verify_lab

PORT=1636
DN="dc=example,dc=test"
IMAGE="python:3.12.16-slim-bookworm"


def runtime(peer):
    """Use only the staged slapd package and its shared runtime libraries."""
    root=Path(os.environ["ASTERING_TEST_LDAP_ROOT"]).resolve(strict=True)
    assert root!=Path("/")
    loader=Path("/lib64/ld-linux-x86-64.so.2")
    libs=root/"usr/lib"
    binary=root/"usr/sbin/slapd"
    backend=libs/"ldap/back_mdb.so"
    assert binary.is_file() and backend.is_file() and loader.is_file()
    deps=peer/"lib"
    deps.mkdir()
    for path in (binary,backend):
        report=sp.check_output(["ldd",path],text=True,timeout=10,
            env={"PATH":os.environ["PATH"],"LD_LIBRARY_PATH":str(libs/"x86_64-linux-gnu")})
        assert "not found" not in report
        for line in report.splitlines():
            match=re.match(r"\s*(\w[\w.-]+) => (/[^ ]+) \(",line)
            if match:
                shutil.copyfile(match[2],deps/match[1])
    shutil.copy(loader,peer/"loader")
    shutil.copy(binary,peer/"slapd")
    shutil.copy(backend,deps/"back_mdb.so")
    for schema in ["core","cosine","inetorgperson"]:
        path=root/"etc/ldap/schema"/(schema+".schema")
        shutil.copyfile(path,peer/path.name)


def prepare(work,peer,ip,photo=None):
    manager=secrets.token_urlsafe(27)
    user="ld"+secrets.token_hex(7)
    password=secrets.token_urlsafe(25)
    certificate(work,work,"ca","Temporary directory",
                "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign")
    certificate(work,work,"server","ephemeral",
                f"basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:{ip}")
    for path in ("server.crt","server.key","ca.crt"):
        shutil.copyfile(work/path,peer/path)
    (peer/"directory.conf").write_text(f"""include /test/core.schema
include /test/cosine.schema
include /test/inetorgperson.schema
pidfile /run/slapd.pid
argsfile /run/slapd.args
modulepath /test/lib
moduleload back_mdb.so
TLSCertificateFile /test/server.crt
TLSCertificateKeyFile /test/server.key
TLSCACertificateFile /test/ca.crt
database mdb
maxsize 10485760
suffix "{DN}"
rootdn "cn=manager,{DN}"
rootpw {manager}
directory /run
access to attrs=userPassword
 by anonymous auth
 by * none
access to *
 by * read
""")
    portrait = "" if photo is None else "jpegPhoto:: " + b64encode(photo).decode("ascii") + "\n"
    (peer/"sample.ldif").write_text(f"""dn: {DN}
objectClass: domain
dc: example

dn: uid={user},{DN}
objectClass: inetOrgPerson
uid: {user}
cn: Test
sn: Directory
displayName: Local Test
mail: {user}@example.test
userPassword: {password}
{portrait}
dn: cn={user},{DN}
objectClass: groupOfNames
cn: {user}
description: Local group
member: uid={user},{DN}
""")
    flags=dict(AUTH_LDAP_ENABLED="true",AUTH_LDAP_HOST=ip,AUTH_LDAP_PORT=str(PORT),
               AUTH_LDAP_USETLS="true",AUTH_LDAP_VERIFYTLS="true",AUTH_LDAP_BASEDN=DN,
               AUTH_LDAP_BINDDN="cn=manager,"+DN,AUTH_LDAP_BINDPASSWORD=manager,
               AUTH_LDAP_USERFILTER="(uid=%s)",AUTH_LDAP_GROUPSYNCENABLED="true",
               AUTH_LDAP_GROUPSYNCUSESERVICEACCOUNT="true",
               AUTH_LDAP_GROUPSYNCFILTER="(&(objectClass=groupOfNames)(member={userdn}))")
    if photo is not None:
        flags["AUTH_LDAP_AVATARSYNCATTRIBUTE"] = "jpegPhoto"
    return flags,dict(username=user,password=password)


@contextmanager
def directory(work, *, photo=None):
    verify_lab()
    peer=work/"directory"
    peer.mkdir()
    runtime(peer)
    # The CA private key stays outside the mount. Neither process can read it.
    start="""while [ ! -f /test/ready ]; do sleep 0.1; done
/test/loader --library-path /test/lib /test/slapd -Tadd -f /test/directory.conf -l /test/sample.ldif
exec /test/loader --library-path /test/lib /test/slapd -d 0 -f /test/directory.conf -h ldaps://0.0.0.0:1636"""
    container=out("docker","run","--pull","never","-d","--network",lab["NETWORK"],"--memory=96m",
                  "--read-only","--cap-drop=ALL","--security-opt=no-new-privileges","--ulimit","nofile=1024:1024",
                  "--tmpfs","/run:size=24m","-v",str(peer)+":/test:ro","-w","/test",IMAGE,"sh","-ec",start)
    try:
        ip=lab["address"](container)
        flags,login=prepare(work,peer,ip,photo)
        (peer/"ready").touch()
        tls=ssl.create_default_context(cafile=str(work/"ca.crt"))
        for _ in range(60):
            try:
                connection=socket.create_connection((ip,PORT),timeout=.5)
            except OSError:
                if out("docker","inspect","-f","{{.State.Running}}",container)!="true":
                    raise RuntimeError("Temporary slapd stopped")
                time.sleep(.08)
                continue
            with connection,tls.wrap_socket(connection,server_hostname=ip):
                break
        else:
            raise TimeoutError("Temporary slapd failed to initialize")
        yield flags,login
    finally:
        sp.run(["docker","rm","-fv",container],stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=12,check=True)
