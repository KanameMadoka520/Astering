"""Directory-only CA, credential-free diagnostics and login-source reconciliation."""
import json
import os
from pathlib import Path
import secrets
import subprocess as sp
from tempfile import TemporaryDirectory

from database_http import certificate
from ldap_peer import directory
from restore import created, database, dump, manifest, restore, verify_lab
from traffic_http import BIN, config, sql


def check(db, work, flags, credentials):
    assert db in created
    files=work/"files"
    files.mkdir()
    private=secrets.token_urlsafe(34)
    issuer="https://login.example.invalid"
    marker="example-user-12345"
    forbidden=[private,issuer,marker,os.environ["LAB_SECRET"],os.environ["LAB_PASSWORD"],
        flags["AUTH_LDAP_BINDPASSWORD"],credentials["username"],"-----BEGIN"]
    ca=(work/"ca.crt").read_text()
    certificate(work,work,"untrusted","Untrusted",
        "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign")
    wrong=(work/"untrusted.crt").read_text()
    profile=work/"site.yaml"
    profile.write_text("auth:\n  ldap:\n    ca_pem:\n      file: ca.crt\n")

    def doctor(*cmd, probe=False, rejected=False, shared=None, **options):
        env=config(db,files,**(flags|options))
        if shared:
            env["SSL_CERT_FILE"]=str(shared)
        args=[BIN,*cmd,"doctor"]
        if probe:
            args.append("--probe-services")
        run=sp.run(args,env=env,capture_output=True,timeout=27,text=True)
        assert not any(word in run.stdout+run.stderr for word in forbidden)
        assert (run.returncode>0 if rejected else run.returncode==0)
        return run.stdout

    before=manifest(db,files)
    for value in ["",ca+ca,ca+"trailing",ca.replace("END CERTIFICATE","END WRONG"),
            (work/"ca.key").read_text(),(work/"server.crt").read_text()]:
        assert "FAIL] LDAP" in doctor(rejected=True,AUTH_LDAP_CA_PEM=value)
    assert "FAIL] LDAP" in doctor(rejected=True,AUTH_LDAP_USETLS="false",
                                  AUTH_LDAP_HOST="127.0.0.1",AUTH_LDAP_CA_PEM=ca)
    print("PASS empty, extra, malformed, private-key, leaf and plaintext CA settings refused")

    assert "network not probed" in doctor(AUTH_LDAP_CA_PEM=wrong)
    assert "directory available" in doctor("--config",str(profile),probe=True)
    assert "directory available" in doctor(probe=True,AUTH_LDAP_CA_PEM=ca,shared=work/"untrusted.crt")
    assert "FAIL] LDAP" in doctor(probe=True,rejected=True,AUTH_LDAP_CA_PEM=wrong,shared=work/"ca.crt")
    assert manifest(db,files)==before
    print("PASS explicit YAML and env CA, doctor opt-in network, no fallback to process trust store")

    sql(db,f"""INSERT INTO users (username,issuer,subject,status,bot_owner_id,created,updated)
        VALUES ('{marker}','{issuer}','s1',0,0,now(),now()),
               ('test-disabled','{issuer}','s1',2,0,now(),now()),
               ('test-agent','{issuer}','s2',0,1,now(),now()),
               ('test-ldap','ldap',NULL,0,0,now(),now()),
               ('test-legacy',NULL,'s3',0,0,now(),now());
        INSERT INTO teams(name,issuer,external_id,created_by_id)
        VALUES ('demo-a','ldap','dup',1),('demo-b','ldap','dup',1)""")
    before=manifest(db,files)
    report=doctor(AUTH_LOCAL_ENABLED="false",AUTH_LDAP_ENABLED="false")
    for warning in ["accounts without issuer", "directory accounts with LDAP disabled or invalid",
           "accounts missing configured OpenID issuer", "external accounts without subject",
           "external accounts with ambiguous subject","ambiguous external team bindings"]:
        assert f"{warning}=1\n" in report,warning
    assert "local accounts with local sign-in disabled" in report
    print("PASS disabled providers, missing and ambiguous bindings, excluded bots and inactive users")

    def configured(name):
        settings=dict(demo=dict(name="Login",authurl=name,clientid="fixture",clientsecret=private))
        return doctor(AUTH_OPENID_ENABLED="true",AUTH_OPENID_PROVIDERS=json.dumps(settings))
    assert "missing configured OpenID issuer" not in configured(issuer)
    assert "missing configured OpenID issuer=1" in configured(issuer+"/")
    assert manifest(db,files)==before
    print("PASS exact OpenID issuer including trailing slash, no exposed identity values or persistent changes")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("b") as db, TemporaryDirectory() as work:
        root=Path(work)
        pg=root/"state.pgdump"
        restore(db,pg,dump("reference",pg))
        with directory(root) as (flags,credentials):
            check(db,root,flags,credentials)
