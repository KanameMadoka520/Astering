"""Actual simultaneous Drive reference reconciliation and conversation write."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory

from attachment_contention import wait_for_pair
from drive_chat_pins import identifier, UNKNOWN
from objects_conversations import DRIVE, attach, create
from repair_http import sql
from archive_http import cli
from restore import database, dump, new, old, psql, restore, session, verify_lab

verify_lab()
with database('a') as db, TemporaryDirectory(prefix='astering-chat-pin-process-race-') as temporary:
    root = Path(temporary)
    files = root / 'files'
    files.mkdir()
    snapshot = root / 'snapshot'
    restore(db, snapshot, dump('reference', snapshot))
    uid = int(sql(db, "SELECT id FROM users WHERE username='mapper'"))
    payload = b'Both processes must preserve this original.\n'
    with old(db, files) as base:
        owner = session(base, 'mapper')
        chat = create(owner, 'Concurrent attachment')
        file_id = owner(DRIVE, files={'file': ('new.txt', payload, 'text/plain')}).json()['file_id']
    sql(db, f"INSERT INTO drive_chat_refs(owner_id,conversation_id,file_id,created) VALUES({uid},'{identifier(chat)}',{file_id},now())")
    usages = f'{DRIVE}/{file_id}/usages'
    cli(db, files, "migrate", "up")
    with new(db, files) as writer, new(db, files) as observer, ThreadPoolExecutor(max_workers=2) as pool:
        start = session(writer, 'mapper')
        read = session(observer, 'mapper')
        with sp.Popen([*psql, db], stdin=sp.PIPE, stdout=sp.PIPE, text=True) as pg:
            try:
                pg.stdin.write(f"""BEGIN;
                    SET LOCAL idle_in_transaction_session_timeout='12s';
                    SELECT pg_backend_pid() FROM drive_files WHERE file_id={file_id} FOR UPDATE;
                """)
                pg.stdin.flush()
                pid = int(pg.stdout.readline())
                jobs = [pool.submit(attach, start, chat, file_id), pool.submit(read, usages)]
                wait_for_pair(db, pid, jobs)
                folder = files / '.tcymc-ai' / 'conversations' / str(uid)
                assert any(folder.glob('.conversation-*'))
            finally:
                pg.stdin.close()
                assert pg.wait(timeout=10) == 0
        linked, during = [future.result(timeout=12) for future in jobs]
        expected = [{'kind': 'chat_draft', 'title': 'Concurrent attachment',
                     'url': f'/ai?chat={identifier(chat)}', 'restricted': False}]
        assert during.json() in (UNKNOWN, expected), during.json()
        assert linked['drive_file_id'] == file_id
        assert read(usages).json() == expected
        assert read(f'{chat}/attachments/{linked["id"]}').content == payload
        assert sql(db, f'SELECT count(*) FROM drive_chat_refs WHERE owner_id={uid} AND file_id={file_id}') == '1'
        print('PASS two service processes both waited for the same Drive row; attachment publication and usage retained one exact pin and original')
