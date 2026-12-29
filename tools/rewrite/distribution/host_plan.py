"""Compare the two resolved Linux Compose plans without starting a service.

No config, mounts, variable values or resolved credentials are printed. Only
use trusted Compose inputs. No activation or Docker daemon call is required.
"""

from pathlib import Path
import argparse
import json
import os
import re
import stat
import subprocess
import tempfile

from package import check

RECIPE = Path(__file__).resolve().parents[3] / "deploy/compose.astering3.yml"
# Intentionally not usable as an activation image.
PLACEHOLDER = "sha256:" + "0" * 64
FILES = "/app/astering/files"
SOCKET = "/run/astering-navigation"
KNOWN = {
    "image",
    "pull_policy",
    "user",
    "cap_drop",
    "security_opt",
    "read_only",
    "tmpfs",
    "environment",
    "healthcheck",
    "stop_grace_period",
}


def validate(original, updated, image, *, inspect_paths=True):
    check(re.fullmatch("sha256:[0-9a-f]{64}", image), "Local image ID required")
    before, after = (plan["services"]["astering"] for plan in (original, updated))
    expected = dict(original, services=dict(original["services"], astering=after))
    check(updated == expected, "Other service, network or storage changed")
    changed = {key for key in before.keys() | after.keys() if before.get(key) != after.get(key)}
    check(changed <= KNOWN, "Unexpected application changes")
    check(after.get("image") == image and after["pull_policy"] == "never", "Wrong image policy")
    check(
        not after.get("entrypoint") and not after.get("command") and not after.get("build"),
        "Unexpected runtime or build override",
    )
    check(
        after.get("user") == "1000:1000" and after.get("read_only") and not after.get("privileged"),
        "Expected unprivileged application identity and read-only image",
    )
    check(
        after.get("cap_drop") == ["ALL"]
        and not after.get("cap_add")
        and after.get("security_opt") == ["no-new-privileges:true"],
        "Check capabilities",
    )
    check(after.get("stop_grace_period") in ("30m0s", "30m", "1800s"), "Check stop timeout")
    check(
        after.get("tmpfs") == ["/tmp:uid=1000,gid=1000,mode=0700,size=256m"], "Check temp storage"
    )
    health = after.get("healthcheck", {}).get("test", [])
    check(
        health[:3] == ["CMD", "bash", "-euc"]
        and "GET /ready " in health[-1]
        and "200" in health[-1]
        and not after["healthcheck"].get("disable"),
        "Check readiness probe",
    )
    env = after["environment"]
    check(
        env == {**before["environment"], "ASTERING_FILES_BASEPATH": FILES},
        "Other settings or secrets changed",
    )
    check(env.get("ASTERING_SERVICE_ENABLEREGISTRATION") == "false", "Check closed registration")
    check(
        env.get("ASTERING_DATABASE_TYPE") == "postgres"
        and env.get("ASTERING_DATABASE_HOST") == "postgres",
        "Expected site-local PostgreSQL",
    )
    check(
        all(
            env.get("ASTERING_" + k)
            for k in (
                "SERVICE_SECRET",
                "SERVICE_PUBLICURL",
                "DATABASE_USER",
                "DATABASE_PASSWORD",
                "DATABASE_DATABASE",
            )
        ),
        "Missing required deployment settings",
    )
    check(
        env.get("ASTERING_NAVIGATION_SOCKET") == SOCKET + "/recognize.sock",
        "Check local speech path",
    )
    check(
        all(
            p.get("host_ip") in ("127.0.0.1", "::1") and p["target"] == 3456
            for p in after.get("ports", [])
        ),
        "Unexpected public port",
    )
    volumes = {v["target"]: v for v in after.get("volumes", [])}
    check(
        len(volumes) == len(after.get("volumes", [])) and {FILES, SOCKET} <= volumes.keys(),
        "Missing bind or duplicate destination",
    )
    for path, mount in volumes.items():
        check(
            mount["type"] == "bind" and mount.get("read_only", False) == (path != FILES),
            "Invalid bind mount mode",
        )
        if path not in (FILES, SOCKET):
            check(
                path
                in {
                    "/run/aster-host-proc/" + name
                    for name in ("uptime", "meminfo", "stat", "loadavg")
                }
                and mount["source"] == "/proc/" + Path(path).name,
                "Unknown host mount",
            )
            continue
        if inspect_paths:
            source = Path(mount["source"])
            info = source.lstat()
            check(
                source.resolve(strict=True) == source
                and stat.S_ISDIR(info.st_mode)
                and info.st_uid == info.st_gid == 1000
                and info.st_mode & 0o700 == 0o700,
                "Verify files and socket directory ownership",
            )
            if path == SOCKET:
                sock = (source / "recognize.sock").lstat()
                check(
                    stat.S_ISSOCK(sock.st_mode) and sock.st_uid == 1000 and sock.st_mode & 0o200,
                    "Check local speech service ownership",
                )


def inspect(base):
    base = base.resolve(strict=True)
    with tempfile.TemporaryDirectory() as work:

        def resolve(*extra):
            # Limit interpolation to the base project's own .env. Ignore ambient
            # Compose overrides and never route config errors (which may quote
            # environment values) into logs.
            run = subprocess.run(
                [
                    "docker",
                    "compose",
                    "--project-directory",
                    str(base.parent),
                    "-f",
                    str(base),
                    *extra,
                    "config",
                    "--format",
                    "json",
                ],
                cwd=base.parent,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=30,
                env={"PATH": os.environ["PATH"], "HOME": work, "ASTERING3_IMAGE": PLACEHOLDER},
            )
            check(run.returncode == 0, "Compose cannot resolve site settings")
            return json.loads(run.stdout)

        validate(resolve(), resolve("-f", str(RECIPE)), PLACEHOLDER)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    try:
        inspect(parser.parse_args().base)
    except (OSError, KeyError, TypeError, subprocess.SubprocessError, json.JSONDecodeError):
        raise SystemExit("Unable to validate the private Compose plan") from None
    except ValueError as error:
        raise SystemExit(str(error)) from None
    print("PASS static plan with placeholder image, same storage, database and private settings")
    print("Not applied. Runtime, backup, rollback and health checks still required.")
