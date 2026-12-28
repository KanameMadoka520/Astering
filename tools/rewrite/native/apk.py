"""Verify the assembled Debug APK with the installed Android 36 build tools."""
import hashlib
from pathlib import Path
import re
import struct
import subprocess as sp
import zipfile


PACKAGE = "space.tcymc.astering"


def manifest(command):
    badging = command("aapt", "dump", "badging")
    assert f"package: name='{PACKAGE}' versionCode='78' versionName='2.7.1-aster.78'" in badging
    for label in ("application-debuggable", "sdkVersion:'26'", "targetSdkVersion:'36'",
                  f"launchable-activity: name='{PACKAGE}.MainActivity'", "native-code: 'arm64-v8a'"):
        assert label in badging
    explicit = set(re.findall(r"^uses-permission: name='([^']+)'", command("aapt", "dump", "permissions"), re.M))
    expected = {"INTERNET", "ACCESS_NETWORK_STATE", "RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "FOREGROUND_SERVICE",
                "FOREGROUND_SERVICE_MICROPHONE", "POST_NOTIFICATIONS", "WAKE_LOCK", "REQUEST_INSTALL_PACKAGES",
                "RECEIVE_BOOT_COMPLETED", "SCHEDULE_EXACT_ALARM"}
    assert explicit == {"android.permission." + p for p in expected} | {PACKAGE + ".DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"}
    xml = command("aapt", "dump", "xmltree", suffix="AndroidManifest.xml")
    for flag in ("allowBackup", "usesCleartextTraffic"):
        assert re.search(fr"android:{flag}\(0x\w+\)=\(type 0x12\)0x0\b", xml)
    parts = re.split(r"^      E: ", xml, flags=re.M)

    def component(kind, name, exported=False):
        hits = [part for part in parts if part.startswith(kind + " ") and f'="{name}"' in part]
        assert len(hits) == 1
        flag = "0xffffffff" if exported else "0x0"
        assert re.search(fr"android:exported\(0x\w+\)=\(type 0x12\){flag}\b", hits[0])
        return hits[0]

    activity = component("activity", PACKAGE + ".MainActivity", True)
    assert "android.intent.category.LAUNCHER" in activity and "android:configChanges" in activity
    component("activity", PACKAGE + ".ClientSettingsShortcutActivity", True)
    service = component("service", PACKAGE + ".RecordingService")
    assert re.search(r"android:foregroundServiceType\(0x\w+\)=\(type 0x11\)0x80\b", service)
    assert re.search(r"android:stopWithTask\(0x\w+\)=\(type 0x12\)0xffffffff", service)
    reminder = component("receiver", PACKAGE + ".TaskReminderReceiver")
    assert "BOOT_COMPLETED" in reminder and "MY_PACKAGE_REPLACED" in reminder
    provider = component("provider", "androidx.core.content.FileProvider")
    assert PACKAGE + ".updates" in provider
    paths = command("aapt", "dump", "xmltree", suffix="res/xml/update_paths.xml")
    assert re.findall(r"E: ([\w-]+)", paths) == ["paths", "cache-path"] and 'path="updates/"' in paths
    rules = command("aapt", "dump", "xmltree", suffix="res/xml/data_extraction_rules.xml")
    assert rules.count('domain="sharedpref"') == 2 and rules.count('domain="file"') == 2
    print("PASS Debug", PACKAGE, "2.7.1-aster.78 code 78 SDK 26-36, 11 system permissions and one app permission")
    print("PASS cleartext and backup disabled, private microphone service, reminder receiver and update provider")


def assets(archive, source):
    names = archive.namelist()
    assert len(names) == len(set(names)) and not archive.testzip()
    root = source / ".offline/runtime-assets"
    local = {"assets/" + p.relative_to(root).as_posix(): p for p in root.rglob("*") if p.is_file()}
    assert {n for n in names if n.startswith("assets/offline-asr/")} == set(local)
    for name, file in local.items():
        assert archive.read(name) == file.read_bytes()
    vad = "assets/offline-asr/silero_vad.onnx"
    weights = {n for n in names if n.lower().endswith((".onnx", ".tflite", ".pt", ".bin"))}
    if "DebugProbesKt.bin" in weights:
        # Kotlin coroutine instrumentation is a Java class, not model data.
        assert archive.read("DebugProbesKt.bin").startswith(bytes.fromhex("cafebabe"))
        weights.remove("DebugProbesKt.bin")
    assert weights == {vad}
    assert archive.getinfo(vad).compress_type == zipfile.ZIP_STORED
    assert hashlib.sha256(archive.read(vad)).hexdigest() == "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6"
    assert not any(n.lower().endswith((".keystore", ".p12", ".jks", ".pem", ".key", ".env")) for n in names)
    library = "lib/arm64-v8a/libsherpa-onnx-jni.so"
    assert [n for n in names if n.startswith("lib/")] == [library]
    data = archive.read(library)
    assert data.startswith(b"\x7fELF\x02\x01") and struct.unpack_from("<H", data, 18)[0] == 183
    offset = struct.unpack_from("<Q", data, 32)[0]
    step, count = struct.unpack_from("<HH", data, 54)
    segments = [struct.unpack_from("<IIQQQQQQ", data, offset + i * step) for i in range(count)]
    alignments = [row[-1] for row in segments if row[0] == 1]
    assert alignments and min(alignments) >= 16384
    print("PASS arm64 JNI, ELF segments and APK 16 KiB aligned, VAD and notices match, no full speech weights")


def dex(archive, tools, work, source, env):
    # Inspect the actual packaged bytecode. These checks complement the JVM
    # exercises. They do not execute Activity, microphone or PackageManager.
    java = source / "app/src/main/java/space/tcymc/astering"
    old = re.search(r'LEGACY_OUTBOX_ORIGIN = "([^"]+)"', (java / "SitePolicy.java").read_text())[1]
    methods = {}
    for name in archive.namelist():
        if not re.fullmatch(r"classes[0-9]*\.dex", name):
            continue
        data = archive.read(name)
        if b"Lspace/tcymc/astering/" not in data:
            assert old.encode() not in data
            continue
        path = work / name
        path.write_bytes(data)
        dump = sp.check_output([tools / "dexdump", "-d", path], env=env, timeout=40).decode(errors="replace")
        current = None
        for line in dump.splitlines():
            if line.startswith("Class #"):
                current = None
            match = re.search(r"\|\[[0-9a-f]+\] space\.tcymc\.astering\.([^:]+):\(", line)
            if match:
                current = match[1]
                methods.setdefault(current, [])
            elif "|" in line and current:
                methods[current].append(line.split("|", 1)[1])
        path.unlink()
    bodies = {key: "\n".join(rows) for key, rows in methods.items()}
    uses = {name for name, code in bodies.items() if old in code}
    assert uses == {"MainActivity.checkLegacy", "OfflineTranscripts.migrateLegacy",
                    "TranscriptOutbox.legacyStatus", "TranscriptOutbox.migrateLegacy"}, uses
    for key in uses:
        assert "String;.equals:" in bodies[key] and ".loadUrl:" not in bodies[key]
    form = bodies["MainActivity.showServerForm"]
    assert re.search(r'const-string (v\d+), ""[^\n]*\n[^\n]*\{v\d+, \1\}, L[^;]+;\.serverInput:', form)
    assert ".loadUrl:" not in form and ".setOnClickListener:" in form
    assert ".showServerForm:" in bodies["MainActivity.onCreate"]
    settings = bodies["ServerSettings.selected"]
    assert settings.index('"explicit_choice"') < settings.index("return-object") < settings.index('"origin"')
    assert ".selected:" in bodies["AsteringApplication.onCreate"]
    assert ".parseServer:" in bodies["MainActivity.confirmServer"]
    assert ".setPositiveButton:" in bodies["MainActivity.confirmServer"]
    print("PASS DEX blank first input and explicit selection, legacy origin used only in four recovery checks")
    start = bodies["MainActivity.continueStart"]
    assert start.index("RECORD_AUDIO") < start.index("POST_NOTIFICATIONS") < start.index(".startForegroundService:")
    assert "RECORD_AUDIO" in bodies["RecordingService.onStartCommand"]
    web = bodies["MainActivity.grantBrowserAudio"]
    assert "RECORD_AUDIO" in web and ".grant:" in web and ".deny:" in web
    verify = bodies["AndroidUpdater.verifyPackage"]
    for token in ("getPackageArchiveInfo:", "getPackageInfo:", "getLongVersionCode:", "getApkContentsSigners:",
                  "MessageDigest;.isEqual:", '"signature"', '"version"', '"package"'):
        assert token in verify
    assert ".canRequestPackageInstalls:" in bodies["AndroidUpdater.install"]
    print("PASS DEX microphone, notification and update checks including package, version and signer comparison")


def inspect(apk, env, work, source):
    tools = Path(env["ANDROID_HOME"]) / "build-tools/36.0.0"

    def command(tool, *args, suffix=None):
        values = [tools / tool, *args, apk] + ([suffix] if suffix else [])
        return sp.check_output(values, cwd=work, env=env, text=True, timeout=40)

    signatures = command("apksigner", "verify", "--verbose", "--print-certs")
    assert "Number of signers: 1" in signatures and "CN=Android Debug" in signatures
    assert "Verified using v2 scheme (APK Signature Scheme v2): true" in signatures
    command("zipalign", "-c", "-P", "16", "4")
    print("PASS one ephemeral Android Debug signer, offline APK verification")
    manifest(command)
    with zipfile.ZipFile(apk) as archive:
        assets(archive, source)
        dex(archive, tools, work, source, env)
