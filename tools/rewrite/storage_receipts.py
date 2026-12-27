"""Authenticated cleanup across three processes using the same data volume."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import subprocess as sp

from restore import database, drive, dump, new, restore, verify_lab
from storage_objects import apply, preview, selected
from storage_scale import register
from traffic_http import sql, config, BIN


def check(db, files):
    raw = drive['png']()
    previews = files/'previews'
    previews.mkdir(exist_ok=True)
    with new(db,files,enable_registration=True) as host, new(db,files) as second:
        uid,sid=register(host)
        clients=[drive['client'](s,sid) for s in (host,second)]
        other=drive['client'](second,register(host)[1])

        def upload():
            return clients[0]('/drive/files',files={'file':('chart.png',raw,'image/png')}).json()['file_id']

        fid=upload()
        thumb=previews/f'{fid}_sm'
        thumb.write_bytes(b'old')
        ticket=preview(clients[0],selected(fid,1,'clear_previews'))['token']
        assert ticket
        assert apply(other,ticket)['status']=='blocked'
        receipt=apply(clients[0],ticket)
        assert receipt['status']=='completed' and receipt['freed_bytes']==3 and not thumb.exists()
        thumb.write_bytes(b'new preview')
        repeat=apply(clients[1],ticket)
        assert repeat['status']=='already_done' and repeat['freed_bytes']==0, ('duplicate preview removal',repeat['status'],repeat['freed_bytes'])
        assert thumb.read_bytes()==b'new preview'
        print('PASS stale retry on another worker leaves regenerated thumbnail intact',flush=True)

        def race(choice):
            ticket=preview(clients[0],choice)['token']
            assert ticket
            with ThreadPoolExecutor(max_workers=4) as pool:
                results=list(pool.map(lambda client:apply(client,ticket),clients*2))
            states=sorted(result['status'] for result in results)
            assert states==['already_done']*3+['completed'],(choice['action'],states)
            return ticket,sum(result['freed_bytes'] for result in results)

        txid=upload()
        trash,freed=race(selected(txid))
        assert not freed
        purge,freed=race(selected(txid,2,'purge'))
        assert freed==len(raw) and not (files/str(txid)).exists()
        print('PASS one effect, one byte count across two instances and four receipts',flush=True)
    with new(db,files) as host:
        client=drive['client'](host,sid)
        for token in [ticket,trash,purge]:
            result=apply(client,token)
            assert result['status']=='already_done' and not result['freed_bytes']
        assert thumb.read_bytes()==b'new preview' and (files/str(fid)).read_bytes()==raw
        print('PASS restart preserves responses without touching recreated files',flush=True)
        assert sql(db,f"SELECT count(*) FROM astering_cleanup_receipts WHERE user_id={uid} AND completed")== '3'
        # Fail after unlink, at the exact database boundary where the
        # outcome would have been recorded. Leave no chance to retry the
        # unlink if a second process sees the unfinished row.
        sql(db,"""CREATE FUNCTION stop_publication() RETURNS trigger LANGUAGE plpgsql
             AS $$BEGIN RAISE EXCEPTION 'synthetic commit failure'; END$$;
             CREATE TRIGGER reject_cleanup BEFORE UPDATE ON astering_cleanup_receipts
             FOR EACH ROW EXECUTE FUNCTION stop_publication()""")
        # Use a distinct target, even on a clock frozen to one second.
        other_id=client('/drive/files',files={'file':('again.png',raw,'image/png')}).json()['file_id']
        thumb=previews/f'{other_id}_sm'
        thumb.write_bytes(b'old')
        fresh=preview(client,selected(other_id,1,'clear_previews'))['token']
        assert fresh and fresh != ticket
        result=apply(client,fresh)
        assert result['status']=='completed' and not thumb.exists()
        sql(db,"DROP TRIGGER reject_cleanup ON astering_cleanup_receipts; DROP FUNCTION stop_publication()")
        assert sql(db,"SELECT count(*) FROM astering_cleanup_receipts WHERE NOT completed")=='1'
        thumb.write_bytes(b'new preview')
    with new(db,files) as host:
        client=drive['client'](host,sid)
        result=apply(client,fresh)
        assert result['status']=='blocked' and thumb.read_bytes()==b'new preview'
        assert apply(client,ticket)['status']=='already_done'
        txid=client('/drive/files',files={'file':('draft.png',raw,'image/png')}).json()['file_id']
        old=preview(client,selected(txid))['token']
        client(f'/drive/files/{txid}',method='PATCH',body={'action':'edit','name':'new.png','revision':1})
        assert apply(client,old)['status']=='blocked'
        assert sql(db,"SELECT count(*) FROM astering_cleanup_receipts")=='4'
        print('PASS ambiguous claim blocks effects, completed claim retries and stale failure releases slot',flush=True)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work,database('a') as db:
        files=Path(work)/'files'
        files.mkdir()
        archive=Path(work)/'seed'
        restore(db, archive, dump('reference', archive))
        def migrate(action, fail=False):
            result=sp.run([BIN,'migrate',action],env=config(db,files),capture_output=True,timeout=45)
            assert bool(result.returncode)==fail, (action,result.returncode)
        migrate('up')
        migrate('rollback-additions')
        migrate('up')
        check(db,files)
        migrate('rollback-additions',fail=True)
        assert sql(db,"SELECT count(*) FROM astering_cleanup_receipts")=='4'
        sql(db,"UPDATE astering_cleanup_receipts SET expires_at=1")
        migrate('rollback-additions')
        assert sql(db,"SELECT to_regclass('public.astering_cleanup_receipts') IS NULL")=='t'
        print('PASS fresh extension, protected rollback, expiry and downgrade to .81 base',flush=True)


if __name__=='__main__':
    main()
