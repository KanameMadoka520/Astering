"""Rebuild the Android baseline offline in a private scratch tree, inspect, and exercise it."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
import tempfile
import xml.etree.ElementTree as ET

from native.apk import inspect
from native.session import verify


ROOT = Path(__file__).resolve().parents[2]
NATIVE = ROOT / "tools/rewrite/native"
PACKAGE = "space.tcymc.astering"


def build(work, sdk, gradle, *, debug_authority=None, emulated_x86=False):
    source = ROOT / "android"
    local = work / "android"
    (local / "app").mkdir(parents=True)
    for name in ("build.gradle", "settings.gradle", "gradle.properties",
                 "app/build.gradle", "app/proguard-rules.pro"):
        shutil.copyfile(source / name, local / name)
    for name in ("app/src", ".offline/runtime-assets"):
        shutil.copytree(source / name, local / name)
    shutil.copyfile(source / ".offline/sherpa-onnx.aar", local / ".offline/sherpa-onnx.aar")
    if emulated_x86:
        # Automated Test Devices offer x86_64 only. Use the existing pinned
        # AAR's native variant in the disposable debug project, never a stub.
        if debug_authority is None:
            raise ValueError("An emulator build requires an isolated debug project")
        script = local / "app/build.gradle"
        declaration = "abiFilters 'arm64-v8a'"
        text = script.read_text()
        if text.count(declaration) != 1:
            raise ValueError("Unexpected client ABI filtering")
        script.write_text(text.replace(declaration, "abiFilters 'x86_64'"))
    if debug_authority is not None:
        # Never change the checked-out manifest, packaged resources, user
        # trust store or release build. Only this disposable debug variant
        # can present the isolated emulator's short-lived CA.
        debug = local / "app/src/debug"
        (debug / "res/raw").mkdir(parents=True)
        (debug / "res/xml").mkdir()
        (debug / "AndroidManifest.xml").write_text(
            '<manifest xmlns:android="http://schemas.android.com/apk/res/android">'
            '<application android:networkSecurityConfig="@xml/lab_network" /></manifest>'
        )
        (debug / "res/xml/lab_network.xml").write_text(
            '<network-security-config><debug-overrides><trust-anchors>'
            '<certificates src="@raw/lab_authority"/>'
            '</trust-anchors></debug-overrides></network-security-config>'
        )
        shutil.copyfile(debug_authority, debug / "res/raw/lab_authority.crt")
    # No user init scripts, local.properties, signing settings or existing key
    # stores. Gradle gets only its cached dependencies and generates a new,
    # disposable debug key inside this directory.
    original = Path(os.environ.get("GRADLE_USER_HOME", Path.home() / ".gradle"))
    cache = work / "gradle"
    shutil.copytree(original / "caches/modules-2", cache / "caches/modules-2",
                    ignore=shutil.ignore_patterns("*.lock", "gc.properties"))
    isolated_sdk = work / "sdk"
    for folder in ("build-tools", "platforms", "licenses"):
        shutil.copytree(sdk / folder, isolated_sdk / folder)
    home = work / "home"
    home.mkdir()
    (work / "tmp").mkdir()
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8",
           "TMPDIR": str(work / "tmp"), "ANDROID_HOME": str(isolated_sdk),
           "ANDROID_USER_HOME": str(home / ".android"), "GRADLE_USER_HOME": str(cache),
           "JAVA_TOOL_OPTIONS": f"-XX:ActiveProcessorCount=2 -Duser.home={home} -Djava.io.tmpdir={work / 'tmp'}",
           "NATIVE_TEST_CLASSPATH": str(work / "classpath")}
    sp.run([gradle, "--offline", "--max-workers=1", "--no-daemon", "--no-watch-fs",
            "-Pandroid.builder.sdkDownload=false", "-Dorg.gradle.java.installations.auto-download=false",
            "-I", NATIVE / "device.gradle", ":app:assembleDebug", ":app:testDebugUnitTest",
            "deviceTestClasspath"], cwd=local, env=env, check=True, timeout=600)
    results = [ET.parse(p).getroot() for p in (local / "app/build/test-results/testDebugUnitTest").glob("TEST-*.xml")]
    tests = sum(int(r.attrib["tests"]) for r in results)
    assert len(results) >= 12 and tests >= 78
    assert all(int(suite.attrib[key]) == 0 for key in ("errors", "failures", "skipped") for suite in results)
    print("PASS Android unit suites", len(results), "tests", tests)
    assert list(home.rglob("debug.keystore")), "no disposable debug keystore"
    return local / "app/build/outputs/apk/debug/app-debug.apk", env


def desktop(work, apk, env):
    classpath = (work / "classpath").read_text().strip()
    assert "bundleDebugClassesToRuntimeJar" in classpath
    classes = work / "desktop"
    classes.mkdir()
    for folder, entry in (("desktop", "StorageCheck"), ("tiny", "SwitchCheck")):
        sources = sorted((NATIVE / folder).rglob("*.java"))
        cp = str(classes) + os.pathsep + classpath
        sp.run(["javac", "-J-Xmx192m", "--release", "17", "-proc:none", "-cp", cp, "-d", classes, *sources],
               env=env, cwd=classes, check=True, timeout=60)
        sp.run(["java", "-ea", "-Xmx192m", "-cp", cp, PACKAGE + "." + entry, apk],
               env=env, cwd=classes, check=True, timeout=45)
        if folder == "desktop":
            verify(work, env, cp)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence-name", help="keep this run under a separate evidence directory")
    args = parser.parse_args()
    assert __debug__ and not os.getenv("PYTHONOPTIMIZE")
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    sdk = Path(os.environ["ANDROID_HOME"]).resolve(strict=True)
    gradle = Path(shutil.which("gradle")).resolve(strict=True)
    assert gradle.parent.parent.name == "gradle-9.4.1"
    profile = os.environ["ASTERING_TEST_PROFILE"]
    assert re.fullmatch("gate[0-9]+", profile)
    assert (lab / (profile + "-build.exit")).read_text().strip() == "0"
    assert os.access(ROOT / "server/target" / profile / "astering", os.X_OK)
    assert int(re.search(r"^MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text(), re.M)[1]) >= 3 * 1024**2
    evidence = lab / "board/android-acceptance"
    evidence.mkdir(parents=True, exist_ok=True)
    if args.evidence_name:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", args.evidence_name):
            parser.error("--evidence-name must be a short lowercase run identifier")
        evidence /= args.evidence_name
        evidence.mkdir()
    with tempfile.TemporaryDirectory(dir=evidence, prefix="scratch-") as directory:
        work = Path(directory)
        apk, env = build(work, sdk, gradle)
        inspect(apk, env, work, work / "android")
        desktop(work, apk, env)
        # Reuse the unmodified JVM client and HTTPS lab with this exact debug
        # build's classpath. Neither desktop fixtures nor Android keys enter it.
        print("Checking original Android classes against", profile)
        sp.run([sys.executable, "-Bu", NATIVE / "device.py", "--java"], cwd=ROOT, timeout=190,
               env={**os.environ, "NATIVE_TEST_CLASSPATH": env["NATIVE_TEST_CLASSPATH"]}, check=True)
        target = evidence / "app-debug.apk"
        apk.replace(target)
        target.chmod(0o600)
        print("APK", target.stat().st_size, hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
