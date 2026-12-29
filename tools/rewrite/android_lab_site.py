"""One private HTTPS test site for a disposable Android emulator, empty DB only.

The only listening socket on the Android side belongs to the emulator's isolated
loopback namespace. The candidate runs with a temporary file store on a random
host-loopback port. No caller-supplied upstream and no external transmission.
"""

import asyncio
from contextlib import suppress
from functools import partial
import os
from pathlib import Path
import secrets
import signal
import socket
import ssl
import subprocess as sp
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from restore import database, verify_lab
from traffic_http import BIN, candidate, config, sql

# Use adb reverse inside the loopback-only emulator namespace. A guest
# without a default Internet route may not connect to the 10.0.2.2 alias.
ORIGIN = "https://127.0.0.1:8443"


def listener(device):
    identity = (device / "space.id").read_text().strip()
    ns = Path("/proc") / str(int((device / "space.pid").read_text())) / "ns/net"
    if os.readlink(ns) != identity or os.readlink("/proc/self/ns/net") == identity:
        raise RuntimeError("Not the isolated device network")
    with open("/proc/self/ns/net", "rb") as original, open(ns, "rb") as isolated:
        if os.readlink(f"/proc/self/fd/{isolated.fileno()}") != identity:
            raise RuntimeError("Network was replaced")
        os.setns(isolated.fileno(), os.CLONE_NEWNET)
        try:
            if [name for _, name in socket.if_nameindex()] != ["lo"]:
                raise RuntimeError("Unexpected network interface")
            return socket.create_server(("127.0.0.1", 8443))
        finally:
            os.setns(original.fileno(), os.CLONE_NEWNET)


async def copy(reader, writer):
    while chunk := await reader.read(64 * 1024):
        writer.write(chunk)
        await writer.drain()


async def relay(port, reader, writer):
    tasks = set()
    other = None
    try:
        # Record only coarse traffic classes. No query, document title, body,
        # credentials, resource IDs or request headers go into the evidence.
        first = await asyncio.wait_for(reader.readline(), timeout=45)
        if not first:
            return
        route = first.partition(b" ")[2].partition(b" ")[0].partition(b"?")[0]
        kind = next(
            (
                label
                for prefix, label in ((b"/assets/", "assets"), (b"/api/", "api"))
                if route.startswith(prefix)
            ),
            "entry" if route == b"/" else "other",
        )
        print("TLS first request", kind)
        if os.environ.get("A3_ANDROID_DIAGNOSTIC") == "1":
            # To distinguish a broken system renderer from application JS,
            # offer a script-free document only on this disposable origin.
            body = b'<!doctype html><meta name="viewport" content="width=device-width"><p>Astering lab / HTTPS ready</p>'
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n"
                b"Connection: close\r\nCache-Control: no-store\r\nContent-Length: "
                + str(len(body)).encode()
                + b"\r\n\r\n"
                + body
            )
            await writer.drain()
            return
        back, other = await asyncio.open_connection("127.0.0.1", port)
        other.write(first)
        await other.drain()
        tasks = {asyncio.create_task(copy(reader, other)), asyncio.create_task(copy(back, writer))}
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    except (ConnectionError, asyncio.TimeoutError):
        pass
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for channel in (writer, other):
            if channel:
                channel.close()
                with suppress(OSError, asyncio.TimeoutError):
                    await asyncio.wait_for(channel.wait_closed(), 2)


def bootstrap(db, store):
    password = secrets.token_hex(14)
    env = config(db, store)
    assert sql(db, "SELECT count(*) FROM pg_tables WHERE schemaname='public'") == "0"
    for args, content in (
        (["migrate", "init"], ""),
        (
            ["user", "create", "-u", "lumen", "-e", "lumen@example.test", "--password-stdin"],
            password + "\n",
        ),
    ):
        sp.run(
            [BIN, *args],
            env=env,
            input=content,
            capture_output=True,
            text=True,
            timeout=60,
            check=True,
        )
    assert sql(db, "SELECT count(*) FROM users WHERE username='lumen' AND NOT is_admin") == "1"
    return password


async def serve():
    if not __debug__:
        raise RuntimeError("Assertions required")
    os.umask(0o077)
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = Path(os.environ["A3_WEB"]).resolve(strict=True)
    device = (lab / "device-lab").resolve(strict=True)
    tls = (device / "webview").resolve(strict=True)
    if device.parent != lab or tls.parent != device or not web.is_relative_to(lab):
        raise ValueError("Unexpected lab paths")
    assert (web / ".vite/manifest.json").is_file()
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(tls / "test.crt", tls / "test.key")
    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    path = tls / "session"
    path.mkdir(mode=0o700)
    try:
        with listener(device) as sock, database("b") as db, TemporaryDirectory(dir=lab) as temp:
            store = Path(temp)
            password = bootstrap(db, store)
            with candidate(
                db, store, SERVICE_PUBLICURL=ORIGIN + "/", WEB_ROOT=str(web)
            ) as upstream:
                address = urlsplit(upstream)
                assert address.hostname == "127.0.0.1" and address.port
                async with await asyncio.start_server(
                    partial(relay, address.port), sock=sock, ssl=ctx
                ):
                    (path / "password").write_text(password)
                    (path / "pid").write_text(str(os.getpid()))
                    print("READY isolated WebView site with one temporary non-admin")
                    try:
                        await asyncio.wait_for(stop.wait(), 4 * 3600)
                    except asyncio.TimeoutError:
                        print("Session time limit reached")
                    print(
                        "WebView session ended, projects",
                        sql(db, "SELECT count(*) FROM projects"),
                        "tasks",
                        sql(db, "SELECT count(*) FROM tasks"),
                    )
    finally:
        for item in ("password", "pid"):
            (path / item).unlink(missing_ok=True)
        path.rmdir()


if __name__ == "__main__":
    asyncio.run(serve())
