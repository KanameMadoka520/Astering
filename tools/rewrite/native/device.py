"""Original Android JVM classes and Svelte bridge over synthetic loopback HTTPS."""
import argparse
import os
from pathlib import Path
import socket
import subprocess as sp
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from browser_accounts import proxy
from restore import ROOT, database, dump, restore, verify_lab
from traffic_http import candidate


def java(work, home, folder):
    cp = Path(os.environ["NATIVE_TEST_CLASSPATH"]).resolve(strict=True)
    assert cp.is_relative_to(folder)
    classpath = cp.read_text().strip()
    assert classpath and "bundleDebugClassesToRuntimeJar" in classpath
    env = {"PATH": os.environ["PATH"], "HOME": str(work), "LANG": "C.UTF-8"}
    sp.run(["javac", "-J-XX:ActiveProcessorCount=1", "--release", "17", "-proc:none",
            "-cp", classpath, "-d", str(work), str(HERE / "DeviceClient.java"),
            str(HERE / "desktop/android/content/Intent.java")],
           cwd=work, env=env, check=True, timeout=60)
    sp.run(["java", "-ea", "-XX:ActiveProcessorCount=2", "-Xmx192m",
            "-cp", str(work) + os.pathsep + classpath, "space.tcymc.astering.DeviceClient",
            home, str(work / "test.pem")], cwd=work, env=env, check=True, timeout=90)


def browser(work, home):
    env = {key: os.environ[key] for key in ["PATH", "HOME", "PLAYWRIGHT_BROWSERS_PATH"]
           if key in os.environ}
    env.update(LAB_ORIGIN=home, NODE_EXTRA_CA_CERTS=str(work / "test.pem"))
    with (HERE / "lifecycle.mjs").open() as source:
        sp.run(["node", "--input-type=module"], stdin=source, cwd=ROOT / "web",
               env=env, check=True, timeout=140)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    choose = parser.add_mutually_exclusive_group()
    choose.add_argument("--java", action="store_true", help="only run Android JVM class checks")
    choose.add_argument("--browser", action="store_true", help="only run Svelte + bridge simulation")
    args = parser.parse_args()
    os.umask(0o077)
    verify_lab()
    folder = Path(os.environ["ASTERING_LAB_DIR"]).resolve()
    settings = {}
    if not args.java:
        web = Path(os.environ["A3_WEB"]).resolve(strict=True)
        assert web.is_relative_to(folder) and (web / ".vite/manifest.json").is_file()
        settings["WEB_ROOT"] = str(web)
    with TemporaryDirectory(dir=folder) as temp, database("b") as db:
        work = Path(temp)
        store = work / "files"
        store.mkdir()
        archive = work / "base"
        restore(db, archive, dump("reference", archive))
        archive.unlink()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        home = "https://127.0.0.1:" + str(port)
        with candidate(db, store, SERVICE_PUBLICURL=home + "/", SERVICE_ENABLEREGISTRATION="true",
                       SERVICE_IPEXTRACTIONMETHOD="xff", SERVICE_TRUSTEDPROXIES="127.0.0.1/32",
                       **settings) as base, proxy(work, port, base):
            if not args.browser:
                java(work, home, folder)
            if not args.java:
                browser(work, home)


if __name__ == "__main__":
    main()
