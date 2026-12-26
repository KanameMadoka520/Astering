"""Private, synthetic-only integration checks. Run with tools/rewrite/lab run."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
import uuid

test = runpy.run_path(str(Path(__file__).resolve().parents[1] / "drive/interop.py"))
identity = test["identity"]
sql = test["sql"]


def sentence(text="记录", **options):
    return {"text":text, "client_id":str(uuid.uuid4()), "start_ms":0,"end_ms":350, **options}


def corresponding(old, new, path, **kwargs):
    left = identity["normalized"](old(path, **kwargs))
    right = identity["normalized"](new(path, **kwargs))
    assert left == right, f"{path} differs from .81"
    return right


def checks(go, base, accounts):
    (uid, _, token, _), (_, _, op_token, _) = accounts
    old, owner, operator = (test["client"](go, token), test["client"](base,token),
                            test["client"](base,op_token))
    test["client"](base, None)("/notes", code=401)
    for title in ["", "  ", "多\n行", "x"*251]:
        owner("/notes", body={"title":title}, code=422)
    draft = {"title":"  原始资料  ", "content":"\t思考 🛰️  \r\n\n今天", "pinned":True}
    note = old("/notes", body=draft, code=201).json()
    path = "/notes/" + str(note["id"])
    other = owner("/notes", body={"title":"单独保存"}, code=201).json()
    second = "/notes/" + str(other["id"])
    for url in [path,second,"/notes","/notes?q=今天","/notes?pinned=false","/notes?per_page=1&page=2"]:
        data = corresponding(old, owner, url)
        if "items" in data:
            assert all("content" not in item and "owner_id" not in item for item in data["items"])
    assert owner(path).json()["excerpt"] == "思考 🛰️ 今天"
    assert owner(path).json()["content_bytes"] == len(draft["content"].encode())
    assert not operator("/notes").json()["total"]
    for method, url, body in [("GET",path,None),("PUT",path,draft),("DELETE",path,None),
                              ("GET",path+"/segments",None),("POST",path+"/segments",sentence()),
                              ("POST",path+"/segments/import",sentence())]:
        reply = operator(url,method=method,body=body,code=404)
        assert reply.json()["detail"] == "note_not_found" and "no-store" in reply.headers["Cache-Control"]
    assert owner(path,method="PUT",body=draft,code=409).json()["detail"] == "note_revision_conflict"
    assert owner(path,method="PUT",body=dict(draft,expected_revision=1)).json()["revision"] == 1
    print("ok • bidirectional note reads, Unicode counts, search/pinning, SID and administrator isolation")

    def save(text):
        return owner(path,method="PUT",body=dict(draft,expected_revision=1,content=text),code=None)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(save, ["第一次", "第二次"]))
    assert sorted(r.status_code for r in results) == [200,409]
    saved = corresponding(old, owner, path)
    assert saved["revision"] == 2 and saved["content"] in ["第一次","第二次"]
    old(path,method="PUT",body=dict(draft,expected_revision=2))
    assert corresponding(old, owner, path)["revision"] == 3
    owner(path,method="PATCH",body=draft,code=405)
    print("ok • concurrent edits have one winner, old writer remains compatible, PATCH disabled")

    segments = path + "/segments"
    first = sentence("离线 1", timing_estimated=True)
    created = old(segments, body=first, code=201).json()
    assert owner(segments,body=first,code=201).json() == created
    assert owner(path).json()["revision"] == 3
    import_path = segments+"/import"
    run = str(uuid.uuid4())
    audio = sentence("会议主题\n逐段听写", recording_id=run,
                     recording_started_at="2026-03-08T11:59:59.899520-04:00",
                     recording_offset_ms=1234, timezone="America/New_York", append_to_article=True)
    def retry(_):
        return owner(import_path,body=audio,code=201).json()
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(retry, range(4)))
    assert results == [results[0]]*4
    imported, stats = results[0]["segment"], results[0]["stats"]
    assert imported["article_appended"] and imported["captured_at"]=="2026-03-08T16:00:01.133Z"
    assert imported["start_ms"] == 350+1234 and imported["end_ms"] == 350+1234+350
    assert stats["article_revision"] == 4 and stats["segment_count"] == 2
    assert stats["transcript_bytes"] == len((first["text"]+audio["text"]).encode())
    assert old(import_path,body=audio,code=201).json()["segment"] == imported
    note2 = corresponding(old,owner,path)
    assert note2["content"] == draft["content"]+"\n\n[2026-03-08 12:00:01 -04:00] 会议主题  \n逐段听写"
    for extra in [dict(append_to_article=False),dict(text="different"),dict(timezone="UTC"),
                  dict(timing_estimated=True),dict(end_ms=300)]:
        assert owner(import_path,body=dict(audio,**extra),code=409).json()["detail"] == "note_segment_conflict"
    print("ok • .81 and Rust retry each other, concurrent offline UUID deduplication and capture metadata")

    later = sentence("会议主题补充", recording_id=str(uuid.uuid4()),
                     captured_at="2026-03-09T01:02:03.456Z", timezone="UTC")
    second_run = old(import_path,body=later,code=201).json()["segment"]
    assert owner(import_path,body=later,code=201).json()["segment"] == second_run
    early = sentence("补回第一段",recording_id=run,recording_started_at=audio["recording_started_at"],recording_offset_ms=200)
    assert owner(import_path,body=early,code=201).json()["segment"]["start_ms"] == 550
    for changes in [dict(timezone="Invalid/Zone"), dict(start_ms=500), dict(recording_offset_ms=7),
                    dict(client_id=str(uuid.UUID(int=0))), dict(text="字"*22000),dict(text="\t"),
                    dict(captured_at="1900-01-01T00:00:00Z"),
                    dict(recording_started_at=audio["recording_started_at"], captured_at=later["captured_at"])]:
        owner(segments, body=sentence(**changes), code=422)
    page = corresponding(old,owner,segments+"?per_page=2")
    assert page["total"] == 4 and page["has_more"]
    tail = corresponding(old,owner,segments+f"?per_page=2&after_id={page['next_cursor']}")
    latest = corresponding(old,owner,segments+"?per_page=2&latest=true")
    assert tail["items"] == latest["items"] and latest["from_end"] and not latest["has_more"]
    empty = corresponding(old,owner,segments+f"?after_id={tail['next_cursor']}")
    assert not empty["items"] and empty["next_cursor"] == tail["next_cursor"]
    owner(segments+"?latest=true&after_id=1",code=422)
    owner(segments+"?per_page=101",code=422)
    print("ok • immutable clocks, independent recording origins, stable forward/latest cursors, invalid payloads")

    owner("/user/settings/general",method="PATCH",body={"timezone":"America/New_York"})
    lookup = "/notes/lookup"
    date = dict(date_from="2026-03-08",date_until="2026-03-09")
    window = dict(date,time_field="recorded",transcript_contains="会议主题")
    for args in [{},{"time_field":"created"},{"time_field":"activity"},{**date,"time_field":"created"},
                 {"pinned":False},{"time_field":"recorded"},{"q":"逐段"}]:
        corresponding(old,owner,lookup,body=args)
    noon = corresponding(old,owner,lookup,body=dict(window,day_part="afternoon"))
    assert noon["items"][0]["matched_segment_id"] == imported["id"]
    assert set(noon["items"][0]) == {"id","title","updated","created","matched_segment_id"}
    assert not corresponding(old,owner,lookup,body=dict(window,day_part="morning"))["items"]
    end = corresponding(old,owner,lookup,body=dict(window,time_field="latest_recording"))
    assert end["items"][0]["matched_segment_id"] == second_run["id"]
    assert corresponding(old,owner,lookup,body={"time_field":"latest_recording"}) == end
    assert not operator(lookup,body=window).json()["items"]
    for args in [dict(window,transcript_contains="会议%"),
                 dict(window,time_field="activity"),dict(window,date_until="2026-05-01"),
                 dict(window,day_part="afternoon",date_until="2026-03-12")]:
        owner(lookup,body=args,code=400)
    print("ok • New York spring DST civil-day lookup, same-segment topic, latest recording, no article leakage")

    large = "x" * (8*1024*1024)
    owner(second, method="PUT",body={"title":"容量", "content":large+"x", "expected_revision":1},code=422)
    owner(second, method="PUT",body={"title":"容量", "content":large, "expected_revision":1})
    receipt = owner(second+"/segments/import",body=sentence("不得丢失",append_to_article=True),code=201).json()
    assert not receipt["segment"]["article_appended"] and receipt["stats"]["article_revision"] == 2
    assert corresponding(old,owner,second+"/segments")["items"][0]["text"] == "不得丢失"
    assert sql(f"SELECT octet_length(content) FROM aster_notes WHERE id={other['id']}") == str(len(large))
    print("ok • full 8 MiB article leaves immutable final speech intact without bumping revision")

    nid = int(note["id"])
    sql(f"""INSERT INTO aster_note_organizations(owner_id,note_id,session_id,connection_id,model,source,
        source_revision,source_end_id,source_article,source_bytes,status,phase,attempt,result,error,work,created,updated)
        VALUES({uid},{nid},'synthetic','test','local','article',1,0,'',0,'completed','completed',1,'','','',NOW(),NOW())""")
    owner(path+"?expected_revision=3", method="DELETE", code=409)
    owner(path+"?expected_revision=4", method="DELETE", code=204)
    old(path,code=404)
    assert not sql(f"SELECT id FROM aster_note_segments WHERE note_id={nid}")
    assert not sql(f"SELECT id FROM aster_note_organizations WHERE note_id={nid}")
    assert old("/notes").json()["total"] == 1
    old(second,method="DELETE",code=204)
    owner(second,code=404)
    print("ok • delete guard and transactional cleanup of segments and summaries, old/new visibility")


if __name__ == "__main__":
    with identity["servers"]() as (go, server):
        accounts = [test["acl"]["register"](server) for _ in range(2)]
        with test["local_server"](accounts[1][0]) as (rust, _):
            checks(go, rust, accounts)
