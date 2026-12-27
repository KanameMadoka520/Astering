"""Small import budgets exercised only in a temporary synthetic database."""
from contextlib import contextmanager
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from zipfile import ZipFile, ZIP_DEFLATED

from restore import database, created, dump, restore, verify_lab, old
from roundtrip import clients
from traffic_http import candidate, sql as query


def archive(name="Quota test",files=(),extra=0):
    data={"id":1,"title":name,"tasks":[{"id":2,"title":"Imported task","attachments":[
        {"id":index,"file":{"id":index,"name":f"file-{index}.txt","mime":"text/plain"}}
        for index in range(1,len(files)+1)]}]}
    buf=BytesIO()
    with ZipFile(buf,"w",compression=ZIP_DEFLATED) as z:
        z.writestr("VERSION","v2.7.1-aster.81")
        z.writestr("data.json",json.dumps([data]))
        for index,value in enumerate(files,1):
            z.writestr("files/"+str(index),value)
        if extra:
            z.writestr("filters.json",b"[]" + b" "*extra)
    return buf.getvalue()


def run(db,folder):
    def sql(statement):
        assert db in created
        return query(db,statement)

    @contextmanager
    def settings(**overrides):
        with candidate(db,folder,**{"MIGRATION_"+k:v for k,v in overrides.items()}) as service:
            base=service+"/api"
            call,operator=clients(base,("editor",))
            try:
                def send(kind,data,config=None,code=200):
                    parts={} if config is None else {"config":json.dumps(config)}
                    response=operator.post(base+"/v2/migration/"+kind,data=parts,files={"import":("sample",data)},timeout=12)
                    assert response.status_code==code,(kind,response.status_code)
                    return response.json()
                yield send,call
            finally:
                operator.close()

    def poll(call,kind,success):
        for _ in range(140):
            record=call("/migration/"+kind+"/status")
            if record["id"]>0 and not record["finished_at"].startswith("0001"):
                assert (record["error_kind"]=="")==success
                return record
            time.sleep(.1)
        raise TimeoutError("Import receipt not available")

    before=sql("SELECT count(*) FROM projects")
    csv=b"Title\nOne\nTwo\n"
    columns={"mapping":[{"column_index":0,"attribute":"title"}]}
    path="vikunja-file/migrate"
    with settings(MAXCSVROWS="1",MAXITEMS="2") as (send,call):
        assert send("csv/detect",csv,code=400)["code"]==14006
        assert send("csv/preview",csv,columns,400)["code"]==14006
        send("csv/migrate",csv,columns)
        assert poll(call,"csv",False)["error_kind"]=="detail"
        assert send(path,archive(files=[b"x"]),code=400)["code"]==14018
    with settings(MAXCSVROWS="2",MAXITEMS="2") as (send,call):
        assert send("csv/preview",csv,columns)["total_rows"]==2
        send("csv/migrate",csv,columns)
        assert "maximum" in poll(call,"csv",False)["error_message"]
    assert sql("SELECT count(*) FROM projects")==before
    print("PASS CSV detection, preview and asynchronous row and item limits, no partial projects")

    small=archive(files=[b"one",b"two"])
    with settings(VIKUNJAFILE_MAXFILES="1") as (send,_):
        assert send(path,small,code=400)["code"]==14007
    with settings(VIKUNJAFILE_MAXSIZE="1KB") as (send,_):
        large=archive(extra=4096)
        assert len(large)<1024
        assert send(path,large,code=400)["code"]==14007
    assert sql("SELECT count(*) FROM projects")==before and sql("SELECT count(*) FROM files")=="0"
    print("PASS ZIP file-count and compressed-to-expanded size checks")

    with settings(VIKUNJAFILE_MAXUSERSTORAGE="5B") as (send,_):
        assert send(path,small,code=400)["code"]==14007
    with settings(VIKUNJAFILE_MAXUSERSTORAGE="6B") as (send,call):
        send(path,small)
        assert poll(call,"vikunja-file",True)["error_kind"]==""
        assert send(path,archive(files=[b"a"]),code=400)["code"]==14007
        assert sql("SELECT sum(size) FROM files")=="6"
    print("PASS storage counted by owner across imports, exact boundary accepted")

    # Inject a metadata size change after preflight but before commit.
    sql("""CREATE FUNCTION lab_adjust_import() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN NEW.size=NEW.size+100; RETURN NEW; END $$;
        CREATE TRIGGER lab_adjust_import BEFORE INSERT ON files FOR EACH ROW EXECUTE PROCEDURE lab_adjust_import()""")
    listing=sorted(f.name for f in folder.iterdir())
    try:
        with settings(VIKUNJAFILE_MAXUSERSTORAGE="7B") as (send,call):
            send(path,archive(name="Must roll back",files=[b"q"]))
            assert "storage" in poll(call,"vikunja-file",False)["error_message"]
            assert sql("SELECT sum(size) FROM files")=="6"
            assert sql("SELECT count(*) FROM projects WHERE title='Must roll back'")=="0"
            assert sorted(f.name for f in folder.iterdir())==listing
    finally:
        sql("DROP TRIGGER lab_adjust_import ON files; DROP FUNCTION lab_adjust_import()")
    print("PASS final transaction rechecks quota, aborts metadata and discards staged file")

    uid=int(sql("SELECT id FROM users WHERE username='editor'"))
    sql(f"""INSERT INTO migration_status(user_id,active_user_id,started_at,migrator_name)
           VALUES({uid},{uid},now()-interval '30 seconds','planka')""")
    with settings(CLAIMTIMEOUT="0") as (send,call):
        assert call("/migration/planka/status")["finished_at"].startswith("0001")
        assert send("csv/migrate",csv,columns,412)["code"]==14005
    with settings(CLAIMTIMEOUT="2s") as (send,call):
        assert call("/migration/planka/status")["error_kind"]=="interrupted"
        sql(f"""INSERT INTO migration_status(user_id,active_user_id,started_at,migrator_name,upload_file_id)
           VALUES({uid},{uid},now()-interval '30 seconds','planka',(SELECT min(id) FROM files))""")
        assert call("/migration/planka/status")["finished_at"].startswith("0001")
        assert send("csv/migrate",csv,columns,412)["code"]==14005
        sql(f"UPDATE migration_status SET active_user_id=NULL,finished_at=now(),upload_file_id=NULL WHERE active_user_id={uid}")
    print("PASS timeout disabled, stale claim release and preservation of old uploaded jobs")

    with old(db,folder) as go:
        req,reader=clients(go,("editor",))
        assert req("/migration/vikunja-file/status")["error_kind"]=="detail"
        assert len(req("/projects")["items"])>0
        reader.close()
    print("PASS .81 can read completed and declined receipts")


if __name__=="__main__":
    os.umask(0o077)
    verify_lab()
    with database("a") as db,TemporaryDirectory() as work:
        root=Path(work)
        path=root/"state.pgdump"
        restore(db,path,dump("reference",path))
        files=root/"files"
        files.mkdir()
        run(db,files)
