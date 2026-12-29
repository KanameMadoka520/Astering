"""One disposable browser, one loopback origin, no external IP interfaces.

For functional tests on Linux only. Host Docker veth changes can otherwise
cancel the page's module downloads. Link shaping is available for functional
weak-network tests. Never use the relay for performance runs.
"""

import asyncio
import contextlib
import os
from pathlib import Path
import re
import socket
import subprocess
import sys

from browser_bandwidth import LinkShaper


def launch(port, channel, script):
    if not re.fullmatch(r"tests/[a-z0-9-]+\.mjs", script) or not 1024 <= port <= 65535:
        raise ValueError("Expected a browser test and an unprivileged port")
    # This process is disposable. The app, host and databases stay in their
    # original namespaces. The veth ends stay inside this namespace. They
    # only give navigator.onLine a link, with no gateway or outside route.
    os.unshare(os.CLONE_NEWNET)
    subprocess.run(["ip", "link", "set", "dev", "lo", "up"], check=True)
    if {name for _, name in socket.if_nameindex()} != {"lo"}:
        raise RuntimeError("Unexpected network interface")
    for args in (
        "link add lab0 type veth peer name lab1",
        # IPv6 address probing after the browser starts would itself fire
        # network-changed events as modules are being downloaded.
        "link set dev lab0 addrgenmode none",
        "link set dev lab1 addrgenmode none",
        "addr add 192.0.2.1/30 dev lab0",
        "link set lab0 up",
        "link set lab1 up",
    ):
        subprocess.run(["ip", *args.split()], check=True)
    if {name for _, name in socket.if_nameindex()} != {"lo", "lab0", "lab1"}:
        raise RuntimeError("Expected two local link ends and loopback")
    with (
        socket.socket(fileno=channel) as upstream,
        socket.create_server(("127.0.0.1", port)) as listener,
    ):
        socket.send_fds(upstream, [b"L"], [listener.fileno()])
    os.execvp("node", ["node", script])


async def pipe(source, target):
    try:
        while chunk := await source.read(65536):
            target.write(chunk)
            await target.drain()
        if target.can_write_eof():
            target.write_eof()
    except (OSError, ConnectionError):
        target.close()


async def proxy(browser, response, port, shaper=None):
    # No HTTP parsing, header changes or TLS termination. All sockets end at
    # the single host loopback port chosen by the throwaway lab server.
    target = None
    try:
        incoming, target = await asyncio.open_connection("127.0.0.1", port)
        if shaper is None:
            await asyncio.gather(pipe(browser, target), pipe(incoming, response))
        else:
            await shaper.relay(browser, response, incoming, target)
    except OSError:
        pass
    finally:
        if target:
            target.close()
        response.close()


@contextlib.asynccontextmanager
async def serve_relay(listener, port, shaper):
    connections = {}

    def accept(reader, writer):
        task = asyncio.create_task(proxy(reader, writer, port, shaper))
        connections[task] = writer
        task.add_done_callback(connections.pop)

    server = await asyncio.start_server(accept, sock=listener)
    try:
        yield
    finally:
        server.close()
        # A browser timeout may leave open streams while the server is closing.
        pending = tuple(connections)
        for task in pending:
            connections[task].close()
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        await server.wait_closed()


async def run(origin, script, *, cwd, env, timeout, payload=None, link=None):
    match = re.fullmatch(r"https?://127\.0\.0\.1:(\d{4,5})", origin)
    if not match or "DATABASE_URL" in env:
        raise ValueError("Expected a dedicated loopback origin and filtered browser environment")
    port = int(match.group(1))
    shaper = LinkShaper(link) if link is not None else None
    parent, child = socket.socketpair()
    with parent, child:
        fd = child.fileno()
        proc = await asyncio.create_subprocess_exec(
            sys.executable,
            "-B",
            str(Path(__file__).resolve()),
            str(port),
            str(fd),
            script,
            pass_fds=(fd,),
            stdin=asyncio.subprocess.PIPE if payload is not None else asyncio.subprocess.DEVNULL,
            cwd=cwd,
            env=env,
        )
        child.close()
        try:
            parent.settimeout(8)
            data, fds, _, _ = socket.recv_fds(parent, 1, 1)
            if data != b"L" or len(fds) != 1:
                raise RuntimeError("Browser did not start in its isolated network")
            with socket.socket(fileno=fds[0]) as listener:
                async with serve_relay(listener, port, shaper):
                    print("Browser network: private loopback, one lab origin", flush=True)
                    if shaper is not None:
                        print("Browser lab link:", link, flush=True)
                    async with asyncio.timeout(timeout):
                        await proc.communicate(payload.encode() if payload is not None else None)
                    return proc.returncode
        finally:
            if proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.terminate()
                try:
                    await asyncio.wait_for(proc.wait(), timeout=3)
                except TimeoutError:
                    with contextlib.suppress(ProcessLookupError):
                        proc.kill()
                    await proc.wait()


def browser_test(origin, script, *, cwd, env, isolated, timeout=220, payload=None, link=None):
    if not isolated:
        if link is not None:
            raise ValueError("Link shaping requires an isolated browser")
        return subprocess.run(
            ["node", script], cwd=cwd, env=env, timeout=timeout, text=True, input=payload
        ).returncode
    return asyncio.run(
        run(origin, script, cwd=cwd, env=env, timeout=timeout, payload=payload, link=link)
    )


if __name__ == "__main__":
    launch(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3])
