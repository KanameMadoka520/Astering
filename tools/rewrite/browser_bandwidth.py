"""Optional byte shaping for the functional browser lab's one TCP link."""

import asyncio
from dataclasses import dataclass
from math import isfinite


@dataclass(frozen=True)
class Link:
    bytes_per_second: int | None = 96_000
    one_way_delay: float = 0.09

    def __post_init__(self):
        rate = self.bytes_per_second
        if rate is not None and (type(rate) is not int or rate <= 0):
            raise ValueError("Expected a positive byte rate or None")
        if not isfinite(self.one_way_delay) or self.one_way_delay < 0:
            raise ValueError("Expected a finite nonnegative delay in seconds")


class _Direction:
    def __init__(self, link):
        self.rate = link.bytes_per_second
        self.delay = link.one_way_delay
        # Keep transmissions short enough for new connections to share the link.
        self.chunk_size = min(4096, max(1, self.rate // 25)) if self.rate else 4096
        self.budget = asyncio.Lock()

    async def receive(self, source, queue):
        clock = asyncio.get_running_loop().time
        while True:
            chunk = await source.read(self.chunk_size)
            await queue.put((clock() + self.delay, chunk))
            if not chunk:
                return

    async def pipe(self, source, target):
        # Buffer a small window so propagation delay overlaps subsequent reads.
        queue = asyncio.Queue(maxsize=4)
        clock = asyncio.get_running_loop().time
        async with asyncio.TaskGroup() as reader:
            reader.create_task(self.receive(source, queue))
            while True:
                ready, chunk = await queue.get()
                remaining = ready - clock()
                if remaining > 0:
                    await asyncio.sleep(remaining)
                if not chunk:
                    if target.can_write_eof():
                        target.write_eof()
                    return
                if self.rate is not None:
                    async with self.budget:
                        await asyncio.sleep(len(chunk) / self.rate)
                        target.write(chunk)
                else:
                    target.write(chunk)
                await target.drain()


class LinkShaper:
    def __init__(self, link: Link):
        # All sockets in this lab run share one budget per direction.
        self.upload = _Direction(link)
        self.download = _Direction(link)

    async def relay(self, browser, response, incoming, target):
        try:
            async with asyncio.TaskGroup() as connection:
                connection.create_task(self.upload.pipe(browser, target))
                connection.create_task(self.download.pipe(incoming, response))
        except* OSError:
            pass
