"""Private archive CLI with legacy and native payloads. Never print data or env."""
from hashlib import sha256
import json
import os
from contextlib import ExitStack
from pathlib import Path
import tempfile
from struct import pack
from zlib import compress, crc32
import zipfile
import subprocess as sp
from restore import (candidate_binary,verify_lab,database,dump,old,restore,write,check,new,compose,
                     manifest,psql,out,created,session)


def cli(db,files,*args,fail=False):
    assert db in created
    env={"DATABASE_URL":f"postgres://lab:{os.environ['LAB_PASSWORD']}@{os.environ['LAB_PG']}:5432/{db}",
         "ASTERING_SERVICE_SECRET":os.environ["LAB_SECRET"],
         "ASTERING_SERVICE_PUBLICURL":"http://127.0.0.1:13456/","ASTERING_FILES_BASEPATH":str(files)}
    r=sp.run([candidate_binary(),*args],env=env,capture_output=True,text=True,timeout=140)
    for s in [os.environ['LAB_PASSWORD'],os.environ['LAB_SECRET'],os.environ['LAB_LOGIN']]:
        assert s not in r.stdout+r.stderr
    assert (r.returncode!=0)==fail,(args[0],r.returncode,(r.stdout+r.stderr)[-230:])


def baseline(db,files,box):
    box.mkdir()
    os.chown(box,1000,1000)
    args=[*compose,'run','--rm','--pull','never','--no-deps','-v',str(files)+':/store','-v',str(box)+':/backup',
          '-e','ASTERING_FILES_BASEPATH=/store','-e','ASTERING_DATABASE_DATABASE='+db,'baseline','dump','--path','/backup']
    sp.run(args,stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=140,check=True)
    name=next(box.glob("*.zip"))
    with zipfile.ZipFile(name) as z:
        assert len([n for n in z.namelist() if n.startswith('database/')])==68
        assert '.env' in z.namelist()
        print('Legacy image',z.read('VERSION').decode()[:36],flush=True)
    return name


def install(db,root,name,fail=False,dry=False):
    options=['--dry-run'] if dry else []
    cli(db,root,'restore',str(name),'--preserve-config',*options,fail=fail)
    if not fail and not dry:
        assert root.stat().st_mode & 0o777 == 0o700
        assert out(*psql, db, '-c', """SELECT count(DISTINCT tablename) FROM pg_stats
            WHERE schemaname='public' AND tablename IN ('tasks','task_positions','task_relations')""") == '3'
    if fail or dry:
        assert not root.exists()
        assert out(*psql,db,'-c',"SELECT to_regclass('public.migration') IS NULL")=='t'


def receipts(db):
    # Nonempty ledger data is essential. An empty table missing from the
    # archive would not otherwise detect loss of retry protection.
    assert db in created
    out(*psql, db, '-c', """
        INSERT INTO astering_cleanup_receipts(digest, user_id, expires_at, completed)
        SELECT decode(repeat('1a',32),'hex'), min(id), 20, true FROM users;
        INSERT INTO astering_note_creations(owner_id, request_id, expires_at)
        SELECT min(id), '643a36c7-ec91-4ea6-81a2-42f96549bde0', to_timestamp(20) FROM users;
        INSERT INTO astering_compass_creations(owner_id, request_id, expires_at)
        SELECT min(id), 'cadb85ad-aa9c-45ab-8c26-d0259abf2e43', to_timestamp(20) FROM users;
        INSERT INTO astering_task_creations(actor_id,request_id,project_id,submission,expires_at)
        SELECT min(id),'13addc76-6035-4333-a45c-9a7f9535844e',1,decode(repeat('bd',32),'hex'),to_timestamp(20) FROM users;
    """)


def compass_audience(db):
    assert db in created
    out(*psql, db, '-c', """
        WITH creator AS (SELECT min(id) AS id FROM users),
        team AS (
            INSERT INTO teams(name,created_by_id)
            SELECT 'Archive audience fixture',id FROM creator RETURNING id,created_by_id
        ), space AS (
            INSERT INTO compass_spaces(owner_id,team_id,title,theme,revision,created,updated)
            SELECT created_by_id,id,'Archive audience fixture','aurora',1,now(),now() FROM team
            RETURNING id,owner_id
        ), entry AS (
            INSERT INTO compass_entries(space_id,kind,title,theme,state,revision,created,updated,
                created_by_id,updated_by_id,content_bytes)
            SELECT id,'note','Archive audience fixture','inherit','active',1,now(),now(),owner_id,owner_id,0 FROM space
            RETURNING id
        )
        INSERT INTO astering_compass_audiences(entry_id,audience)
        SELECT id,'{"member_ids":[],"team_ids":[]}'::jsonb FROM entry;
    """)


WELLNESS_TABLES = ('entries', 'photos', 'settings', 'shares', 'comments')
WELLNESS_SEQUENCES = ('entries_id_seq', 'comments_id_seq')
REST_TABLES = ('sleep', 'reviews', 'operations')
REST_SEQUENCES = ('sleep_id_seq', 'reviews_id_seq')
LATEST = 19
PHOTO_PATH = 'records/astering_wellness_photos.copy'
PHOTO_IDS = ('27e9b4a1-6ba9-4adf-9f7a-f5a4ec17cffb', '6eedfe79-3a4b-4344-aa54-06ea172dc903')


def png(color):
    def chunk(tag, data):
        return pack('>I', len(data)) + tag + data + pack('>I', crc32(tag + data))

    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', pack('>IIBBBBB', 24, 16, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', compress((b'\x00' + color * 24) * 16)) + chunk(b'IEND', b''))


MEAL_BYTES = (png(b'\x2b\x83\x55'), png(b'\xb2\x63\x37'))
UPLOAD_BYTES = png(b'\x3c\x61\xaf')


def photo_originals(db, files, count, ids=None):
    rows = out(*psql, db, '-c', """
        SELECT p.position,p.photo_id,p.file_id,encode(p.content_sha256,'hex'),
               e.id,e.local_day,
               e.owner_id=d.owner_id AND e.owner_id=f.created_by_id AND u.username='mapper',
               d.origin_kind, f.size,f.mime
        FROM astering_wellness_photos p
        JOIN astering_wellness_entries e ON e.id=p.entry_id
        JOIN drive_files d ON d.file_id=p.file_id
        JOIN files f ON f.id=p.file_id
        JOIN users u ON u.id=e.owner_id
        ORDER BY p.position;
    """).splitlines()
    assert len(rows) == count
    originals = []
    for index, row in enumerate(rows):
        position, photo, file_id, checksum, entry, day, owner, origin, size, mime = row.split('|')
        content = MEAL_BYTES[index]
        assert int(position) == index and (ids is None or photo == ids[index])
        assert checksum == sha256(content).hexdigest()
        assert owner == 't' and day == '2026-03-15' and origin == 'wellness' and mime == 'image/png'
        assert (files/file_id).read_bytes() == content and int(size) == len(content)
        originals.append((photo, int(file_id), int(entry), content))
    assert len({file_id for _, file_id, _, _ in originals}) == count
    return originals


def wellness(db, files):
    assert db in created
    out(*psql, db, '-c', """
        WITH author AS (SELECT id FROM users WHERE username='mapper'), viewer AS (
            INSERT INTO users(username,created,updated)
            VALUES ('wellness_archive_viewer',now(),now()) RETURNING id
        ), entry AS (
            INSERT INTO astering_wellness_entries(owner_id,client_id,kind,description,kcal,logged_at,local_day)
            SELECT id,'5f698f36-bf3d-4c44-92f0-661c9fb2260b','breakfast','Archive fixture',330,
                   '2026-03-15 00:01:00+08','2026-03-15' FROM author RETURNING id
        ), settings AS (
            INSERT INTO astering_wellness_settings(user_id,water_goal,preset,preference)
            SELECT id,2000,'custom','Archive fixture' FROM author
        ), shared AS (
            INSERT INTO astering_wellness_shares(owner_id,viewer_id,allow_analysis)
            SELECT author.id,viewer.id,true FROM author CROSS JOIN viewer
        )
        INSERT INTO astering_wellness_comments(entry_id,initiator_id,client_id,kind,body,entry_revision)
        SELECT entry.id,viewer.id,'622d1c86-89a8-4581-9fd6-35ae1e475cd3','text','Archive fixture',1
        FROM entry CROSS JOIN viewer;
        INSERT INTO astering_wellness_sleep(owner_id,client_id,kind,start_at,end_at,timezone,local_day,quality,description)
        SELECT min(id),'50921602-a1f5-4e8d-a60c-20fadc9116ff','night','2026-03-14 23:30+08',
               '2026-03-15 07:30+08','Asia/Shanghai','2026-03-15',4,'Overnight fixture' FROM users;
        INSERT INTO astering_wellness_reviews(owner_id,client_id,period,date_from,date_until,model,source_digest,facts,report)
        SELECT min(id),'4f6595ff-cc1e-4e34-a6fd-ca66b25e78f1','day','2026-03-15','2026-03-15',
               'local-fixture',repeat('1',64),'{"meals":1}','{"title":"复盘"}' FROM users;
        INSERT INTO astering_wellness_operations(owner_id,operation_id)
        SELECT owner_id,client_id FROM astering_wellness_reviews;
    """)
    for position, (photo, content) in enumerate(zip(PHOTO_IDS, MEAL_BYTES)):
        file_id = out(*psql, db, '-c', f"""
            INSERT INTO files(name,mime,size,created_by_id,created)
            SELECT 'archive-meal-{position}.png','image/png',{len(content)},owner_id,now()
            FROM astering_wellness_entries RETURNING id;
        """)
        (files/file_id).write_bytes(content)
        out(*psql, db, '-c', f"""
            INSERT INTO drive_files(file_id,owner_id,origin_kind)
            SELECT {file_id},owner_id,'wellness' FROM astering_wellness_entries;
            INSERT INTO astering_wellness_photos(entry_id,position,photo_id,file_id,content_sha256)
            SELECT id,{position},'{photo}',{file_id},decode('{sha256(content).hexdigest()}','hex')
            FROM astering_wellness_entries;
        """)
    out(*psql, db, '-c', f"""
        INSERT INTO astering_wellness_uploads(owner_id,content)
        SELECT id,decode('{UPLOAD_BYTES.hex()}','hex') FROM users WHERE username='mapper';
    """)
    return photo_originals(db, files, 2, PHOTO_IDS)


def previous_revision(source, root, revision):
    # 7 predates receipt tables, 10 and 11 have identical data inventories
    # but different triggers. Keep all shared entries byte-for-byte identical.
    current = json.loads(source.read('MANIFEST.json'))
    assert current['revision'] == LATEST
    assert revision in (7, 10, 11, 12, 13, 14, 15, 16, 17, 18)
    changed = {}

    def replace(path, data):
        changed[path] = data
        current['entries'][path] = {'sha256': sha256(data).hexdigest(), 'bytes': len(data)}

    photos = [row.split(b'\t') for row in source.read(PHOTO_PATH).splitlines()]
    assert len(photos) == 2 and all(len(row) == 5 for row in photos)
    content_rows = []
    photo_files = set()
    for _, entry, file, photo, position in sorted(photos, key=lambda row: int(row[4])):
        index = int(position)
        assert photo.decode() == PHOTO_IDS[index]
        payload = MEAL_BYTES[index]
        assert source.read('files/' + file.decode()) == payload
        photo_files.add(file)
        del current['entries']['files/' + file.decode()]
        if revision >= 17 or position == b'0':
            fields = [b'\\\\x' + payload.hex().encode(), entry]
            if revision >= 17:
                fields.extend((photo, position))
            content_rows.append(b'\t'.join(fields) + b'\n')
    replace(PHOTO_PATH, b''.join(content_rows))
    if revision < 17:
        del current['entries']['records/astering_wellness_uploads.copy']

    # COPY escapes user values, so project the older columns without decoding them.
    base = Path(__file__).resolve().parents[2] / "server/migrations/base/columns.txt"
    extra_columns = {}
    if revision < 16:
        extra_columns.update({
            'aster_notes': ['collab_version', 'last_editor_id'],
            'aster_note_segments': ['author_id'],
            'compass_revisions': ['actions', 'restored_from_revision', 'source'],
        })
    for table in ('files', 'drive_files'):
        extra_columns[table] = [] if table == 'files' else ['origin_kind', 'origin_target', 'temporary']
    for table, extra in extra_columns.items():
        fields = [line.split('|')[1] for line in base.read_text().splitlines() if line.startswith(table+'|')]
        names = sorted(fields + extra)
        keep = [i for i, field in enumerate(names) if revision >= 18 or field not in extra]
        path = f'records/{table}.copy'
        data = bytearray()
        for line in source.read(path).split(b'\n'):
            if not line:
                continue
            values = line.split(b'\t')
            assert len(values) == len(names)
            id_field = {'files': 'id', 'drive_files': 'file_id'}.get(table)
            if id_field and values[names.index(id_field)] in photo_files:
                continue
            data.extend(b'\t'.join(values[i] for i in keep) + b'\n')
        replace(path, bytes(data))
    if revision < 16:
        for table in ('note_members', 'note_activity'):
            del current['entries'][f'records/astering_{table}.copy']
        del current['sequences']['astering_note_activity_id_seq']
    tables = {'cleanup_receipts': 8, 'note_creations': 9, 'compass_creations': 10,
              'task_creations': 12, 'compass_audiences': 13,
              **{f'wellness_{name}': 14 for name in WELLNESS_TABLES},
              **{f'wellness_{name}': 15 for name in REST_TABLES}}
    for relation, since in tables.items():
        part = f'records/astering_{relation}.copy'
        assert source.read(part)
        if revision < since:
            del current['entries'][part]
    for name in (REST_SEQUENCES if revision < 15 else ()) + (WELLNESS_SEQUENCES if revision < 14 else ()):
        del current['sequences'][f'astering_wellness_{name}']
    current['revision'] = revision
    path = root/f'v{revision}.zip'
    with zipfile.ZipFile(path, 'x', compression=zipfile.ZIP_DEFLATED) as older:
        version = b'3.6.0' if revision == 18 else source.read('VERSION')
        older.writestr('VERSION', version)
        for part in current['entries']:
            older.writestr(part, changed[part] if part in changed else source.read(part))
        older.writestr('MANIFEST.json', json.dumps(current))
    with database('a') as older_db:
        files = root/f'older-{revision}'
        install(older_db, files, path)
        count = "SELECT count(*) FROM astering_schema_versions"
        watch = "SELECT to_regprocedure('public.astering_project_access_signal()') IS NOT NULL"
        assert out(*psql, older_db, '-c', count) == str(revision)
        assert out(*psql, older_db, '-c', watch) == ('t' if revision >= 11 else 'f')
        for relation, since in tables.items():
            exists = f"SELECT to_regclass('public.astering_{relation}') IS NOT NULL"
            assert out(*psql, older_db, '-c', exists) == ('t' if revision >= since else 'f')
        if revision >= 14:
            ordering = ' ORDER BY position' if revision >= 17 else ''
            contents = out(*psql, older_db, '-c',
                           "SELECT encode(content,'hex') FROM astering_wellness_photos" + ordering)
            assert contents.splitlines() == [payload.hex() for payload in MEAL_BYTES[:2 if revision >= 17 else 1]]
        cli(older_db, files, 'dump', '-p', str(root), '-f', 'partial', fail=True)
        assert not (root/'partial.zip').exists()
        cli(older_db, files, 'migrate', 'up')
        assert out(*psql, older_db, '-c', count) == str(LATEST)
        if revision < 18:
            assert out(*psql, older_db, '-c', """SELECT bool_and(origin_kind='unknown' AND NOT temporary)
                FROM drive_files WHERE origin_kind<>'wellness'""") == 't'
        else:
            assert out(*psql, older_db, '-c', """SELECT count(*) FROM drive_files
                WHERE origin_kind='task' AND temporary""") == '1'
        assert out(*psql, older_db, '-c', 'SELECT count(*) FROM astering_note_members') == ('1' if revision >= 16 else '0')
        if revision >= 14:
            photo_originals(older_db, files, 2 if revision >= 17 else 1, PHOTO_IDS if revision >= 17 else None)
        assert out(*psql, older_db, '-c', 'SELECT count(*) FROM aster_note_segments WHERE author_id=0') == '0'
        assert out(*psql, older_db, '-c', watch) == 't'
        for relation, since in tables.items():
            exists = f'SELECT EXISTS(SELECT FROM public.astering_{relation})'
            assert out(*psql, older_db, '-c', exists) == ('t' if revision >= since else 'f')
    print(f'Revision {revision} fixture restored and upgraded; incomplete dump refused', flush=True)
    return path


def reject_archive_version(db, files, source, destination, version):
    with zipfile.ZipFile(source) as incoming, zipfile.ZipFile(destination, 'x', zipfile.ZIP_DEFLATED) as modified:
        for part in incoming.namelist():
            modified.writestr(part, version if part == 'VERSION' else incoming.read(part))
    install(db, files, destination, fail=True)
    destination.unlink()


def exercise():
    os.umask(0o077)
    verify_lab()
    with ExitStack() as stack:
        root=Path(stack.enter_context(tempfile.TemporaryDirectory(dir=Path(os.environ["ASTERING_LAB_DIR"]) / "drive361")))
        b,c=[stack.enter_context(database(label)) for label in 'bc']
        fa,fb,fc=[root/label for label in 'abc']
        fa.mkdir()
        src=root/'dump'
        with database('a') as a:
            restore(a,src,dump('reference',src))
            with old(a,fa) as base:
                one=write(base,'源站备份')
            legacy=baseline(a,fa,root/'legacy')
        cli(b,fb,'restore',str(legacy),fail=True)
        install(b,fb,legacy,dry=True)
        install(b,fb,legacy)
        assert not (fb/'.env').exists()
        cli(b,fb,'migrate','up')
        with new(b,fb) as base:
            check(base,[one])
        print('Legacy .81 ZIP, migration, original, note and denied reader passed',flush=True)
        with new(b,fb) as base:
            two=write(base,'恢复后新增')
        private=fb/'.records'/'archive'
        private.mkdir(parents=True)
        (private/'sample').write_bytes(b'\x00\x01\x02\xf0')
        out(*psql, b, '-c', f'UPDATE drive_files SET temporary=true WHERE file_id={two[5]}')
        receipts(b)
        compass_audience(b)
        meal_originals = wellness(b, fb)
        out(*psql, b, '-c', """
            WITH member AS (SELECT id FROM users WHERE username='editor'),
            grant_row AS (
                INSERT INTO astering_note_activity(note_id,author_id,revision,kind,details)
                SELECT n.id,n.owner_id,n.revision,'grant',jsonb_build_object('subject_id',m.id,'role','editor')
                FROM aster_notes n CROSS JOIN member m WHERE n.title='观测 恢复后新增'
                RETURNING note_id,revision,id
            )
            INSERT INTO astering_note_members(note_id,user_id,role,joined_revision,joined_activity_id)
                SELECT g.note_id,m.id,'editor',g.revision,g.id FROM grant_row g CROSS JOIN member m;
            UPDATE aster_notes SET collab_version=2 WHERE title='观测 恢复后新增';
            INSERT INTO compass_revisions(entry_id,revision,title,kind,state,updated_by_id,created,content_bytes,snapshot,actions,source)
                SELECT id,revision,title,kind,state,updated_by_id,created,0,'{}',ARRAY['created'],'account'
                FROM compass_entries WHERE title='Archive audience fixture';
        """)
        assert out(*psql, b, '-c', 'SELECT count(*) FROM astering_note_members') == '1'
        expected=manifest(b,fb)
        dump_args=['dump','--path',str(root),'-f','native']
        unsafe = private / 'bad:name'
        unsafe.write_bytes(b'123')
        cli(b,fb,*dump_args,fail=True)
        assert not (root/'native.zip').exists()
        unsafe.unlink()
        cli(b,fb,*dump_args)
        native=root/'native.zip'
        assert (native.stat().st_mode&0o777)==0o600
        cli(b,fb,*dump_args,fail=True)
        cli(b,fb,'dump','-p',str(fb),fail=True)
        cli(b,fb,'dump','-p',str(root),'-f','../bad',fail=True)
        cli(b,root/'no-override','restore',str(native),'--preserve-config',fail=True)
        assert not (root/'no-override').exists() and manifest(b,fb)==expected
        print('Private output mode, no overwrite and no live DB restore passed',flush=True)
        with zipfile.ZipFile(native) as source:
            assert '.env' not in source.namelist()
            previous_revision(source, root, 7)
            previous_revision(source, root, 10)
            previous_revision(source, root, 11)
            previous_revision(source, root, 12)
            previous_revision(source, root, 13)
            previous_revision(source, root, 14)
            previous_revision(source, root, 15)
            previous_revision(source, root, 16)
            archive17 = previous_revision(source, root, 17)
            archive18 = previous_revision(source, root, 18)
            for attack in ['../out','files/../../out','records/tasks.copy','files/.records/archive/sample']:
                bad=root/'bad.zip'
                with zipfile.ZipFile(bad,'w',compression=zipfile.ZIP_DEFLATED) as z:
                    for part in source.namelist():
                        z.writestr(part,b'tampered' if part==attack else source.read(part))
                    if attack not in source.namelist():
                        z.writestr(attack,b'tampered')
                install(c,fc,bad,fail=True)
                assert not (root/'out').exists()
                bad.unlink()
        print('Unsafe paths, record and file damage refused before install',flush=True)
        for archive, version in ((archive17, '3.6.0'), (native, '3.6.0'), (archive18, '3.6.2'), (archive18, '3.5.0')):
            reject_archive_version(c, fc, archive, root/'rejected-version.zip', version)
        print('Only the supported previous version and archive revision pair may restore', flush=True)
        install(c,fc,native,dry=True)
        install(c,fc,native)
        observed=manifest(c,fc)
        changed={k for k in expected[1] if expected[1][k]!=observed[1].get(k)}
        assert changed<={'astering_schema_versions'},changed
        assert expected[2]==observed[2] and expected[0]==observed[0]
        print('Native table and sequence data match except install timestamps. Files identical.',flush=True)
        assert photo_originals(c, fc, 2, PHOTO_IDS) == meal_originals
        with new(c,fc) as base:
            check(base,[one,two])
            owner = session(base, 'mapper')
            visitor = session(base, 'visitor')
            for photo, file_id, entry, content in meal_originals:
                journal_path = f'/wellness/entries/{entry}/photo?photo_id={photo}'
                drive_path = f'/drive/files/{file_id}/download'
                assert owner(journal_path).content == owner(drive_path).content == content
                assert visitor(journal_path, code=None).status_code in (403, 404)
                assert visitor(drive_path, code=None).status_code in (403, 404)
        cli(c,fc,'migrate','rollback-additions',fail=True)
        assert photo_originals(c, fc, 2, PHOTO_IDS) == meal_originals
        print('Revision 19 meal originals, private access, and guarded downgrade passed', flush=True)

        with database('a') as historic:
            downgrade_files = root/'downgrade-18'
            install(historic, downgrade_files, archive18)
            check_historical_downgrade(historic, downgrade_files, one, two)


def check_historical_downgrade(c, fc, one, two):
    cli(c,fc,'migrate','rollback-additions',fail=True)
    assert out(*psql, c, '-c', f"SELECT temporary AND origin_kind='task' AND origin_target={two[2]} FROM drive_files WHERE file_id={two[5]}") == 't'
    out(*psql, c, '-c', "UPDATE drive_files SET temporary=false,origin_kind='unknown',origin_target=NULL")
    cli(c,fc,'migrate','rollback-additions',fail=True)
    assert out(*psql, c, '-c', 'SELECT count(*) FROM astering_wellness_uploads') == '1'
    out(*psql, c, '-c', 'DELETE FROM astering_wellness_uploads')
    cli(c,fc,'migrate','rollback-additions',fail=True)
    assert out(*psql, c, '-c', "SELECT encode(content,'hex') FROM astering_wellness_photos WHERE position=1") == MEAL_BYTES[1].hex()
    out(*psql, c, '-c', 'DELETE FROM astering_wellness_photos WHERE position=1')
    cli(c,fc,'migrate','rollback-additions',fail=True)
    assert out(*psql, c, '-c', "SELECT role FROM astering_note_members") == 'editor'
    assert out(*psql, c, '-c', "SELECT source FROM compass_revisions WHERE actions=ARRAY['created']") == 'account'
    out(*psql, c, '-c', """DELETE FROM astering_note_members;
        DELETE FROM astering_note_activity WHERE kind<>'created';
        DELETE FROM compass_revisions WHERE actions IS NOT NULL;""")
    print('Shared writing and attribution restored, guarded downgrade refused',flush=True)
    for relation in REST_TABLES:
        cli(c,fc,'migrate','rollback-additions',fail=True)
        assert out(*psql, c, '-c', f'SELECT count(*) FROM astering_wellness_{relation}') == '1'
        out(*psql, c, '-c', f'DELETE FROM astering_wellness_{relation}')
    cli(c,fc,'migrate','rollback-additions',fail=True)
    assert out(*psql, c, '-c', 'SELECT count(*) FROM astering_compass_audiences') == '1'
    out(*psql, c, '-c', 'DELETE FROM astering_compass_audiences')
    assert out(*psql, c, '-c', "SELECT encode(content,'hex') FROM astering_wellness_photos") == MEAL_BYTES[0].hex()
    cli(c,fc,'migrate','rollback-additions',fail=True)
    out(*psql, c, '-c', 'DELETE FROM astering_wellness_entries; DELETE FROM astering_wellness_shares')
    cli(c,fc,'migrate','rollback-additions',fail=True)
    assert out(*psql, c, '-c', 'SELECT count(*) FROM astering_wellness_settings') == '1'
    out(*psql, c, '-c', 'DELETE FROM astering_wellness_settings')
    cli(c,fc,'migrate','rollback-additions')
    with old(c,fc) as base:
        check(base,[one,two])
    print('Old image readback passed',flush=True)


if __name__=='__main__':
    exercise()
