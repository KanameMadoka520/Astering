"""Private, synthetic-only integration checks. Run with tools/rewrite/lab run."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy

test = runpy.run_path(str(Path(__file__).resolve().parents[1] / "drive/interop.py"))
identity = test["identity"]
sql = test["sql"]
spaces = "/compass/spaces"


def corresponding(old, new, path):
    left = identity["normalized"](old(path))
    right = identity["normalized"](new(path))

    # Preserve every .81 value (including shared field names). The native
    # audit trail and permission controls are extensions, not legacy fields.
    extra = {"restricted", "can_manage_audience", "audience", "actions", "source",
             "created_by", "updated_by", "created_source", "restored_from_revision"}

    def compare(before, current, key_path):
        if isinstance(before, dict) and isinstance(current, dict):
            assert not (before.keys() - current.keys()), (key_path, "missing", before.keys() - current.keys())
            assert not (current.keys() - before.keys() - extra), (key_path, "extra", current.keys() - before.keys())
            for key, item in before.items():
                compare(item, current[key], f"{key_path}.{key}")
        elif isinstance(before, list) and isinstance(current, list):
            assert len(before) == len(current), (key_path, "length")
            for index, (a, b) in enumerate(zip(before, current)):
                compare(a, b, f"{key_path}[{index}]")
        else:
            assert before == current, f"{key_path} differs from .81"

    compare(left, right, path)
    return right


def entry(title, **fields):
    return {"title":title,"theme":"inherit","kind":"principle","state":"active",**fields}


def checks(go, base, accounts):
    (uid, login, owner_token, _), (uid2, login2, writer_token, _), (_, _, op_token, _) = accounts
    old, owner, writer, operator = (test["client"](go,owner_token),test["client"](base,owner_token),
                                  test["client"](base,writer_token),test["client"](base,op_token))
    test["client"](base, None)(spaces, code=401)
    personal = owner(spaces,body={"title":" 星图 ","theme":"solar",
        "introduction":'<p>方向</p><img src="https://else.test"><script>bad</script>'},code=201).json()
    sid = personal["id"]
    path = f"{spaces}/{sid}"
    library = path + "/entries"
    assert personal["owner_id"] == uid and personal["team_id"] == 0
    assert personal["introduction"] == "<p>方向</p>" and personal["title"] == "星图"
    assert corresponding(old,owner,path)["max_permission"] == 2
    assert corresponding(old,owner,spaces)["total"] == 1
    assert not operator(spaces).json()["items"]
    for url in [path,library,path+"/topics"]:
        writer(url,code=403)
        operator(url,code=403)
    initial = owner(path).headers["ETag"]
    owner(path,code=304,**{"If-None-Match":initial})
    operator(path,code=403,**{"If-None-Match":initial})
    assert owner(path,method="PATCH",body={"revision":1,"motto":"目标"}).json()["revision"] == 2
    assert owner(path,method="PATCH",body={"revision":1,"motto":"过期"},code=409).json()["code"] == 20101
    updated = owner(path,**{"If-None-Match":initial}).json()
    updated.update(title="仪器",team_id=777,owner_id=uid2)
    assert owner(path,method="PUT",body=updated).json()["revision"] == 3
    assert corresponding(old,owner,path)["owner_id"] == uid and owner(path).json()["team_id"] == 0
    print("ok • private space management, immutable ownership, conditional GET and .81 metadata")

    data = entry("自由",content="<p>起点 &amp; 轨迹</p>",tags=["路线","__","路线","  "],
                 category="方向",pinned=True)
    created = old(library,body=data,code=201).json()
    eid = created["id"]
    ep = f"/compass/entries/{eid}"
    corresponding(old,owner,ep)
    item = owner(ep).json()
    assert item["tags"] == ["路线","__"] and item["pinned"]
    assert item["created_by"]["id"] == item["updated_by"]["id"] == uid
    assert item["actions"] == ["created"]
    assert owner(ep,method="PUT",body=item).json()["revision"] == 1
    patched = owner(ep,method="PATCH",body=[
        {"op":"test","path":"/revision","value":1},
        {"op":"add","path":"/tags/-","value":"新增"},{"op":"replace","path":"/title","value":"坚持"}],
        **{"Content-Type":"application/json-patch+json"}).json()
    assert patched["revision"] == 2 and patched["tags"][-1] == "新增"
    assert patched["actions"] == ["edited"] and patched["source"] == "account"
    assert corresponding(old,owner,ep+"/revisions")["total"] == 2
    assert corresponding(old,owner,ep+"/revisions/2")["title"] == "坚持"
    owner(ep,method="PATCH",body={"revision":1,"quote":"outdated"},code=409)
    operator(ep+"/revisions/1",code=403)
    operator(ep+"/revisions",code=403)
    owner(library,body=entry("第二篇",category="工作",tags=["路线"],state="archived"),code=201)
    for query in ["","?pinned=false","?kind=note","?q=轨迹","?tag=__","?tag=_","?state=archived",
                  "?category=方向","?sort=created","?state=all&sort=title","?q=%25"]:
        rows = corresponding(old,owner,library+query)
        assert all("content" not in row for row in rows["items"])
    assert corresponding(old,owner,path+"/topics")["tags"]
    assert corresponding(old,owner,path)["entry_count"] == 2
    print("ok • old entry, no-op PUT, JSON Patch tags, metadata-only filters and exact historical reads")

    def save(name):
        return owner(ep,method="PATCH",body={"title":name,"revision":2},code=None)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(save, ["first","second"]))
    assert sorted(r.status_code for r in results) == [200,409]
    old(ep+"/revisions/2/restore",body={"expected_revision":3})
    assert corresponding(old,owner,ep)["title"] == "坚持"
    owner(ep+"?revision=4",method="DELETE",code=400)
    owner(ep,method="PATCH",body={"state":"trashed","revision":4})
    restored = owner(ep+"/revisions/1/restore",body={"expected_revision":5}).json()
    assert restored["state"] == "trashed" and not restored["pinned"] and restored["title"] == "自由"
    owner(ep+"/revisions/2/restore",body={"expected_revision":5},code=409)
    owner(ep+"?revision=5",method="DELETE",code=409)
    owner(ep+"?revision=6",method="DELETE",code=204)
    old(ep,code=404)
    assert not sql(f"SELECT id FROM compass_revisions WHERE entry_id={eid}")
    print("ok • CAS collision, cross-engine restore preserves state/pin and guarded permanent delete")

    tid = owner("/teams",body={"name":"星图协作"},code=201).json()["id"]
    team = f"/teams/{tid}"
    owner(team+"/members",body={"username":login2["username"]},code=201)
    fields = {"team_id":tid,"theme":"ink","title":"协作"}
    writer(spaces,body=fields,code=403)
    sid = old(spaces,body=fields,code=201).json()["id"]
    path = f"{spaces}/{sid}"
    library = path+"/entries"
    assert writer(path).json()["max_permission"] == 1
    writer(path,method="PATCH",body={"title":"禁止","revision":1},code=403)
    assert operator(spaces).json()["total"] == 0
    operator(library,body=entry("不该创建"),code=403)
    picture = test["png"]()
    file = writer("/drive/files",files={"file":("poster.png",picture)}).json()
    fid = file["file_id"]
    personal_file = f"/drive/files/{fid}"
    image = path + f"/images/{fid}"
    owner(image,code=404)
    writer(image)
    operator(image,code=404)
    tag = f'<img data-compass-image="{fid}" alt="图" onerror="bad" src="/should-remove">'
    assert owner(library,body=entry("禁止",content=tag),code=409).json()["code"] == 20104
    invalid = writer("/drive/files",files={"file":("sample.png",b"fake")}).json()["file_id"]
    assert writer(library,body=entry("无效",content=f'<img data-compass-image="{invalid}">'),code=400).json()["code"] == 20106
    item = writer(library,body=entry("正文配图",content="<p>独立</p>"+tag+tag),code=201).json()
    assert item["image_count"] == 1 and "src=" not in item["content"] and "bad" not in item["content"]
    eid = item["id"]
    ep = f"/compass/entries/{eid}"
    assert corresponding(old,owner,ep)["max_permission"] == 2
    assert owner(ep+"/revisions/1").json()["max_permission"] == 2
    assert writer(ep+"/revisions/1").json()["max_permission"] == 1
    etag = test["assert_revalidate"](owner,image,"image/png",picture)
    owner(personal_file+"/download",code=404)
    assert writer(personal_file+"/usages").json()[0]["kind"] == "compass_entry"
    print("ok • team access, unmounted draft isolation, MIME validation, sanitized and deduplicated image")

    owner(path,method="PATCH",body={"revision":1,"background_file_id":fid,
                                    "background_focus_x":0,"background_scrim":"strong"})
    owner(ep,method="PATCH",body={"content":"<p>已移除</p>","revision":1})
    usages = writer(personal_file+"/usages").json()
    assert {u["kind"] for u in usages} == {"compass_history","compass_background"}
    trash = {"action":"trash","revision":2}
    for confirmation in (False, True):
        blocked = writer(personal_file,method="PATCH",body={**trash,"confirm":confirmation},code=409)
        assert blocked.json()["detail"] == "drive_in_use"
    # Model a legacy tombstone so the permanent-deletion guard is exercised too.
    sql(f"UPDATE drive_files SET trashed_at=now(), revision=revision+1 WHERE file_id={fid}")
    purge = {"action":"purge","revision":3,"confirm_name":"poster.png","confirm":True}
    assert writer(personal_file,method="PATCH",body=purge,code=409).json()["detail"] == "drive_in_use"
    owner(path,method="PATCH",body={"background_file_id":0,"revision":2})
    assert writer(personal_file+"/usages").json()[0]["kind"] == "compass_history"
    assert owner(ep+"/revisions/1/restore",body={"expected_revision":2}).json()["image_count"] == 1
    writer(ep,method="PATCH",body={"state":"trashed","revision":3})
    assert writer(personal_file+"/usages").json()[0]["kind"] == "compass_trash"
    writer(ep+"?revision=4",method="DELETE",code=403)
    print("ok • background/entry share one mount, history and trash block Drive purge, role-limited deletion")

    owner(team+"/members/"+login2["username"],method="DELETE",code=204)
    writer(ep,code=403)
    writer(ep+"/revisions/1",code=403)
    writer(image,code=404,**etag)
    view = writer(personal_file+"/usages").json()
    assert view == [{"kind":"compass_trash","restricted":True,"title":"","url":""}]
    owner(ep+"?revision=4",method="DELETE",code=204)
    owner(image,code=404,**etag)
    assert not writer(personal_file+"/usages").json()
    writer(personal_file,method="PATCH",body=purge)
    assert not sql(f"SELECT id FROM compass_media WHERE file_id={fid}")
    owner(team,method="DELETE",code=204)
    owner(path,code=404)
    print("ok • membership revoke before 304, restricted Drive usage, GC releases only last mount")


if __name__ == "__main__":
    with identity["servers"](compass_schema=True) as (go, server):
        accounts = [test["acl"]["register"](server) for _ in range(3)]
        with test["local_server"](accounts[2][0]) as (rust, _):
            checks(go, rust, accounts)
