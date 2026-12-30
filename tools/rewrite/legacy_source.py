"""Read the pinned .81 revision for optional compatibility checks only."""
from contextlib import contextmanager
from functools import cache
from pathlib import Path
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
BASE = "e85623b711d479b37246e5506ee29a90e5fa9dee"
GO_SOURCES = ("go.mod", "go.sum", "magefile.go", "pkg", "frontend/embed.go")


@cache
def require_baseline():
    probe = subprocess.run(
        ["git", "cat-file", "-e", BASE + "^{commit}"], cwd=ROOT, stderr=subprocess.DEVNULL
    )
    if probe.returncode:
        raise RuntimeError(
            "Missing the 2.7.1-aster.81 comparison source. In a Git checkout run: "
            "git fetch origin refs/heads/legacy/v2.7.1-aster.81"
        )


def _git(*args):
    require_baseline()
    return subprocess.check_output(["git", *args], cwd=ROOT, encoding="utf-8")


def paths(prefix=""):
    listing = _git("ls-tree", "-rz", "--name-only", BASE, "--", *([prefix] if prefix else []))
    return listing.removesuffix("\0").split("\0") if listing else []


def read_text(name):
    return _git("show", f"{BASE}:{name}")


@contextmanager
def checkout():
    """Unpack only the legacy Go module. Never check out a branch in-place."""
    require_baseline()
    with tempfile.TemporaryDirectory(prefix="astering-v81-source-") as work:
        root = Path(work)
        archive = root / "source.tar"
        src = root / "src"
        src.mkdir()
        subprocess.run(
            ["git", "archive", "--format=tar", "-o", archive, BASE, "--", *GO_SOURCES],
            cwd=ROOT, check=True,
        )
        with tarfile.open(archive, "r:") as bundle:
            bundle.extractall(src, filter="data")
        archive.unlink()
        yield src
