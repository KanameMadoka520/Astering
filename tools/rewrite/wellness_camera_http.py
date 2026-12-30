"""Binary meal uploads through the isolated HTTP server, including real HEIF.
tools/rewrite/lab run python3 -Bu tools/rewrite/wellness_camera_http.py
"""
from base64 import b64encode
from contextlib import ExitStack
from pathlib import Path
from struct import pack, unpack_from
import json

import requests

from roundtrip import clients
from wellness_http import Journal, ENTRIES, analyze, command, edit_body, entry, main, setup

PHOTO = "/wellness/photo-entries"
CONVERT = "/media/convert-photo"
SAMPLES = Path(__file__).resolve().parents[2] / "server/crates/conversations/tests/fixtures/camera"
LIMIT = 30 * 1024 * 1024


def pad(data, size):
    length = size - len(data)
    assert length >= 8
    return data + pack(">I4s", length, b"free") + bytes(length - 8)


def send(who, data, body=None, *, status=200, target=None, extra=(), params=None):
    path = CONVERT if body is None else PHOTO
    if target is not None:
        path += f"/{target}"
    files = [("file", ("IMG_1234.HEIC", data, "application/octet-stream"))]
    if body is not None:
        files += [("entry", (None, json.dumps(body)))]
    with who.who.request(
        "POST" if target is None else "PUT", who.base + path, files=files + list(extra),
        params=params, timeout=45, allow_redirects=False,
    ) as response:
        assert response.status_code == status, (path, status, response.status_code)
        if status >= 400:
            return
        assert "no-store" in response.headers["Cache-Control"]
        if path != CONVERT:
            return response.json()
        assert response.headers["Content-Type"] == "image/jpeg"
        assert response.headers["X-Content-Type-Options"] == "nosniff"
        return response.content


def jpeg_dimensions(data):
    assert data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9")
    at = data.index(b"\xff\xc0")
    h, w = unpack_from(">HH", data, at + 5)
    return w, h


def exercise(base, user_ids, keys, events, mode):
    _, *sessions = clients(base + "/api", ("mapper", "reader", "visitor"))
    with ExitStack() as stack:
        anonymous = stack.enter_context(requests.Session())
        anonymous.trust_env = False
        owner, peer, admin = [Journal(base, stack.enter_context(s), []) for s in sessions]
        day = setup(owner, peer, admin, user_ids, keys, events)
        sample = (SAMPLES / "sample10.heic").read_bytes()
        first = (SAMPLES / "sample8.heic").read_bytes()
        rotated = (SAMPLES / "rotated.heic").read_bytes()
        send(Journal(base, anonymous, []), sample, status=401)
        for data, size in [(first, (96, 64)), (sample, (96, 64)), (rotated, (64, 96))]:
            assert jpeg_dimensions(send(owner, data)) == size
        send(owner, b"not a photo", status=422)
        send(owner, sample[:48], status=422)
        assert jpeg_dimensions(send(owner, sample, params={"max_edge": 64}))[0] == 64
        send(owner, sample, params={"max_edge": 4097}, status=422)
        send(owner, sample, status=422, extra=[("file", ("copy.heic", first))])
        print("PASS signed-in 8/10-bit conversion with rotation, JPEG, no-store, malformed rejection")

        body = entry("lunch", day, "12:04", description="Fixture rice and greens", kcal=540)
        send(owner, sample, body | {"photo": b64encode(first).decode()}, status=422)
        send(owner, sample, entry("water", day, "12:05", water_ml=350), status=422)
        send(owner, sample, body | {"clear_photo": True}, status=422)
        send(owner, pad(sample, LIMIT + 1), body, status=413)
        assert not owner.listed("mine", day)
        receipt = send(owner, pad(sample, LIMIT), body, status=201)
        assert receipt == send(owner, sample, body, status=201)
        path = f"{ENTRIES}/{receipt['id']}"
        assert jpeg_dimensions(owner.request(path + "/photo").content) == (96, 64)
        admin.request(path + "/photo", status=404)
        analyze(owner, receipt, command(receipt, "zh"))
        assert events() == ["ready", "analysis owner"]
        print("PASS exact 30 MiB meal, over-limit rejection, replay, owner JPEG into model, admin isolation")

        edit = edit_body(body, revision=1, description="")
        updated = send(owner, rotated, edit, target=receipt["id"])
        assert updated["revision"] == 2
        send(owner, sample, edit, target=receipt["id"], status=409)
        assert jpeg_dimensions(owner.request(path + "/photo").content) == (64, 96)
        legacy = entry("dinner", day, "17:32", photo=b64encode(pad(first, 3 * 1024 * 1024)).decode())
        saved = owner.json(ENTRIES, legacy, status=201)
        assert jpeg_dimensions(owner.request(f"{ENTRIES}/{saved['id']}/photo").content) == (96, 64)
        print("PASS replacement, stale edit protection and base64 compatibility above 2 MiB")


if __name__ == "__main__":
    main(exercise)
