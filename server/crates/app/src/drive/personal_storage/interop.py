"""Private, synthetic-only integration checks. Run with tools/rewrite/lab run."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
import os
import uuid

drive = runpy.run_path(str(Path(__file__).resolve().parents[1] / "interop.py"))
identity = drive["identity"]
sql = drive["sql"]
storage = "/user/storage"
files = storage + "/files"
chats = storage + "/conversations"
review = storage + "/cleanup/preview"
execute = storage + "/cleanup/execute"


def selected(fid, revision=1, action="trash", kind="file"):
    return dict(id=str(fid), revision=str(revision), action=action, kind=kind)


def preview(client, item):
    resp = client(review, body={"items": [item]})
    assert "no-store" in resp.headers["Cache-Control"]
    assert resp.json()["$schema"].endswith("/StoragePreview.json")
    return resp.json()["items"][0]


def apply(client, token):
    resp = client(execute, body={"confirm":True, "tokens":[token]})
    assert "no-store" in resp.headers["Cache-Control"]
    assert resp.json()["$schema"].endswith("/StorageExecute.json")
    return resp.json()["items"][0]


def compatible(old, new, path):
    a,b = (identity["normalized"](client(path)) for client in (old,new))
    for obj in [a,b]:
        obj.pop("as_of",None)
        for file in obj.get("items",[]):
            # Originals deliberately stay in different temporary filesystems.
            file.pop("storage_complete",None)
    assert a == b, f"{path} differs from .81"
    return b


def copy_old_record(go, uid, chat, target):
    # Copy one synthetic ciphertext only from the same temporary .81 instance
    # returned by identity.servers(), which verifies the internal network.
    ids = identity["output"]("docker","ps","-q","--filter","label=com.docker.compose.project=astering3-lab",
                             "--filter","label=com.docker.compose.service=baseline",
                             "--filter","label=com.docker.compose.oneoff=True").split()
    box, = [cid for cid in ids if f"http://{identity['address'](cid)}:3456/api" == go]
    assert int(uid)>0 and str(uuid.UUID(chat))==chat
    # docker cp does not expose tmpfs contents in this lab. The PID belongs
    # to the freshly selected, isolated, one-off .81 container; pin its tmpfs
    # directory before opening only the generated account/UUID pair.
    pid=int(identity["output"]("docker","inspect","-f","{{.State.Pid}}",box))
    assert pid>1
    with os.fdopen(os.open(f"/proc/{pid}/root/tmp/files/.tcymc-ai/conversations/{uid}/{chat}.enc",
                           os.O_RDONLY | os.O_NOFOLLOW),"rb") as source:
        assert identity["address"](box) in go
        data=source.read(1_048_576)
        assert len(data)<1_048_576 and data
        target.write_bytes(data)



def checks(go,base,root,accounts):
    (uid,login,token,_),(admin_id,_,admin_token,_) = accounts
    client=drive["client"]
    old,owner,admin = client(go,token),client(base,token),client(base,admin_token)
    for endpoint in [storage,files,chats,review,execute]:
        client(base,None)(endpoint,code=401,body={} if endpoint in [review,execute] else None)
    for path in [storage,files,chats]:
        compatible(old,owner,path)
        assert "no-store" in owner(path).headers["Cache-Control"]
    for path in [files+"?page=0",files+"?per_page=101",files+"?sort_by=id",files+"?category=bad",
                 chats+"?scope=trash",chats+"?running=paused",chats+"?page=1000001"]:
        owner(path,code=422)
    owner(review,body={"items":[]},code=422)
    owner(review,body={"items":[selected(1)]*2},code=400)
    owner(review,body={"items":[selected(n) for n in range(1,52)]},code=422)
    owner(execute,body={"tokens":["x"],"confirm":False},code=400)
    assert preview(owner,selected("../1"))["reason"]=="invalid_selection"
    print("ok • active SID required, .81 empty contracts, query bounds, duplicate and unconfirmed selections")

    data=drive["png"]()
    poster=owner("/drive/files",files={"file":("poster.png",data)}).json()["file_id"]
    text=owner("/drive/files",files={"file":("计划.md",b"notes")}).json()["file_id"]
    owner("/notes",body={"title":"未计入文件","content":"记录🎪"},code=201)
    stats=compatible(old,owner,storage)
    assert stats["note_count"]==1 and stats["note_text_bytes"]==len("未计入文件记录🎪".encode())
    assert stats["total_bytes"]==len(data)+5 and stats["drive_file_count"]==2
    for query in ["","?category=images","?category=documents","?scope=active&order_by=asc&sort_by=name",
                  "?category=other","?q=POSTER","?per_page=1&page=2"]:
        compatible(old,owner,files+query)
    foreign=preview(admin,selected(poster))
    assert foreign["reason"]=="missing_or_forbidden" and not foreign["token"] and not foreign["name"]
    assert not admin(storage).json()["file_count"] and not admin(files).json()["items"]
    assert preview(owner,selected(text,1,"purge"))["reason"]=="must_trash_first"
    print("ok • .81 accounting, search and MIME filters, logical UTF-8 notes, administrator isolation")

    cache=root/"previews"
    cache.mkdir(exist_ok=True)
    (cache/f"{poster}_sm").write_bytes(b"small")
    (cache/f"{poster}_xl").write_bytes(b"large!")
    (cache/f"{text}_md").write_bytes(b"text")
    (cache/f"{poster}_sm.extra").write_bytes(b"ignore")
    (cache/f"00{poster}_lg").write_bytes(b"ignore")
    page=owner(files+"?category=previews&sort_by=preview_bytes&per_page=1&page=2").json()
    assert page["total"]==2 and page["items"][0]["file_id"]==text
    page=owner(files+"?sort_by=preview_bytes&order_by=desc").json()
    assert page["items"][0]["preview_bytes"]==11 and page["items"][0]["usage_count"]==-1
    assert owner(storage).json()["preview_bytes"]==15
    value=preview(owner,selected(poster,1,"clear_previews"))
    assert value["expected_freed_bytes"]==11
    result=apply(owner,value["token"])
    assert result["freed_bytes"]==11 and result["status"]=="completed"
    assert apply(owner,value["token"])["status"]=="already_done"
    assert (root/str(poster)).read_bytes()==data and (cache/f"{poster}_sm.extra").is_file()
    assert owner(storage).json()["preview_bytes"]==4
    print("ok • filtered global preview sorting, removal receipts and canonical local files")

    value=preview(owner,selected(poster))["token"]
    other_token,_=identity["pair"](identity["call"](base,"/v2/login",data=login))
    for who,signed in [(admin,value),(client(base,other_token),value),(owner,value+"x")]:
        result=apply(who,signed)
        assert result["reason"]=="preview_expired" and not result["id"]
    project=owner("/projects",body={"title":"计划"},code=201).json()["id"]
    task=owner(f"/projects/{project}/tasks",body={"title":"待审附件"},code=201).json()["id"]
    owner(f"/drive/files/{poster}/attach",body={"revision":1,"task_id":task})
    assert apply(owner,value)["reason"]=="changed"
    used=preview(owner,selected(poster,2))
    assert used["reason"]=="in_use" and used["usages"][0]["url"]==f"/tasks/{task}" and not used["token"]
    print("ok • signatures bound to SID and owner, stale revisions and newly attached originals blocked")

    for source,target in [(old,owner),(owner,old)]:
        n=owner("/drive/files",files={"file":("compatible & 清点.txt",b"42")}).json()["file_id"]
        old_token=preview(source,selected(n))["token"]
        assert apply(target,old_token)["status"]=="completed"
    item=preview(owner,selected(text))
    assert item["expected_freed_bytes"]==0
    assert apply(owner,item["token"])["freed_bytes"]==0
    stats=owner(storage).json()
    assert stats["trash_count"]==3 and stats["trash_bytes"]==9
    assert sum(c["bytes"] for c in stats["categories"])==stats["total_bytes"]
    ticket=preview(owner,selected(text,2,"purge"))
    assert ticket["expected_freed_bytes"]==9
    with ThreadPoolExecutor(max_workers=4) as pool:
        results=list(pool.map(lambda _:apply(owner,ticket["token"]),range(4)))
    assert sorted(r["status"] for r in results)==["already_done"]*3+["completed"]
    assert sum(r["freed_bytes"] for r in results)==9
    assert not (root/str(text)).exists() and not (cache/f"{text}_md").exists()
    assert (root/str(poster)).exists()
    print("ok • signed .81 ⇄ Rust cleanup, trash frees zero and concurrent purge receipts count once")

    unsafe=owner("/drive/files",files={"file":("retry.txt",b"retain")}).json()["file_id"]
    owner(f"/drive/files/{unsafe}",method="PATCH",body={"revision":1,"action":"trash"})
    receipt=preview(owner,selected(unsafe,2,"purge"))["token"]
    link=cache/f"{unsafe}_md"
    link.symlink_to(root/str(poster))
    assert not owner(storage).json()["complete"]
    failed=apply(owner,receipt)
    assert failed["status"]=="failed" and failed["reason"]=="purge_retry" and not failed["bytes_complete"]
    assert (root/str(poster)).read_bytes()==data
    link.unlink()
    assert apply(owner,receipt)["freed_bytes"]==6
    assert (root/str(poster)).read_bytes()==data
    print("ok • unsafe previews rejected, durable tombstones retry safely without touching other data")

    protected=owner("/drive/files",files={"file":("protected.txt",b"never")}).json()["file_id"]
    assert sql(f"DELETE FROM drive_files WHERE file_id={protected} AND owner_id={uid} RETURNING file_id")==str(protected)
    unlisted=owner(files+"?q=protected").json()["items"][0]
    assert not unlisted["can_trash"] and not unlisted["can_purge"] and not unlisted["url"]
    assert preview(owner,selected(protected,0))["reason"]=="protected_original"
    thumb=cache/f"{protected}_sm"
    thumb.write_bytes(b"old")
    receipt=preview(owner,selected(protected,0,"clear_previews"))["token"]
    assert apply(owner,receipt)["freed_bytes"]==3 and not thumb.exists()
    assert (root/str(protected)).read_bytes()==b"never"
    transfer=owner("/drive/files",files={"file":("transfer.txt",b"private")}).json()["file_id"]
    receipt=preview(owner,selected(transfer))["token"]
    assert sql(f"UPDATE drive_files SET owner_id={admin_id} WHERE file_id={transfer} AND owner_id={uid} RETURNING file_id")==str(transfer)
    assert apply(owner,receipt)["reason"]=="missing_or_forbidden"
    assert not owner(files+"?q=transfer").json()["total"]
    assert admin(files+"?q=transfer").json()["total"]==1
    print("ok • protected non-Drive files, preview-only cleanup, transfer removes old access")

    chat_dir=root/".tcymc-ai"/"conversations"/str(uid)
    chat_dir.mkdir(exist_ok=True,parents=True)
    prior=old("/ai/conversations",body={"title":"移交的私密记录"},code=201).json()["id"]
    old(f"/ai/conversations/{prior}/stop",method="POST",code=201)
    copy_old_record(go,uid,prior,chat_dir/f"{prior}.enc")
    owner(f"/ai/conversations/{prior}/stop",method="POST",code=201)
    admin(f"/ai/conversations/{prior}/stop",method="POST",code=404)
    chat=compatible(old,owner,chats)["items"][0]
    assert chat["id"]==prior and not chat["running"]
    assert compatible(old,owner,storage)["conversation_count"]==1
    selected_chat=selected(prior,chat["revision"],"delete","conversation")
    chat_ticket=preview(old,selected_chat)["token"]
    assert not admin(chats).json()["total"]
    assert preview(admin,selected_chat)["reason"]=="missing_or_forbidden"
    assert apply(owner,chat_ticket)["freed_bytes"]==chat["bytes"]
    assert not (chat_dir/f"{prior}.enc").exists()
    print("ok • .81 ciphertext metadata, revision and cleanup confirmation accepted by Rust")

    new=owner("/ai/conversations",body={"title":"QA report"},code=201).json()["id"]
    path=f"/ai/conversations/{new}"
    owner(path+"/title",body={"title":"QA report updated"},code=201)
    chat=owner(chats+"?q=qa&scope=active&sort_by=title&running=idle").json()["items"][0]
    assert "turns" not in chat and "prompt" not in chat
    value=preview(owner,selected(new,chat["revision"],"delete","conversation"))
    owner(path+"/attachments/from-drive",body={"file_id":poster},code=201)
    assert apply(owner,value["token"])["reason"]=="changed"
    assert sql(f"SELECT count(*) FROM drive_chat_refs WHERE owner_id={uid} AND file_id={poster}")=="1"
    stats=owner(storage).json()
    assert stats["conversation_bytes"]>0
    assert stats["total_bytes"]==stats["original_file_bytes"]+stats["conversation_bytes"]
    assert not preview(owner,selected(poster,3))["allowed"]
    owner(path+"/organization",body={"archived":True},code=201)
    assert not owner(chats+"?scope=active").json()["total"]
    chat=owner(chats+"?scope=archived").json()["items"][0]
    assert chat["shared_attachments"] and chat["attachment_count"]==1 and chat["archived"]
    ticket=preview(owner,selected(new,chat["revision"],"delete","conversation"))["token"]
    mixed=owner(execute,body={"tokens":[ticket,"expired",ticket],"confirm":True}).json()
    assert mixed["completed"]==2 and mixed["failed"]==1 and mixed["freed_bytes"]==chat["bytes"]
    assert sql(f"SELECT count(*) FROM drive_chat_refs WHERE owner_id={uid} AND file_id={poster}")=="0"
    assert (root/str(poster)).read_bytes()==data
    assert owner(f"/drive/files/{poster}/usages").json()[0]["kind"]=="attachment"
    print("ok • changed chat blocked, mixed batch, archived drafts, task and Drive retained after chat cleanup")

    (chat_dir/("{}.enc".format(uuid.uuid4()))).write_bytes(b"unreadable")
    (chat_dir/"attachments").mkdir(exist_ok=True)
    (chat_dir/"attachments"/("ab"*32+".enc")).write_bytes(b"legacy")
    (chat_dir/".mcp-settings").write_bytes(b"sensitive")
    (chat_dir/".automations.enc").write_bytes(b"events")
    (root/".tcymc-ai"/f"{uid}.enc").write_bytes(b"settings")
    page=owner(chats).json()
    assert not page["complete"] and page["unreadable_count"]==1 and not page["items"]
    stats=owner(storage).json()
    assert stats["conversation_bytes"]==10 and stats["independent_attachment_bytes"]==6
    assert stats["settings_bytes"]==17 and stats["automation_bytes"]==6
    assert sum(c["bytes"] for c in stats["categories"])==stats["total_bytes"]
    assert not admin(storage).json()["conversation_bytes"]
    print("ok • private metadata measured independently, unreadable records never reclaimable")


if __name__=="__main__":
    with identity["servers"](compass_schema=True) as (go,server):
        accounts=[drive["acl"]["register"](server) for _ in range(2)]
        with drive["local_server"](accounts[1][0]) as (rust,root):
            checks(go,rust,root,accounts)
