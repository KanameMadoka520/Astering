"""Exercise the browser lab relay with synthetic loopback TCP connections."""

import asyncio
from contextlib import asynccontextmanager
import socket
import unittest

from browser_bandwidth import Link, LinkShaper
from browser_loopback import browser_test, proxy, serve_relay


@asynccontextmanager
async def listener(handler):
    connections = []

    async def connected(reader, writer):
        try:
            await handler(reader, writer)
        finally:
            writer.close()
            await writer.wait_closed()

    def accept(reader, writer):
        connections.append(asyncio.create_task(connected(reader, writer)))

    server = await asyncio.start_server(accept, "127.0.0.1", 0)
    try:
        yield server.sockets[0].getsockname()[1], connections
    finally:
        server.close()
        for connection in connections:
            connection.cancel()
        for result in await asyncio.gather(*connections, return_exceptions=True):
            if isinstance(result, BaseException) and not isinstance(result, asyncio.CancelledError):
                raise result
        await server.wait_closed()


async def echo(reader, writer):
    while chunk := await reader.read(4096):
        writer.write(chunk)
        await writer.drain()


class BrowserBandwidthTest(unittest.IsolatedAsyncioTestCase):
    async def relay(self, upstream, link):
        upstream_port, _ = await self.enterAsyncContext(listener(upstream))
        shaper = LinkShaper(link) if link is not None else None
        return await self.enterAsyncContext(listener(lambda r, w: proxy(r, w, upstream_port, shaper)))

    async def connect(self, port):
        reader, writer = await asyncio.open_connection("127.0.0.1", port)

        async def close():
            writer.close()
            await writer.wait_closed()

        self.addAsyncCleanup(close)
        return reader, writer

    async def test_round_trip_on_persistent_connection(self):
        clock = asyncio.get_running_loop().time
        async with asyncio.timeout(5):
            for link in (None, Link(None, 0), Link()):
                with self.subTest(link=link):
                    port, _ = await self.relay(echo, link)
                    reader, writer = await self.connect(port)
                    for message in (b"\x00\xff", b"\x81\x01x"):
                        started = clock()
                        writer.write(message)
                        self.assertEqual(await reader.readexactly(len(message)), message)
                        elapsed = clock() - started
                        if link is not None and link.one_way_delay:
                            self.assertGreaterEqual(elapsed, 0.175)
                        else:
                            self.assertLess(elapsed, 0.13)

    async def test_pipeline_and_separate_shared_budgets_for_two_connections(self):
        upload = bytes(range(250)) * 192
        download = upload[::-1]
        uploaded = asyncio.Queue()

        async def receive(reader, writer):
            writer.write(download)
            await writer.drain()
            uploaded.put_nowait(await reader.readexactly(len(upload)))

        port, _ = await self.relay(receive, Link())
        clock = asyncio.get_running_loop().time
        first = []

        async def exchange(reader, writer):
            writer.write(upload)
            leading = await reader.readexactly(1)
            first.append(clock())
            self.assertEqual(leading + await reader.readexactly(len(download) - 1), download)

        async with asyncio.timeout(5):
            connections = await asyncio.gather(self.connect(port), self.connect(port))
            started = clock()
            await asyncio.gather(*(exchange(*connection) for connection in connections))
            self.assertEqual([await uploaded.get(), await uploaded.get()], [upload, upload])
            elapsed = clock() - started
        self.assertGreaterEqual(elapsed, 0.97)
        self.assertLess(elapsed, 1.75)
        self.assertLess(max(first) - started, 0.5)

    async def test_preserves_half_close_and_order(self):
        payload = b"\x00\x80\xff" * 4096

        async def reply_after_eof(reader, writer):
            writer.write((await reader.read())[::-1])
            await writer.drain()
            writer.write_eof()

        port, _ = await self.relay(reply_after_eof, Link())
        async with asyncio.timeout(5):
            reader, writer = await self.connect(port)
            writer.write(payload)
            writer.write_eof()
            self.assertEqual(await reader.read(), payload[::-1])

    async def test_cancellation_releases_the_shared_link(self):
        payload = b"x" * 131_072
        upstream_closed = asyncio.Event()

        async def receive(reader, writer):
            if await reader.readexactly(1) == b"s":
                writer.write(payload)
                await writer.drain()
                await reader.read()
                upstream_closed.set()
            else:
                writer.write(b"ok")
                await writer.drain()

        port, proxies = await self.relay(receive, Link())
        async with asyncio.timeout(5):
            slow_reader, slow_writer = await self.connect(port)
            slow_writer.write(b"s")
            first = await slow_reader.readexactly(1)
            proxies[0].cancel()
            with self.assertRaises(asyncio.CancelledError):
                await proxies[0]
            self.assertLess(len(first + await slow_reader.read()), len(payload))
            await upstream_closed.wait()
            fast_reader, fast_writer = await self.connect(port)
            fast_writer.write(b"f")
            self.assertEqual(await fast_reader.readexactly(2), b"ok")

    async def test_server_exit_closes_an_active_stream(self):
        upstream_closed = asyncio.Event()

        async def receive(reader, writer):
            writer.write(b"ready")
            await writer.drain()
            await reader.read()
            upstream_closed.set()

        upstream_port, _ = await self.enterAsyncContext(listener(receive))
        async with asyncio.timeout(5):
            with socket.create_server(("127.0.0.1", 0)) as bound:
                port = bound.getsockname()[1]
                async with serve_relay(bound, upstream_port, LinkShaper(Link())):
                    reader, _ = await self.connect(port)
                    self.assertEqual(await reader.readexactly(5), b"ready")
                self.assertEqual(await reader.read(), b"")
                await upstream_closed.wait()

    def test_refuses_link_without_isolation(self):
        with self.assertRaisesRegex(ValueError, "isolated browser"):
            browser_test(
                "http://127.0.0.1:1234", "tests/unused.mjs", cwd=".", env={}, isolated=False, link=Link()
            )


if __name__ == "__main__":
    unittest.main()
