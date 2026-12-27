"""Run a non-deployed .81 executor against the checked-in action matrix.

No Go files in the original worktree are changed. Only tag-tracked source from
the known baseline is extracted, without deployment settings, a remote, any
browser directory, or environment credentials. The legacy fixture runs against
its default in-memory SQLite. The --pg-lock option instead runs a dedicated
row-lock check on an empty, disposable PostgreSQL instance. Dependencies
must already be cached. --agent selects only the step-level agent witness.
"""
from pathlib import Path
import argparse
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile

REV = "e85623b711d479b37246e5506ee29a90e5fa9dee"
HERE = Path(__file__).resolve().parent
SERVER = HERE.parents[3]
ROOT = SERVER.parent
assert (SERVER / "Cargo.toml").is_file() and (ROOT / "magefile.go").is_file()


# Keep this exact list narrow. Only local fixtures and embedded httptest
# peers are eligible. No broad wildcard selects unrelated network tests.
SYNTHETIC = (
    "TestTCYAIChatImageAttachmentDiscoveryRuntime",
    "TestTCYAIChatImagePlacementAndRetention",
    "TestTCYAIChatImageSurvivesConversationDeletionAndDriveTrash",
    "TestTCYAIChatImageGuards",
    "TestTCYAIChatImageReviewAndIdentity",
    "TestTCYAIChatImageReplacementAndContextIsolation",
    "TestTCYAIChatImageLockRejectsMovedTask",
    # ProjectViewLockPrecedesTaskLock requires PostgreSQL, outside this SQLite suite.
    "TestTCYAIChatImagePrepareRejectsInvalidProposals",
    "TestAIProjectImagesAttachmentAndClear",
    "TestAIProjectImagesGuards",
    "TestAIProjectImagesSavingToDriveDoesNotSetBackground",
    "TestTCYAIAgentValidation",
    "TestTCYAIStableDiscoveryReturnsCurrentAuthorizedContracts",
    "TestTCYAIInvocationValidationAndReview",
    "TestTCYAICompactToolResults",
    "TestTCYAIListChatAttachmentsScopeAndPages",
    "TestTCYAIHistoricalImageReferencesRemainReadable",
    "TestTCYAIAttachmentEvidenceDeliveredAfterAutoCompact",
    "TestTCYAISubagentsJoinAndReadonly",
    "TestTCYAISubagentsStopWithParent",
    "TestTCYAISubagentResultsRemainReadable",
    "TestTCYAIToolModulesSubagentsInheritReadScope",
    "TestTCYAIMCPHarnessRealWriteWaitsForExactReview",
    "TestTCYAIMCPHarnessApprovedWriteCannotBypassDisable",
    "TestTCYWebSearchAdapters",
    "TestTCYWebSearchStreamingCitations",
    "TestTCYAISteeringIntentAndPauseRace",
)


PG_LOCK = "TestTCYAIChatImageProjectViewLockPrecedesTaskLock"


def pg_lock():
    # Use the same fenced tmpfs/network as the migration rehearsals without
    # sharing a database, credentials, or any of the candidate's file tree.
    sys.path.insert(0, str(ROOT / "tools/rewrite"))
    from postgres_versions import database, lab, out

    if not __debug__ or lab["NETWORK"] != "astering3-lab_default":
        raise SystemExit("Require the isolated migration network.")
    if out("docker", "network", "inspect", "-f", "{{.Internal}}", lab["NETWORK"]) != "true":
        raise SystemExit("Require the internal migration network.")
    os.environ["LAB_PASSWORD"] = secrets.token_hex(24)
    with database("18") as (ip, sql):
        if sql("SELECT current_database(),count(*) FROM pg_tables WHERE schemaname='public'") != "synthetic|0":
            raise SystemExit("Expected an empty, temporary database.")
        archive(pg=ip)


def check_bindings(path):
    # Both interpreters resolve symbols from their own generated identifiers.
    # Catch shadowing and forward references before either DB test starts.
    available = {"$project", "$first", "$done", "$view", "$image", "$this_year",
                 "$other", "$other_name", "$invite"}

    def validate(value, index):
        if isinstance(value, dict):
            for item in value.values():
                validate(item, index)
        elif isinstance(value, list):
            for item in value:
                validate(item, index)
        elif isinstance(value, str) and value.startswith("$") and value not in available:
            raise ValueError(f"Unknown binding {value} at step {index}")

    for i, row in enumerate(json.loads(path.read_text())):
        validate(row["args"], i)
        for key in row.get("bind", {}):
            if key in available or not key.startswith("$"):
                raise ValueError(f"Invalid or duplicate binding {key} at step {i}")
            available.add(key)
            if key == "$date":
                available.update({"$year", "$month"})
        validate(row.get("check", {}), i)


def archive(runtime=False, pg=None, agent=False):
    if not pg and not agent:
        check_bindings(HERE / "tool-cases.json")
    cache = SERVER / "target"
    cache.mkdir(exist_ok=True)
    env = {"PATH": os.environ["PATH"], "LC_ALL": "C"}
    output = subprocess.check_output(
        ["go", "env", "GOPATH", "GOMODCACHE", "GOCACHE", "GOROOT"],
        cwd=ROOT, text=True
    ).splitlines()
    env.update(dict(zip(["GOPATH", "GOMODCACHE", "GOCACHE", "GOROOT"], output, strict=True)))
    assert shutil.which("mage", path=env["PATH"])
    with tempfile.TemporaryDirectory(prefix="v81-actions-", dir=cache) as td:
        temp = Path(td)
        src = temp / "source"
        src.mkdir()
        bundle = temp / "src.tar"
        subprocess.run(["git", "archive", "-o", bundle, REV, "go.mod", "go.sum", "magefile.go",
                        "pkg", "frontend/embed.go"], cwd=ROOT, env=env, check=True)
        subprocess.run(["tar", "-xf", bundle], cwd=src, env=env, check=True)
        dst = src / "pkg" / "routes" / "api" / "v2"
        # Install test-only additions in the private extraction. A per-run
        # -overlay path enters Go's trimpath flags even for dependencies,
        # causing redundant compilation and large temporary caches.
        if agent:
            dst = src / "pkg" / "modules" / "tcyai"
            fixture = dst / "a3_agent_test.go"
            assert not fixture.exists()
            shutil.copyfile(HERE / "agent.go.in", fixture)
        elif not pg:
            shutil.copyfile(HERE / "tool-cases.json", dst / "a3-cases.json")
            fixture = dst / "a3_archived_actions_test.go"
            assert not fixture.exists()
            shutil.copyfile(HERE / "actions.go.in", fixture)
            # routes imports apiv2; the internal fixture cannot import it back.
            original = (src / "pkg" / "routes" / "validation.go").read_text()
            assert original.count("package routes") == 1
            with (dst / "a3_validators_test.go").open("x") as validators:
                validators.write(original.replace("package routes", "package apiv2", 1))
        if pg:
            local_config = temp / "a3-locked.yaml"
            local_config.write_text(json.dumps({
                "service": {"publicurl": "http://127.0.0.1:13456/", "secret": secrets.token_hex(32)},
                "database": {
                    "type": "postgres", "host": pg, "database": "synthetic", "user": "lab",
                    "password": os.environ["LAB_PASSWORD"], "sslmode": "disable",
                },
            }))
            env["A3_ISOLATED_DB_CONFIG"] = str(local_config)
            fixture = dst / "a3_pg_lock_test.go"
            assert not fixture.exists()
            shutil.copyfile(HERE / "pg_lock.go.in", fixture)
        env.update(HOME=str(temp), TMPDIR=str(temp), RELEASE_VERSION="v2.7.1-aster.81",
                   GOTELEMETRY="off", GOPROXY="off", GOWORK="off", GOTOOLCHAIN="local",
                   GOMAXPROCS="1", GOFLAGS="-mod=readonly -p=1 -buildvcs=false",
                   A3_ISOLATED_TOOL_CASES="run")
        tests = [PG_LOCK] if pg else ["TestA3ArchivedToolActions"]
        if agent:
            tests = ["TestA3AgentProtocol"]
        if runtime:
            tests.extend(SYNTHETIC)
        pattern = "^(" + "|".join(tests) + ")$"
        with subprocess.Popen(["mage", "-v", "test:filter", pattern],
                              env=env, cwd=src, text=True, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT) as child:
            observed = 0
            passed = set()
            for line in child.stdout:
                if pg:
                    line = line.replace(os.environ["LAB_PASSWORD"], "[test-only]")
                print(line, end="")
                if line.startswith("    --- PASS: TestA3ArchivedToolActions/"):
                    observed += 1
                if line.startswith("--- PASS: "):
                    passed.add(line.split()[2])
            if child.wait():
                raise SystemExit(child.returncode)
        if agent:
            if passed != set(tests):
                raise SystemExit("The archived agent witness was not run.")
            print("v81 agent protocol executed; compare_agent.py must verify the individual steps.")
            return
        cases = [] if pg else json.loads((dst / "a3-cases.json").read_text())
        if passed != set(tests) or observed != len(cases):
            missing = sorted(set(tests) - passed)
            extra = sorted(passed - set(tests))
            raise SystemExit(f"The archived execution did not cover all scenarios. "
                             f"Missing {missing}, unexpected {extra}, steps {observed}/{len(cases)}.")
        if pg:
            print("v81 task image row-lock ordering verified")
            return
        print(f"v81 actions {observed}, tools {len({s['tool'] for s in cases})}, "
              f"archived runtime tests {len(passed)-1}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--pg-lock", action="store_true", help="Run .81 row-lock ordering on temporary PostgreSQL 18")
    modes.add_argument("--runtime", action="store_true", help="Also run the isolated .81 test allowlist")
    modes.add_argument("--agent", action="store_true", help="Run .81 runtime-only tool witness")
    args = parser.parse_args()
    if args.pg_lock:
        pg_lock()
    else:
        archive(args.runtime, agent=args.agent)
