"""Temporary OpenLDAP and ephemeral local CA, never an external directory."""
from contextlib import contextmanager
from pathlib import Path
import base64
import os
import resource
import secrets
import socket
import ssl
import subprocess
import time

def generate(work):
    def openssl(*args):
        subprocess.run(["openssl",*args],cwd=work,check=True,
                       stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    openssl("req","-new","-x509","-newkey","ec","-pkeyopt","ec_paramgen_curve:prime256v1",
            "-days","1","-nodes","-subj","/CN=Astering local directory test authority",
            "-addext","basicConstraints=critical,CA:TRUE","-addext","keyUsage=critical,keyCertSign,cRLSign",
            "-keyout","ca.key","-out","ca.pem")
    openssl("req","-new","-newkey","ec","-pkeyopt","ec_paramgen_curve:prime256v1",
            "-nodes","-subj","/CN=localhost","-keyout","key.pem","-out","csr.pem")
    (work/"extensions").write_text("subjectAltName=IP:127.0.0.1,DNS:localhost\n"
                                   "basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n")
    openssl("x509","-req","-in","csr.pem","-CA","ca.pem","-CAkey","ca.key","-CAcreateserial",
            "-days","1","-out","cert.pem","-extfile","extensions")

@contextmanager
def directory(work,avatar):
    """Use a private dpkg-deb extract without installing any system service."""
    root=Path(os.environ.get("ASTERING_TEST_LDAP_ROOT","/"))
    libs=root/"usr/lib"
    binary=root/"usr/sbin/slapd"
    if not binary.is_file():
        raise RuntimeError("Set ASTERING_TEST_LDAP_ROOT to a local OpenLDAP package tree")
    env={"LD_LIBRARY_PATH":str(libs/"x86_64-linux-gnu")}
    generate(work)
    manager=secrets.token_urlsafe(27)
    user="ld"+secrets.token_hex(7)
    password=secrets.token_urlsafe(25)
    suffix="dc=example,dc=test"
    dn="uid="+user+","+suffix
    config=work/"directory.conf"
    (work/"data").mkdir()
    schema=root/"etc/ldap/schema"
    config.write_text(f"""include {schema}/core.schema
include {schema}/cosine.schema
include {schema}/inetorgperson.schema
pidfile {work}/slapd.pid
argsfile {work}/slapd.args
modulepath {libs}/ldap
moduleload back_mdb
TLSCertificateFile {work}/cert.pem
TLSCertificateKeyFile {work}/key.pem
TLSCACertificateFile {work}/ca.pem
database mdb
maxsize 10485760
suffix "{suffix}"
rootdn "cn=manager,{suffix}"
rootpw {manager}
directory {work}/data
access to attrs=userPassword
 by anonymous auth
 by * none
access to *
 by * read
""")
    sample=work/"fixture.ldif"
    sample.write_text(f"""dn: {suffix}
objectClass: domain
dc: example

dn: {dn}
objectClass: inetOrgPerson
uid: {user}
cn: Test
sn: Directory
displayName: Local Test
mail: {user}@example.test
userPassword: {password}
jpegPhoto:: {base64.b64encode(avatar).decode()}

dn: cn={user},{suffix}
objectClass: groupOfNames
cn: {user}
description: Local group
member: {dn}
""")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        port=sock.getsockname()[1]
    command=[str(binary)]
    subprocess.run([*command,"-Tadd","-f",str(config),"-l",str(sample)],
        env=env,cwd=work,check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    def bound():
        resource.setrlimit(resource.RLIMIT_NOFILE,(1024,1024))
    process=subprocess.Popen([*command,"-d","0","-f",str(config),"-h",f"ldaps://127.0.0.1:{port}"],
        env=env,cwd=work,preexec_fn=bound,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            if process.poll() is not None:
                raise RuntimeError("temporary slapd stopped")
            try:
                peer=socket.create_connection(("127.0.0.1",port),timeout=.5)
            except OSError:
                time.sleep(.06)
                continue
            with peer,ssl.create_default_context(cafile=str(work/"ca.pem")).wrap_socket(peer,server_hostname="127.0.0.1"):
                break
        else:
            raise RuntimeError("temporary slapd startup failed")
        yield {
            "SSL_CERT_FILE":str(work/"ca.pem"),
            "ASTERING_AUTH_LDAP_ENABLED":"true",
            "ASTERING_AUTH_LDAP_HOST":"127.0.0.1",
            "ASTERING_AUTH_LDAP_PORT":str(port),
            "ASTERING_AUTH_LDAP_BASEDN":suffix,
            "ASTERING_AUTH_LDAP_BINDDN":"cn=manager,"+suffix,
            "ASTERING_AUTH_LDAP_BINDPASSWORD":manager,
            "ASTERING_AUTH_LDAP_USERFILTER":"(uid=%s)",
            "ASTERING_AUTH_LDAP_GROUPSYNCENABLED":"true",
            "ASTERING_AUTH_LDAP_AVATARSYNCATTRIBUTE":"jpegPhoto",
        },{"username":user,"password":password}
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
