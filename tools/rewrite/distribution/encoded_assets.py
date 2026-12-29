"""Verify byte ranges, validators and encoding negotiation on public deployable assets."""

import hashlib
import re


def check(value, context):
    if not value:
        raise ValueError(f"Static transfer mismatch: {context}")


def verify_transfers(client, origin, records):
    encoded = sorted(
        name for name in records if name.startswith("site/assets/") and name.endswith(".br")
    )
    if not encoded:
        # Keep the rehearsal able to replace a legacy bundle from before precompression.
        return
    initial = next(name[:-3] for name in encoded if re.search(r"/index-[\w-]{8}\.js\.br$", name))
    styles = max(
        (name[:-3] for name in encoded if name.endswith(".css.br")),
        key=lambda name: records[name]["size"],
    )
    for base in (initial, styles):
        url = origin + base[len("site") :]
        for accept, variant, encoding in (
            ("identity", "", None),
            ("gzip", ".gz", "gzip"),
            ("gzip, deflate, br, zstd", ".br", "br"),
            ("gzip;q=1, br;q=0.1", ".gz", "gzip"),
            ("gzip;q=0, br;q=0", "", None),
        ):
            headers = {"Accept-Encoding": accept}
            expected = records[base + variant]
            with client.get(
                url, headers=headers, stream=True, allow_redirects=False, timeout=8
            ) as r:
                check(r.status_code == 200, base)
                check(r.headers.get("Content-Encoding") == encoding, f"{base} {accept}")
                check(int(r.headers["Content-Length"]) == expected["size"], "length")
                check("immutable" in r.headers["Cache-Control"], "cache policy")
                check("accept-encoding" in r.headers["Vary"].lower(), "Vary")
                mime = "javascript" if base.endswith(".js") else "text/css"
                check(mime in r.headers["Content-Type"], "type")
                stamp = r.headers["Last-Modified"]
                body = r.raw.read(decode_content=False)
                check(hashlib.sha256(body).hexdigest() == expected["sha256"], "wire bytes")
            with client.head(url, headers=headers, allow_redirects=False, timeout=8) as r:
                check(r.status_code == 200 and not r.content, "HEAD")
                check(r.headers.get("Content-Encoding") == encoding, "HEAD encoding")
                check(int(r.headers["Content-Length"]) == len(body), "HEAD size")
            with client.get(
                url,
                headers={**headers, "If-Modified-Since": stamp},
                allow_redirects=False,
                timeout=8,
            ) as r:
                check(r.status_code == 304 and not r.content, "not modified")
                check("accept-encoding" in r.headers["Vary"].lower(), "304 Vary")
            with client.get(
                url,
                headers={**headers, "Range": "bytes=1-20"},
                stream=True,
                allow_redirects=False,
                timeout=8,
            ) as r:
                check(
                    r.status_code == 206 and r.raw.read(decode_content=False) == body[1:21], "range"
                )
                check(r.headers["Content-Range"] == f"bytes 1-20/{len(body)}", "range size")
        for suffix in (".br", ".gz"):
            with client.get(url + suffix, allow_redirects=False, timeout=8) as r:
                check(
                    r.status_code == 404 and "no-store" in r.headers["Cache-Control"], "sidecar URL"
                )
    print(
        "PASS JS and CSS identity/gzip/Brotli, weights, HEAD, 304, range and sidecar URLs",
        flush=True,
    )
