"""Additional proof for the temporary, generated drive_scale_stress corpus."""

from email import policy
from email.parser import BytesParser


def parts(reply):
    body = BytesParser(policy=policy.default).parsebytes(
        b"Content-Type: "
        + reply.headers["Content-Type"].encode("ascii")
        + b"\r\n\r\n"
        + reply.content
    )
    assert body.get_content_type() == "multipart/form-data" and not body.defects
    actual = {}
    for part in body.iter_parts():
        assert not part.defects and part.get_content_disposition() == "form-data"
        key = int(part.get_param("name", header="content-disposition"))
        assert key not in actual
        assert part.get_filename() in ("preview.jpg", "preview.png")
        assert part.get_content_type() in ("image/jpeg", "image/png")
        actual[key] = part.get_payload(decode=True)
    return actual


def verify(owner, visitor, count, trash, sql):
    def group(ids, size="sm"):
        return f"/drive/previews?size={size}&ids=" + ",".join(map(str, ids))

    assert owner("/drive/files").headers.get("X-Astering-Drive-Previews") == "4"
    recycled = count + trash
    other = (recycled // 5 + 1) * 5
    ids = [6, 1, recycled, 5]
    tags = set()
    for size in ("sm", "md", "lg"):
        path = group(ids, size)
        first = owner(path)
        # Compare actual encoded images, not merely part counts.
        assert parts(first) == {
            i: owner(f"/drive/files/{i}/preview?size={size}").content for i in ids
        }
        assert {"authorization", "cookie"} <= {
            x.strip().lower() for x in first.headers["Vary"].split(",")
        }
        assert first.headers["Cache-Control"] == "private, no-cache"
        tag = first.headers["ETag"]
        assert tag not in tags
        tags.add(tag)
        assert not owner(path, code=304, validator=tag).content
        assert not owner(path, code=304, validator="W/" + tag).content
        visitor(path, code=404, validator=tag)
    print("PASS 12 byte-identical single/group previews, private validators and recycle-bin access")

    # Includes two legitimate files with independent owners. A partial reply
    # cannot validate a previous complete image set. Text has no image part.
    mixed = group([1, 2, other, 900000])
    for request, only in [(owner, 1), (visitor, other)]:
        result = request(mixed, validator="*")
        assert parts(result) == {only: request(f"/drive/files/{only}/preview").content}
        assert "no-store" in result.headers["Cache-Control"] and "ETag" not in result.headers
    for bad in ([1, 1], [1, 0], [1, -3], [1, 5, 6, 10, 11], [1, "x"]):
        assert owner(group(bad), code=422).json()["detail"] == "validation failed"
    assert owner(group(ids, "xl"), code=422).json()["detail"] == "validation failed"
    assert owner(group([2]), code=422).json()["code"] == 4038
    # Model the claimed state only after the browser journeys, without removing
    # a file. The temporary database and files are discarded on exit.
    previous = owner(group(ids))
    sql(f"UPDATE drive_files SET purging=true WHERE file_id={recycled}")
    claimed = owner(group(ids), validator=previous.headers["ETag"])
    assert parts(claimed).keys() == {1, 5, 6}
    assert "no-store" in claimed.headers["Cache-Control"] and "ETag" not in claimed.headers
    print(
        "PASS one visible owner per part, no reusable partial response, purge claim, limits and invalid input"
    )
