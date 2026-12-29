"""Install the audited release archive into a new private PostgreSQL instance."""

import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import pty
import re
from secrets import token_hex
import select
import shutil
import signal
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from browser_env import browser_env
from distribution.package import sha, verify

ROOT = Path(__file__).resolve().parents[2]
COMMIT = "12e4d2296bfe1dcdd8dbdf24b50ed9028bff9acf"
DIGEST = "dc282896dfd085e7461623d5cdbe9cb323e79382ff563479561088eecb9ba2ac"
ARCHIVE = "Astering-v3.0.0-dev-linux-amd64-12e4d2296bfe.tar.gz"
POSTGRES = "postgres:18.7-alpine"
BASE_IMAGE = "debian:trixie-slim@sha256:62bd423aeee912639ca8ee681c2b762cb3e25137e0a92b20be455898a9f034ad"
ORIGIN = "http://127.0.0.1:13458"
UID = 10001
DB = "installtrial"
ROLE = "install_app"
OPERATOR = "first-operator"
TASK = "Check the installation receipt"
PROJECT = "First installation project"


def terminate(_signal, _frame):
    raise SystemExit(143)


class Rehearsal:
    def __init__(self, work, evidence):
        self.tag = "a3-install-" + token_hex(7)
        self.work = work
        self.evidence = evidence
        self.admin_password, self.db_password = token_hex(24), token_hex(24)
        self.site_secret, self.operator_password = token_hex(32), token_hex(22)
        self.redactions = [self.admin_password, self.db_password, self.site_secret, self.operator_password]
        self.env = dict(PATH=os.environ["PATH"], LANG="C.UTF-8", DOCKER_CONFIG=str(work / "docker"),
                        DOCKER_HOST="unix:///var/run/docker.sock")
        self.runtime = work / "runtime"
        self.files = work / "files"
        self.secrets = work / "secrets"
        self.pg_files = work / "postgres"
        self.pg_name = self.tag + "-pg"
        self.net = self.tag + "-net"

    def redact(self, text):
        for secret in self.redactions:
            text = text.replace(secret, "[redacted]")
        return text

    def docker(self, *args, data=None, code=0, timeout=30):
        proc = subprocess.run(["docker", *args], input=data, capture_output=True, text=True,
                              env=self.env, timeout=timeout)
        if proc.returncode != code:
            raise RuntimeError(f"Docker {args[0]} returned {proc.returncode}: " + self.redact(proc.stderr[-1400:]))
        return proc.stdout.strip()

    def secret_file(self, path, value, *, app=False):
        path.write_text(value + "\n")
        path.chmod(0o400 if app else 0o600)
        if app:
            os.chown(path, UID, UID)

    def extract(self, origin):
        snapshot = self.work / ARCHIVE
        shutil.copyfile(origin, snapshot)
        record = verify(snapshot, COMMIT, DIGEST)
        self.runtime.mkdir(mode=0o755)
        self.runtime.chmod(0o755)
        subprocess.run(["tar", "--no-same-owner", "--same-permissions", "-xzf", str(snapshot),
                        "-C", str(self.runtime)], check=True)
        for directory in self.runtime.rglob("*"):
            if directory.is_dir():
                directory.chmod(0o755)
        assert sha(self.runtime / "astering") == record["files"]["astering"]["sha256"]
        assert sha(self.runtime / "site/index.html") == record["files"]["site/index.html"]["sha256"]
        self.files.mkdir(mode=0o700)
        self.secrets.mkdir(mode=0o700)
        os.chown(self.files, UID, UID)
        os.chown(self.secrets, UID, UID)
        self.secret_file(self.secrets / "db-password", self.db_password, app=True)
        self.secret_file(self.secrets / "service-secret", self.site_secret, app=True)
        self.secret_file(self.work / "pg-admin-password", self.admin_password)
        return record

    def inspect(self, name):
        item = json.loads(self.docker("container", "inspect", name))[0]
        assert item["Config"]["Labels"]["astering.install-rehearsal"] == self.tag
        assert not item["HostConfig"]["PortBindings"]
        assert not any((item["NetworkSettings"]["Ports"] or {}).values())
        assert not item["HostConfig"]["Privileged"]
        return item

    def sql(self, stmt, db=DB):
        return self.docker("exec", "-i", self.pg_name, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                           "-U", "install_admin", "-d", db, data=stmt)

    @contextmanager
    def postgres(self):
        self.docker("image", "inspect", POSTGRES, BASE_IMAGE)
        self.pg_files.mkdir(mode=0o700)
        # PostgreSQL drops root and must traverse the mounted parent to reach PGDATA.
        self.pg_files.chmod(0o755)
        self.docker("network", "create", "--internal", "--label", "astering.install-rehearsal=" + self.tag, self.net)
        try:
            network = json.loads(self.docker("network", "inspect", self.net))[0]
            assert network["Internal"] and network["Labels"]["astering.install-rehearsal"] == self.tag
            self.docker("create", "--pull=never", "--name", self.pg_name, "--network", self.net,
                        "--label", "astering.install-rehearsal=" + self.tag, "--pids-limit", "130",
                        "--memory", "512m", "--cpus", "1.25",
                        "--mount", f"type=bind,src={self.pg_files},dst=/var/lib/postgresql",
                        "--mount", f"type=bind,src={self.work / 'pg-admin-password'},dst=/run/install-pg-password,readonly",
                        "-e", "POSTGRES_USER=install_admin", "-e", "POSTGRES_DB=postgres",
                        "-e", "POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=trust",
                        "-e", "POSTGRES_PASSWORD_FILE=/run/install-pg-password", POSTGRES)
            try:
                self.docker("start", self.pg_name)
                self.wait_postgres()
                self.make_role()
                yield
            finally:
                self.docker("rm", "-f", self.pg_name)
        finally:
            self.docker("network", "rm", self.net)

    def wait_postgres(self):
        for _ in range(90):
            status = self.inspect(self.pg_name)["State"]
            if not status["Running"]:
                log = subprocess.run(["docker", "logs", "--tail", "12", self.pg_name], env=self.env,
                                     capture_output=True, text=True, timeout=5)
                raise RuntimeError("Disposable PostgreSQL exited before readiness: " +
                                   self.redact((log.stdout + log.stderr)[-1600:]))
            result = subprocess.run(["docker", "exec", self.pg_name, "pg_isready", "-h", "127.0.0.1",
                                     "-U", "install_admin", "-d", "postgres"], env=self.env,
                                    capture_output=True, timeout=6)
            if result.returncode == 0:
                break
            sleep(0.25)
        else:
            raise TimeoutError("Disposable PostgreSQL did not become ready")
        item = self.inspect(self.pg_name)
        assert set(item["NetworkSettings"]["Networks"]) == {self.net}
        self.net_pid = item["State"]["Pid"]
        for version in ("-4", "-6"):
            route = self.in_network("ip", version, "route", "show")
            assert "default" not in route, "Unexpected default route in the isolated lab"

    def make_role(self):
        self.sql(f"""
CREATE ROLE {ROLE} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '{self.db_password}';
CREATE DATABASE {DB} OWNER {ROLE};
REVOKE ALL ON DATABASE {DB} FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
""", db="postgres")
        self.pg_version = self.sql("SHOW server_version;")
        assert self.pg_version.startswith("18.7")
        role = self.sql(f"""
SELECT count(*) FROM pg_roles WHERE rolname='{ROLE}' AND rolcanlogin AND NOT rolsuper
AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls AND NOT rolinherit
AND has_schema_privilege(oid,'public','CREATE') AND NOT has_database_privilege(oid,'postgres','CONNECT')
AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=pg_roles.oid)
AND oid=(SELECT datdba FROM pg_database WHERE datname=current_database());
""")
        assert role == "1" and self.sql("SELECT count(*) FROM pg_tables WHERE schemaname='public';") == "0"
        auth = self.sql("SELECT DISTINCT auth_method FROM pg_hba_file_rules WHERE type='host';")
        assert auth == "scram-sha-256"
        rejected = subprocess.run(["docker", "exec", "-e", "PGPASSWORD=invalid-synthetic-password", self.pg_name,
                                   "psql", "-wXqAt", "-h", "127.0.0.1", "-U", ROLE, "-d", DB, "-c", "SELECT 1"],
                                  capture_output=True, text=True, env=self.env, timeout=10)
        assert rejected.returncode == 2 and "password authentication failed" in rejected.stderr
        print("PostgreSQL 18.7: private empty database, dedicated login role, SCRAM and no elevated role flags", flush=True)

    def app_options(self, name):
        settings = dict(
            DATABASE_TYPE="postgres", DATABASE_SCHEMA="public", DATABASE_HOST="127.0.0.1:5432",
            DATABASE_DATABASE=DB, DATABASE_USER=ROLE, DATABASE_PASSWORD_FILE="/secrets/db-password",
            SERVICE_SECRET_FILE="/secrets/service-secret", SERVICE_INTERFACE="127.0.0.1:13458",
            SERVICE_PUBLICURL=ORIGIN + "/", SERVICE_ENABLEREGISTRATION="false", SERVICE_TIMEZONE="Etc/UTC",
            FILES_BASEPATH="/data", WEB_ROOT="/runtime/site", MAILER_ENABLED="false", WEBHOOKS_ENABLED="false",
            JOBS_AUTOMATIONS="0", JOBS_REMINDERS="0", JOBS_MAIL="0", JOBS_NOTIFICATION_MAIL="0", JOBS_BARK="0",
        )
        mounts = [(self.runtime, "/runtime", ",readonly"), (self.files, "/data", ""),
                  (self.secrets, "/secrets", ",readonly")]
        return ["--pull=never", "--name", name, "--network", "container:" + self.pg_name,
                "--label", "astering.install-rehearsal=" + self.tag, "--user", f"{UID}:{UID}",
                "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
                "--memory", "768m", "--pids-limit", "170", "--workdir", "/runtime",
                "--tmpfs", "/tmp:uid=10001,gid=10001,mode=0700,size=32m",
                *[a for host, dst, suffix in mounts for a in ("--mount", f"type=bind,src={host},dst={dst}{suffix}")],
                *[a for key, value in settings.items() for a in ("-e", f"ASTERING_{key}={value}")]]

    @contextmanager
    def app(self, name, entrypoint, args):
        container = self.tag + "-" + name
        self.docker("create", *self.app_options(container), "--entrypoint", entrypoint, BASE_IMAGE, *args)
        try:
            self.docker("start", container)
            item = self.inspect(container)
            assert item["Config"]["User"] == f"{UID}:{UID}" and item["HostConfig"]["ReadonlyRootfs"]
            assert item["HostConfig"]["NetworkMode"].startswith("container:")
            yield container
        finally:
            self.docker("rm", "-f", container)

    def in_network(self, *args, data=None, env=None, timeout=15):
        result = subprocess.run(["nsenter", "--target", str(self.net_pid), "--net", "--", *args],
                                input=data, capture_output=True, text=True, cwd=ROOT, timeout=timeout,
                                env=env or dict(PATH=self.env["PATH"], LANG="C.UTF-8"))
        if result.returncode:
            raise RuntimeError(f"Isolated {args[0]} returned {result.returncode}: " + self.redact(result.stderr[-2000:]))
        return result.stdout

    def cli(self, container, log, *args, code=0, stage=None):
        out = self.docker("exec", container, "/runtime/astering", *args, code=code)
        label = " ".join(args)
        log[f"{stage}: {label}" if stage else label] = dict(exit=code, stdout=self.redact(out))
        return out

    def create_operator(self, container):
        args = ["docker", "exec", "-it", container, "/runtime/astering", "user", "create",
                "-u", OPERATOR, "-e", OPERATOR + "@example.test", "--language", "en"]
        pid, fd = pty.fork()
        if pid == 0:
            os.execvpe(args[0], args, self.env)
        prompts = [b"Enter password: ", b"Confirm password: "]
        log = bytearray()
        sent = 0
        observed_end = False
        try:
            until = monotonic() + 20
            while monotonic() < until:
                if not select.select([fd], [], [], 0.1)[0]:
                    continue
                try:
                    data = os.read(fd, 512)
                except OSError:
                    data = b""
                if not data:
                    observed_end = True
                    break
                log.extend(data)
                if sent < len(prompts) and log.endswith(prompts[sent]):
                    os.write(fd, self.operator_password.encode() + b"\n")
                    sent += 1
        finally:
            if not observed_end:
                os.kill(pid, signal.SIGKILL)
            os.close(fd)
            _, status = os.waitpid(pid, 0)
        assert sent == 2 and os.waitstatus_to_exitcode(status) == 0, "CLI interactive account creation failed"
        assert self.operator_password.encode() not in log, "The terminal echoed the password"

    def browser(self, lab, phase, operator_id, state=None):
        env = browser_env(lab, "chromium")
        payload = dict(base=ORIGIN, users=[dict(username=OPERATOR, password=self.operator_password, uid=operator_id)],
                       evidence=str(self.evidence), engine="chromium")
        env.update(INSTALL_PHASE=phase, INSTALL_PROJECT=PROJECT, INSTALL_TASK=TASK)
        if state:
            env.update(INSTALL_PROJECT_ID=str(state["project"]), INSTALL_TASK_ID=str(state["task"]))
        return self.in_network("node", str(ROOT / "web/tests/install-from-archive.mjs"),
                               data=json.dumps(payload), env=env, timeout=100)

    def web_ready(self, record):
        def asset(path):
            return self.in_network("curl", "--noproxy", "*", "-fsS", "--max-time", "5", ORIGIN + path)
        for _ in range(45):
            try:
                assert asset("/ready") == ""
                break
            except RuntimeError:
                sleep(0.20)
        else:
            raise RuntimeError("Archive application did not become ready")
        assert sha256(asset("/").encode()).hexdigest() == record["files"]["site/index.html"]["sha256"]
        version = asset("/web-version.json")
        assert sha256(version.encode()).hexdigest() == record["files"]["site/web-version.json"]["sha256"]
        assert json.loads(version) == {"version": record["version"]}

    def run(self, lab, record):
        with self.postgres():
            log = {}
            try:
                with self.app("provision", "/bin/sleep", ["infinity"]) as cli:
                    version = self.cli(cli, log, "version")
                    assert "Astering 3.0.0-dev" in version
                    assert self.cli(cli, log, "migrate", "status", stage="empty database") == "empty"
                    assert "healthy" in self.cli(cli, log, "healthcheck")
                    self.cli(cli, log, "doctor", code=1, stage="empty database")
                    assert self.sql("SELECT count(*) FROM pg_tables WHERE schemaname='public';") == "0"
                    before_files = set(self.files.iterdir())
                    self.cli(cli, log, "migrate", "init")
                    status = self.cli(cli, log, "migrate", "status", stage="migrated database")
                    revisions = re.search(r"base=\.81 revisions=(\d+)/(\d+) action=status", status)
                    assert revisions and revisions[1] == revisions[2]
                    assert "All checks passed" in self.cli(cli, log, "doctor", stage="migrated database")
                    assert set(self.files.iterdir()) == before_files
                    assert self.sql("SELECT count(*) FROM users;") == "0"
                    self.create_operator(cli)
                    operator = json.loads(self.docker("exec", cli, "/runtime/astering", "user", "list",
                                                      f"--email={OPERATOR}@example.test"))
                    operator_id = operator["id"]
                    assert type(operator_id) is int and operator_id > 0
                    assert self.sql(f"SELECT count(*) FROM users WHERE id={operator_id} AND status=0 AND NOT is_admin;") == "1"
                    assert self.sql("SELECT count(*) FROM tasks;") == "0"
                    log["interactive user create and list"] = dict(exit=0, user_id=operator_id, is_admin=False)
            finally:
                (self.evidence / "cli.json").write_text(json.dumps(log, indent=2) + "\n")
            print("Local archive: empty status, manual migrations, doctor, and masked terminal account creation passed", flush=True)
            with self.app("web", "/runtime/astering", ["web"]) as app:
                self.web_ready(record)
                print(self.browser(lab, "create", operator_id).strip(), flush=True)
                self.docker("stop", "-t", "18", app, timeout=25)
                assert self.inspect(app)["State"]["ExitCode"] == 0
            created = json.loads((self.evidence / "create.json").read_text())
            self.docker("stop", "-t", "18", self.pg_name, timeout=25)
            assert self.inspect(self.pg_name)["State"]["ExitCode"] == 0
            self.docker("start", self.pg_name)
            self.wait_postgres()
            with self.app("restart", "/runtime/astering", ["web"]) as app:
                self.web_ready(record)
                print(self.browser(lab, "read", operator_id, created).strip(), flush=True)
                self.docker("stop", "-t", "18", app, timeout=25)
                assert self.inspect(app)["State"]["ExitCode"] == 0
            assert self.sql("SELECT count(*) FROM tasks;") == "1"
            assert self.sql(f"SELECT title FROM tasks WHERE id={int(created['task'])};") == TASK
            result = dict(postgresql=self.pg_version, database_role=ROLE, database_superuser=False,
                          process_uid=UID, archive_sha256=DIGEST, version=record["version"], revision=COMMIT,
                          migrations_applied=int(revisions[1]), public_registration=False,
                          internal_network=True, published_ports=0, credentials_in_logs=False,
                          wrong_database_password_rejected=True, postgres_restarted=True,
                          graceful_app_stops=2, task_rows_after_restart=1)
            (self.evidence / "result.json").write_text(json.dumps(result, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name")
    args = parser.parse_args()
    assert re.fullmatch(r"install-first[0-9]+[a-z]", args.name) and os.geteuid() == 0
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    archive = (lab / "dist297a" / ARCHIVE).resolve(strict=True)
    assert archive.is_relative_to(lab / "dist297a")
    evidence = lab / args.name
    evidence.mkdir()
    status = 1
    try:
        with TemporaryDirectory(prefix="a3-install-") as temp:
            trial = Rehearsal(Path(temp), evidence)
            record = trial.extract(archive)
            trial.run(lab, record)
        status = 0
    finally:
        (evidence / "checks.exit").write_text(f"{status}\n")


if __name__ == "__main__":
    main()
