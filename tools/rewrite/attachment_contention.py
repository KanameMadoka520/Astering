"""Race comments and uploads across two Rust processes on a disposable .81 copy."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
from itertools import product
import json
import os
from pathlib import Path
import struct
import subprocess as sp
from tempfile import TemporaryDirectory
from threading import Barrier
import time
import zlib

from restore import created, database, drive, dump, new, old, out, psql, restore, session, verify_lab

WRITERS = ('mapper', 'editor')


def sql(db, query):
    assert db in created
    return out(*psql, db, '-c', query)


@contextmanager
def hold_project(db, project):
    """Prove both HTTP writers overlap before letting either commit."""
    assert db in created and type(project) is int and project > 0
    with sp.Popen([*psql, db], stdin=sp.PIPE, stdout=sp.PIPE, text=True) as pg:
        try:
            pg.stdin.write(f"""BEGIN;
                SET LOCAL statement_timeout='5s';
                SET LOCAL idle_in_transaction_session_timeout='12s';
                SELECT coalesce((SELECT pg_backend_pid() FROM projects
                                 WHERE id={project} FOR UPDATE),0);
            """)
            pg.stdin.flush()
            pid = int(pg.stdout.readline())
            assert pid > 0
            yield pid
        finally:
            # Closing the connection releases the lock even after a failed check.
            pg.stdin.close()
            assert pg.wait(timeout=10) == 0


def wait_for_pair(db, pid, jobs):
    # The second writer may wait on the first, which waits on our row lock.
    # Limit the wait graph to this run's new database.
    query = f"""WITH RECURSIVE blocked(pid) AS (
        SELECT {pid} UNION
        SELECT s.pid FROM pg_stat_activity s JOIN blocked b
          ON b.pid=ANY(pg_blocking_pids(s.pid))
        WHERE s.datname=current_database() AND s.wait_event_type='Lock'
    ) SELECT count(*)-1 FROM blocked"""
    deadline = time.monotonic() + 6
    while int(sql(db, query)) < 2:
        for future in jobs:
            if future.done():
                future.result()
                raise AssertionError('writer returned before project gate')
        assert time.monotonic() < deadline, 'did not observe two blocked writers'
        time.sleep(.025)


def png(number):
    # Distinct valid PNGs let the test detect swapped files as well as truncation.
    original = drive['png']()
    text = b'tEXtCase\0' + str(number).encode('ascii')
    chunk = struct.pack('>I', len(text)-4) + text + struct.pack('>I', zlib.crc32(text))
    return original[:-12] + chunk + original[-12:]


@dataclass(frozen=True)
class Pair:
    comment_task: int
    upload_task: int
    author: int
    uploader: int
    comment_id: int
    comment: str
    attachment_id: int
    file_id: int
    filename: str
    payload: bytes


def race(db, pool, project, comment_task, upload_task, author, uploader, number, block):
    ready = Barrier(2)
    text = f'记录 {number} · field note'
    filename = f'survey-{number}.png'
    data = png(number)
    post, author_id = author
    send, uploader_id = uploader

    def comment():
        ready.wait(timeout=8)
        return post(f'/tasks/{comment_task}/comments', body={'comment': text}, code=201).json()

    def upload():
        ready.wait(timeout=8)
        result = send(f'/tasks/{upload_task}/attachments',
                      files={'files': (filename, data, 'image/png')}, code=201).json()
        assert not result.get('errors')
        attachment, = result['success']
        return attachment

    with hold_project(db, project) if block else nullcontext() as pid:
        jobs = [pool.submit(call) for call in (comment, upload)]
        if block:
            wait_for_pair(db, pid, jobs)
    note, attachment = [job.result() for job in jobs]
    assert note['comment'] == text and note['author']['id'] == author_id
    assert (attachment['task_id'], attachment['created_by']['id']) == (upload_task, uploader_id)
    file = attachment['file']
    assert file['name'] == filename and file['size'] == len(data)
    return Pair(comment_task, upload_task, author_id, uploader_id, note['id'], text,
                attachment['id'], file['id'], filename, data)


def forbidden(client, path, *, post=False, upload=False):
    data = {'files': ('denied.png', png(0), 'image/png')} if upload else None
    response = client(path, body={'comment': 'denied'} if post else None, files=data, code=None)
    assert response.status_code in (403, 404), ('denied', response.status_code)


def permissions(client, pair, *, readable=False):
    article = f'/tasks/{pair.comment_task}/comments'
    links = f'/tasks/{pair.upload_task}/attachments'
    forbidden(client, article, post=True)
    forbidden(client, links, upload=True)
    if not readable:
        forbidden(client, article)
        forbidden(client, links)
        forbidden(client, links+'/'+str(pair.attachment_id))


def readback(client, tasks, pairs):
    for task in tasks:
        root = f'/tasks/{task}'
        notes = client(root+'/comments?per_page=100').json()['items']
        links = client(root+'/attachments?per_page=100').json()['items']
        assert sorted((c['id'], c['author']['id'], c['comment']) for c in notes) == sorted(
            (p.comment_id, p.author, p.comment) for p in pairs if p.comment_task == task)
        assert sorted((a['id'], a['task_id'], a['created_by']['id'], a['file']['id'],
                       a['file']['name'], a['file']['size']) for a in links) == sorted(
            (p.attachment_id, p.upload_task, p.uploader, p.file_id, p.filename, len(p.payload))
            for p in pairs if p.upload_task == task)
    for p in pairs:
        assert client(f'/tasks/{p.upload_task}/attachments/{p.attachment_id}').content == p.payload


def verify(db, files, tasks, pairs):
    assert all(type(t) is int and t > 0 for t in tasks)
    assert len(pairs) == len({p.attachment_id for p in pairs}) == len({p.file_id for p in pairs}) == 32
    assert len({p.comment_id for p in pairs}) == len({p.payload for p in pairs}) == 32
    assert {int(f.name) for f in files.iterdir() if f.name.isdecimal()} == {p.file_id for p in pairs}
    for p in pairs:
        assert (files/str(p.file_id)).read_bytes() == p.payload
    ids = ','.join(map(str, tasks))
    notes = sql(db, f"""SELECT json_build_array(id,task_id,author_id,comment)
                         FROM task_comments WHERE task_id IN ({ids})""")
    links = sql(db, f"""SELECT json_build_array(a.id,a.task_id,a.created_by_id,f.id,
                                                f.created_by_id,f.name,f.size,d.owner_id)
                         FROM task_attachments a JOIN files f ON f.id=a.file_id
                         JOIN drive_files d ON d.file_id=f.id WHERE a.task_id IN ({ids})""")
    assert sorted(map(json.loads, notes.splitlines())) == sorted(
        [p.comment_id, p.comment_task, p.author, p.comment] for p in pairs)
    assert sorted(map(json.loads, links.splitlines())) == sorted(
        [p.attachment_id, p.upload_task, p.uploader, p.file_id, p.uploader, p.filename, len(p.payload), p.uploader]
        for p in pairs)
    counts = sql(db, f"""SELECT (SELECT count(*) FROM files), (SELECT count(*) FROM drive_files),
               (SELECT count(*) FROM task_attachments WHERE task_id IN ({ids})),
               (SELECT deadlocks FROM pg_stat_database WHERE datname=current_database())""")
    assert counts == '32|32|32|0', counts


def exercise(db, files, left, right, pool):
    assert left != right
    nodes = []
    for base in (left, right):
        writers = {}
        for username in WRITERS:
            client = session(base, username)
            writers[username] = client, client('/user').json()['id']
        nodes.append(writers)
    owner = nodes[0]['mapper'][0]
    project = owner('/projects', body={'title': '采集点交接'}, code=201).json()['id']
    root = f'/projects/{project}'
    for name, level in [('reader', 0), ('editor', 1)]:
        owner(root+'/users', body={'username': name, 'permission': level}, code=201)
    tasks = [owner(root+'/tasks', body={'title': title}, code=201).json()['id']
             for title in ('北岸', '南岸')]
    pairs = []
    for comment_task, upload_task, author, uploader, side in product(tasks, tasks, WRITERS, WRITERS, (0, 1)):
        block = side == 0 and comment_task == tasks[0]
        pairs.append(race(db, pool, project, comment_task, upload_task, nodes[side][author],
                          nodes[1-side][uploader], len(pairs)+1, block))
    print('PASS 32 pairs across two Rust processes, 16 same-task, 16 sibling-task, 8 observed waits')
    for base in (left, right):
        reader = session(base, 'reader')
        readback(reader, tasks, pairs)
        permissions(reader, pairs[0], readable=True)
        permissions(session(base, 'visitor'), pairs[0])
        wrong = f'/tasks/{tasks[1]}/attachments/{pairs[0].attachment_id}'
        reader(wrong, code=404)
        forbidden(reader, f'/drive/files/{pairs[0].file_id}/download')
    owner(root+'/users/editor', method='DELETE', code=204)
    for writers in nodes:
        editor, editor_id = writers['editor']
        own = next(p for p in pairs if p.uploader == editor_id)
        permissions(editor, own)
        # Losing task access does not transfer ownership of a personal original.
        path = f'/drive/files/{own.file_id}/download'
        assert editor(path).content == own.payload
        forbidden(writers['mapper'][0], path)
    print('PASS both readers, read-only and foreign denials, task binding, Drive scope and warm revocation')
    return tasks, pairs


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        restore(db, root/'dump', dump('reference', root/'dump'))
        with new(db, files) as left, new(db, files) as right, ThreadPoolExecutor(max_workers=2) as pool:
            tasks, pairs = exercise(db, files, left, right, pool)
        verify(db, files, tasks, pairs)
        with old(db, files) as base:
            readback(session(base, 'reader'), tasks, pairs)
        verify(db, files, tasks, pairs)
        print('PASS SQL, 32 comments, 32 attachments, Drive owners, byte-exact originals, .81 reread, 0 deadlocks')


if __name__ == '__main__':
    main()
