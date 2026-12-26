"""One isolated large-project smoke test. Not a latency distribution."""
from pathlib import Path
import runpy
import time

import requests

fixtures=runpy.run_path(str(Path(__file__).with_name("interop.py")))
identity,sql,client=fixtures["identity"],fixtures["sql"],fixtures["client"]


def checks(base):
    assert base.startswith("http://127.0.0.1:") and sql("SELECT current_database()")=="identity"
    uid,_,token,_=fixtures["drive"]["acl"]["register"](base)
    owner=client(base,token)
    p=owner("/projects",body={"title":"Version scale test"},code=201).json()["id"]
    path=f"/projects/{p}/versions"
    with requests.Session() as session:
        session.trust_env=False
        session.headers.update({"Authorization":"Bearer "+token,"Origin":identity["ORIGIN"]})
        def run(name,suffix="",body=None):
            start=time.monotonic()
            reply=session.request("GET" if body is None else "POST",base+"/v2"+path+suffix,
                                  json=body,timeout=(4,240),allow_redirects=False)
            elapsed=time.monotonic()-start
            print(f"{name}: {reply.status_code} {elapsed:.3f}s · {len(reply.content)} B")
            assert reply.status_code==200,reply.json().get("detail")
            return reply.json()
        try:
            sql(f"""INSERT INTO tasks(project_id,title,description,created,updated,created_by_id,index,uid)
                 SELECT {p},'卡片 '||i,'<p>Daily note &amp; 工作记录</p>',now(),now(),{uid},i,'lab-'||i FROM generate_series(1,10000) AS i;
                INSERT INTO task_positions(task_id,project_view_id,position)
                 SELECT t.id,v.id,t.index*65536.0 FROM project_views v JOIN tasks t USING(project_id) WHERE t.project_id={p};
                INSERT INTO task_buckets(task_id,project_view_id,bucket_id)
                 SELECT t.id,v.id,v.default_bucket_id FROM project_views v JOIN tasks t USING(project_id)
                 WHERE t.project_id={p} AND v.view_kind=3;""")
            first=run("first save",body=fixtures["save"]("10k tasks"))
            assert first["task_count"]==10000
            print(f"uncompressed {first['content_bytes']} B · new objects {first['new_object_bytes']} B")
            v="/"+str(first["id"])
            index=run("index",v+"/entities?per_page=24")
            assert index["total"]==50008,index["total"]
            repeat=run("second identical save",body=fixtures["save"]("10k tasks again"))
            assert repeat["content_hash"]==first["content_hash"] and repeat["new_object_bytes"]==0
            sql(f"UPDATE tasks SET title='Edited' WHERE project_id={p} AND index=42")
            delta=run("incremental save",body=fixtures["save"]("One change"))
            assert 0<delta["new_object_bytes"]<1024,delta["new_object_bytes"]
            print(f"new object bytes after edit {delta['new_object_bytes']}")
            preview=run("preview",v+"/preview")
            assert preview["changes"]["total"]==1 and preview["can_restore"]
            task=preview["changes"]["items"][0]["entity_id"]
            index=run("point query",v+"/entities/task/"+task)
            assert index["current_content"]["title"]=="Edited"
            receipt=run("restore",v+"/restore",fixtures["restore"](preview))
            assert receipt["verified"] and len(receipt["changed_task_ids"])==10000
            assert receipt["current_hash"]==first["content_hash"]
            assert sql(f"SELECT title FROM tasks WHERE project_id={p} AND index=42")=="卡片 42"
            print("ok • 10,000 tasks + 40,000 placements, delta storage and complete atomic restore")
        finally:
            # Release the bulk fixture only. Leave its empty synthetic shell
            # like all other identity-lab HTTP tests to avoid deleting users.
            assert sql(f"SELECT owner_id FROM projects WHERE id={p}")==str(uid)
            sql(f"""BEGIN;
                DELETE FROM project_version_entities WHERE version_id IN(SELECT id FROM project_versions WHERE project_id={p});
                DELETE FROM project_version_task_refs WHERE project_id={p};
                DELETE FROM project_version_file_refs WHERE project_id={p};
                DELETE FROM project_versions WHERE project_id={p};
                DELETE FROM project_version_objects WHERE project_id={p};
                DELETE FROM task_buckets WHERE task_id IN (SELECT id FROM tasks WHERE project_id={p});
                DELETE FROM task_positions WHERE task_id IN (SELECT id FROM tasks WHERE project_id={p});
                DELETE FROM tasks WHERE project_id={p};
                COMMIT;""")


if __name__=="__main__":
    with identity["servers"]() as (go,base):
        checks(base)
