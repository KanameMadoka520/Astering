"""Exercise restoration of one unmodified .81 personal archive on the lab candidate."""
from datetime import datetime
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from zipfile import ZipFile

from attachment_references import SequentialOld
from identity_contract import login, user
from restore import database, dump, lab, old, restore, verify_lab
from traffic_http import candidate, sql
from versions_contract import Account, PNG, Site, change

PROJECT = 'Portable project audit'
TASK = 'Portable image audit'
EXTERNAL = 'https://other.invalid'
MIGRATE = '/migration/vikunja-file'


def account(base, uid, credentials):
    token, _ = login(base, credentials)
    return Account(uid, credentials['username'], token)


def download(site, password):
    path = '/user/export'
    data = {'password': password}
    site(path + '/request', data)
    deadline = monotonic() + 18
    while not site(path):
        assert monotonic() < deadline, 'Export not published'
        sleep(.1)
    return site.send(path + '/download', data).content


def import_account(site, data):
    site.send(MIGRATE + '/migrate', files={'import': ('archive.zip', data)})
    deadline = monotonic() + 18
    while True:
        status = site(MIGRATE + '/status')
        if status['id'] and not status['finished_at'].startswith('0001'):
            assert not status['error_kind'], status['error_kind']
            return
        assert monotonic() < deadline, 'Import not finished'
        sleep(.1)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        pg = root / 'reference.dump'
        restore(db, pg, dump('reference', pg))
        with old(db, files) as base:
            source_id, source_credentials = user(base)
            target_id, target_credentials = user(base)
            final_id, final_credentials = user(base)
            writer = SequentialOld(base, account(base, source_id, source_credentials), db)
            pid = writer.add('/projects', title=PROJECT, is_favorite=True)
            tid = writer.add(f'/projects/{pid}/tasks', title=TASK)
            task = f'/tasks/{tid}'
            old_file, aid = writer.upload(files, tid)
            original = f'/api/v2{task}/attachments/{aid}'
            marked = f'<img src="#" data-src="{lab["ORIGIN"]}{original}" id="tiptap-image-{tid}-{aid}" alt="Old editor">'
            inline = f'<p>Body</p>{marked}<img src="{original}" alt="Relative"><img src="{EXTERNAL}{original}" alt="External">'
            writer(task, [change('description', inline), change('cover_image_attachment_id', aid),
                          change('is_favorite', True)], method='PATCH')
            assert writer(task)['is_favorite']
            writer(task + '/comments', {'comment': '<p>Comment</p>' + marked}, code=201)
            completed = writer(f'/projects/{pid}/completion', {'completed': True}, code=201)
            assert completed['is_completed'] and writer(f'/projects/{pid}')['is_favorite']
            source_archive = download(writer, source_credentials['password'])
        with ZipFile(BytesIO(source_archive)) as compressed:
            projects = json.loads(compressed.read('data.json'))
            favorites = next(p for p in projects if p['id'] == -1)
            project = next(p for p in projects if p['id'] == pid)
            # .81 exports the favorite task, but the project's own star may
            # be false in the ZIP even when the UI showed it as starred.
            assert project['is_completed']
            assert not favorites.get('tasks')
            [source] = project['tasks']
            assert source['id'] == tid and source['cover_image_attachment_id'] == aid and source['is_favorite']
            assert marked in source['description'] and marked in source['comments'][0]['comment']
            assert compressed.read(f'files/{old_file}') == PNG
        before = int(sql(db, f'SELECT count(*) FROM projects WHERE owner_id={target_id}'))
        with candidate(db, files, SERVICE_PUBLICURL='http://destination.invalid/') as origin:
            target = Site(origin + '/api', account(origin + '/api', target_id, target_credentials))
            import_account(target, source_archive)
            added = int(sql(db, f'SELECT count(*) FROM projects WHERE owner_id={target_id}')) - before
            assert added == sum(project['id'] > 0 for project in projects)
            [new_project, new_task] = map(int, sql(db, f'''SELECT p.id,t.id FROM projects p JOIN tasks t ON t.project_id=p.id
                WHERE p.owner_id={target_id} AND p.title='{PROJECT}' AND t.title='{TASK}' ''').split('|'))
            assert new_project != pid and new_task != tid
            restored_project = target(f'/projects/{new_project}')
            assert restored_project['is_completed']
            assert restored_project['is_favorite'] == project['is_favorite']
            for name in ('created', 'completed_at'):
                assert datetime.fromisoformat(project[name]) == datetime.fromisoformat(restored_project[name]), name
            assert sql(db, f"""SELECT count(*) FROM project_lifecycle_events e JOIN projects p ON p.id=e.project_id
                WHERE p.id={new_project} AND e.kind='completed' AND p.completed_at=e.occurred_at""") == '1'
            restored = f'/tasks/{new_task}'
            item = target(restored)
            [attachment] = item['attachments']
            new_aid = attachment['id']
            assert new_aid != aid and attachment['file']['id'] != old_file
            assert item['cover_image_attachment_id'] == new_aid
            assert target.send(f'{restored}/attachments/{new_aid}').content == PNG
            assert target.send(f'{task}/attachments/{aid}', code=None).status_code in (403, 404)
            link = f'/api/v2{restored}/attachments/{new_aid}'
            [comment] = target(restored + '/comments')['items']
            assert f'src="{link}" alt="Relative"' in item['description']
            assert f'src="{EXTERNAL}{original}" alt="External"' in item['description']
            assert item['is_favorite']
            assert sql(db, f'''SELECT count(*) FROM favorites
                WHERE entity_id={new_task} AND user_id={target_id} AND kind=1''') == '1'
            assert f'data-src="{link}"' in item['description']
            assert f'data-src="{link}"' in comment['comment']
            print('PASS .81 archive import preserves favorites, PNG, cover, rich-text images and account isolation')
            if not project['is_favorite']:
                target(f'/projects/{new_project}', [change('is_favorite', True)], method='PATCH')
            second = download(target, target_credentials['password'])
            with ZipFile(BytesIO(second)) as compressed:
                again = next(p for p in json.loads(compressed.read('data.json')) if p['id'] == new_project)
                assert again['is_favorite'] and again['is_completed']
                assert again['tasks'][0]['is_favorite']
            final = Site(origin + '/api', account(origin + '/api', final_id, final_credentials))
            import_account(final, second)
            final_project, final_task = map(int, sql(db, f'''SELECT p.id,t.id FROM projects p JOIN tasks t ON t.project_id=p.id
                WHERE p.owner_id={final_id} AND p.title='{PROJECT}' AND t.title='{TASK}' ''').split('|'))
            check = final(f'/projects/{final_project}')
            assert check['is_favorite'] and check['is_completed']
            assert datetime.fromisoformat(check['completed_at']) == datetime.fromisoformat(project['completed_at'])
            final_item = final(f'/tasks/{final_task}')
            assert final_item['is_favorite'] and final_item['cover_image_attachment_id'] not in (0, aid, new_aid)
            final_path = f'/tasks/{final_task}/attachments/{final_item["cover_image_attachment_id"]}'
            assert f'data-src="/api/v2{final_path}"' in final_item['description']
            assert final.send(final_path).content == PNG
            print('PASS separate Rust account re-imports both stars, completion time, mapped cover and image')


if __name__ == '__main__':
    main()
