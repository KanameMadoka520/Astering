"""Build a disposable .78 WebView client with an isolated, debug-only test root."""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import zipfile

from android_acceptance import build


def generate(folder: Path, work: Path) -> Path:
    def openssl(*cmd):
        sp.run(["openssl", *cmd], cwd=work, stdout=sp.DEVNULL, stderr=sp.DEVNULL, check=True)

    authority = work / "trust.crt"
    openssl(
        "req",
        "-new",
        "-x509",
        "-nodes",
        "-newkey",
        "rsa:2048",
        "-days",
        "3",
        "-subj",
        "/CN=Astering isolated device lab",
        "-addext",
        "basicConstraints=critical,CA:TRUE,pathlen:0",
        "-addext",
        "keyUsage=critical,keyCertSign,cRLSign",
        "-keyout",
        "issuer.key",
        "-out",
        authority,
    )
    (work / "server.ext").write_text(
        "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n"
        "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:10.0.2.2\nextendedKeyUsage=serverAuth\n"
    )
    openssl(
        "req",
        "-new",
        "-nodes",
        "-newkey",
        "rsa:2048",
        "-subj",
        "/CN=localhost",
        "-keyout",
        folder / "test.key",
        "-out",
        "test.csr",
    )
    openssl(
        "x509",
        "-req",
        "-days",
        "2",
        "-extfile",
        "server.ext",
        "-in",
        "test.csr",
        "-CA",
        authority,
        "-CAkey",
        "issuer.key",
        "-CAcreateserial",
        "-out",
        folder / "test.crt",
    )
    (work / "issuer.key").unlink()
    openssl("verify", "-CAfile", authority, "-verify_hostname", "localhost", folder / "test.crt")
    return authority


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--atd", action="store_true", help="Build a second, x86_64-only APK using the same lab CA"
    )
    atd = parser.parse_args().atd
    if not __debug__:
        raise RuntimeError("Assertions required")
    os.umask(0o077)
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    target = lab / "device-lab" / "webview"
    if target.parent.resolve(strict=True).parent != lab:
        raise ValueError("Unexpected device lab")
    if atd:
        if target.is_symlink() or not (target / "test-ca.crt").is_file():
            raise ValueError("Build the isolated ARM variant first")
    else:
        target.mkdir(mode=0o700)
    final = target / ("ephemeral-x86_64-debug.apk" if atd else "ephemeral-debug.apk")
    if final.exists() or final.is_symlink():
        raise FileExistsError(final)
    sdk = Path(os.environ["ANDROID_HOME"]).resolve(strict=True)
    gradle = Path(shutil.which("gradle")).resolve(strict=True)
    assert gradle.parent.parent.name == "gradle-9.4.1"
    with tempfile.TemporaryDirectory(dir=target, prefix="scratch-") as directory:
        work = Path(directory)
        cert = target / "test-ca.crt" if atd else generate(target, work)
        assert not cert.is_symlink()
        apk, env = build(work, sdk, gradle, debug_authority=cert, emulated_x86=atd)
        (apksigner,) = (work / "sdk/build-tools").glob("36.0.*/apksigner")
        sp.run([apksigner, "verify", "--verbose", apk], env=env, check=True)
        with zipfile.ZipFile(apk) as archive:
            assert archive.read("res/raw/lab_authority.crt") == cert.read_bytes()
            abi = "x86_64" if atd else "arm64-v8a"
            libraries = [
                item
                for item in archive.namelist()
                if item.startswith("lib/") and item.endswith(".so")
            ]
            assert f"lib/{abi}/libsherpa-onnx-jni.so" in libraries
            assert all(item.startswith(f"lib/{abi}/") for item in libraries)
            assert not any(
                name.endswith((".key", ".p12", ".keystore")) for name in archive.namelist()
            )
        if not atd:
            cert.replace(target / "test-ca.crt")
        apk.replace(final)
        final.chmod(0o600)
        print(
            "Isolated WebView debug client",
            final.stat().st_size,
            hashlib.sha256(final.read_bytes()).hexdigest(),
        )


if __name__ == "__main__":
    main()
