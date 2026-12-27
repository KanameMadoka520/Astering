"""Public v2 records under feature flags, sharing roles and malformed requests."""
from contextlib import contextmanager
import os
from pathlib import Path
import subprocess as sp
from tempfile import TemporaryDirectory

import requests

from link_records import exchange
from restore import (candidate_binary, compose, created, database, dump, lab, out,
                     psql, restore, verify_lab)
from roundtrip import clients
from traffic_http import BIN, candidate


@contextmanager
def boot(rust, db, files, disable=None):
    assert db in created and disable in (None, 'TASKCOMMENTS', 'LINKSHARING')
    flags = {'SERVICE_ENABLE'+disable: 'false'} if disable else {}
    if rust:
        assert BIN == candidate_binary()
        with candidate(db, files, **flags) as base:
            yield base+'/api'
        return

    # Use the same single flag for both processes, leaving other services alone.
    options = [opt for key, value in flags.items() for opt in ('-e', 'ASTERING_'+key+'='+value)]
    container = out(*compose, 'run', '--rm', '--pull', 'never', '--no-deps', '-d',
                    '-e', 'ASTERING_DATABASE_DATABASE='+db, *options, 'baseline')
    try:
        base = f'http://{lab["address"](container)}:3456/api'
        lab['wait_for_service'](base)
        yield base
    finally:
        sp.run(['docker', 'stop', '-t', '5', container], check=True, stdout=sp.DEVNULL)


def replace(key, text):
    return [dict(op='replace', path='/'+key, value=text)]


class Records:
    def __init__(self, rust, db):
        self.rust = rust
        self.db = db

    def request(self, path, body=None, method=None, status=200, *, actor=None, media=None):
        verb = method or ('POST' if body is not None else 'GET')
        headers = {}
        if media or verb == 'PATCH':
            headers['Content-Type'] = media or 'application/json-patch+json'
        kwargs = {'data': body} if isinstance(body, bytes) else {'json': body}
        res = (actor or self.owner).request(verb, self.base+'/v2'+path, headers=headers,
                                            allow_redirects=False, timeout=12, **kwargs)
        assert res.status_code == status, (verb, path.split('/')[1].split('?')[0], status, res.status_code)
        if verb == 'HEAD' or status in (204, 304):
            assert not res.content
        return res

    def get(self, path, actor=None):
        return self.request(path, actor=actor).json()

    def create(self, path, body, actor=None):
        return self.request(path, body, status=201, actor=actor).json()

    def snapshot(self):
        # Record physical row versions in this clone, never bodies or user data.
        assert self.db in created
        tables = ('labels', 'label_tasks', 'project_announcements', 'task_comments', 'reactions')
        sql = ''.join(f"SELECT '{table}',count(*),string_agg(xmin::text,',' ORDER BY ctid) FROM {table};"
                      for table in tables)
        return out(*psql, self.db, '-c', sql)

    def start(self, base, disable=None):
        self.base = base
        _, self.owner = clients(base, ('mapper',))
        info = self.get('/info')
        comments = disable != 'TASKCOMMENTS'
        assert info['task_comments_enabled'] == comments
        assert info['link_sharing_enabled'] == (disable != 'LINKSHARING')
        paths = self.get('/openapi.json')['paths']
        for route in ('/tasks/{task}/comments', '/tasks/{task}/comments/{commentid}'):
            assert (route in paths) == comments
        for route in ('/labels', '/labels/{id}', '/tasks/{task}/labels', '/tasks/{task}/labels/bulk',
                      '/tasks/{task}/labels/{label}', '/projects/{project}/announcement'):
            assert route in paths
        for suffix, verb in [('', 'get'), ('', 'post'), ('/delete', 'post')]:
            params = paths['/{entitykind}/{entityid}/reactions'+suffix][verb]['parameters']
            kinds = next(x['schema']['enum'] for x in params if x['name'] == 'entitykind')
            assert kinds == (['tasks', 'comments'] if comments or not self.rust else ['tasks'])

    def setup(self):
        def project():
            key = self.create('/projects', dict(title='开关'))['id']
            return f'/projects/{key}'

        def task(path):
            key = self.create(path+'/tasks', dict(title='记录'))['id']
            return f'/tasks/{key}'

        project_path = project()
        self.notice = project_path+'/announcement'
        self.blank = project()+'/announcement'
        self.request(self.notice, dict(title='公告', content='正文', revision=0), 'PUT')
        root = task(project_path)
        self.comments = root+'/comments'
        key = self.create(self.comments, dict(comment='原稿'))['id']
        self.comment = self.comments+'/'+str(key)
        self.task_reactions = root+'/reactions'
        self.comment_reactions = f'/comments/{key}/reactions'
        self.reactions = [self.task_reactions, self.comment_reactions]
        self.labels = root+'/labels'
        self.spare = task(project_path)+'/labels'
        self.lid = self.create('/labels', dict(title='公开样本'))['id']
        self.label = '/labels/'+str(self.lid)
        self.create(self.labels, dict(label_id=self.lid))
        self.private = self.create('/labels', dict(title='私人样本'))['id']
        outside = task('/projects/9')
        hidden = self.create(outside+'/comments', dict(comment='外部'))['id']
        self.outside = ['/labels/'+str(self.private), '/projects/9/announcement', outside+'/comments',
                        outside+'/comments/'+str(hidden), outside+'/labels', outside+'/reactions',
                        f'/comments/{hidden}/reactions']
        self.reads = ['/labels', self.label, self.notice, self.comments, self.comment, self.labels, *self.reactions]
        self.shares = [self.create(project_path+'/shares', dict(name='链接', permission=i)) for i in range(3)]
        self.links = [exchange(self.base, share) for share in self.shares]

    def arrays(self):
        before = self.snapshot()
        for query in ('', '?format=markdown'):
            for path, body, method in [
                ('/labels', ['数组标题', '说明', '001122'], 'POST'),
                (self.label, ['数组标题', '说明', '001122'], 'PUT'),
                (self.notice, ['标题', '正文', 1], 'PUT'),
                (self.blank, [], 'PUT'),
                (self.comments, ['数组评论'], 'POST'),
                (self.comment, ['数组更新'], 'PUT'),
            ]:
                self.request(path+query, body, method, 422)
        self.request(self.spare, [self.lid], status=422)
        self.request(self.labels+'/bulk', [[dict(id=self.private)]], 'PUT', 422)
        self.request(self.labels+'/bulk', dict(labels=[[self.private]]), 'PUT', 422)
        for path in self.reactions:
            self.request(path, ['⭐'], status=422)
            self.request(path+'/delete', ['⭐'], status=422)
        assert self.snapshot() == before
        assert self.get(self.blank)['revision'] == 0
        assert self.get(self.notice)['revision'] == 1
        assert self.get(self.comment)['comment'] == '原稿'
        assert [x['id'] for x in self.get(self.labels)['items']] == [self.lid]
        print('PASS 19 array shapes rejected, including nested label IDs and empty notice', flush=True)

    def invalid(self):
        before = self.snapshot()
        writes = [('/labels', 'POST', 'PUT'), (self.label, 'PUT', 'POST'),
                  (self.notice, 'PUT', 'POST'), (self.comments, 'POST', 'PUT'),
                  (self.comment, 'PUT', 'POST'), (self.labels, 'POST', 'PUT'),
                  (self.labels+'/bulk', 'PUT', 'POST')]
        for path in self.reactions:
            writes.extend([(path, 'POST', 'DELETE'), (path+'/delete', 'POST', 'DELETE')])
        for path, method, wrong in writes:
            for body, media, code in [(b'{}', 'text/plain', 415), (b'{', 'application/json', 400),
                                      (b'', 'application/json', 400), (b'null', 'application/json', 422)]:
                self.request(path, body, method, code, media=media)
            allow = self.request(path, {}, wrong, 405).headers['Allow'].split(',')
            verbs = {v.strip() for v in allow}
            assert method in verbs and wrong not in verbs
            assert ('OPTIONS' in verbs) != self.rust
            assert ('HEAD' in verbs) == (self.rust and path in self.reads)
            self.request(path, method='HEAD', status=200 if self.rust and path in self.reads else 405)
            self.request(path, method='OPTIONS', status=405 if self.rust else 204)
        for path in (self.label, self.notice, self.comment):
            for body, media, code in [(b'{}', 'text/plain', 415),
                                      (b'{', 'application/merge-patch+json', 422),
                                      (b'{}', 'application/json-patch+json', 422),
                                      (b'[]', 'application/json-patch+json', 304)]:
                self.request(path, body, 'PATCH', code, media=media)
        for path in ('/labels', self.comments, self.labels):
            for query in ('?page=-1', '?per_page=0', '?per_page=bad'):
                self.request(path+query, status=422)
            self.request(path+'?order_by=bad', status=422 if path == self.comments else 200)
        for path in self.reads:
            self.request(path+'?format=invalid', status=200 if path in [self.labels, *self.reactions] else 422)
        for path, body, verb in [
            ('/labels', dict(title='格式无效'), 'POST'),
            (self.label, dict(title='格式无效'), 'PUT'),
            (self.notice, dict(title='格式无效', content='正文', revision=1), 'PUT'),
            (self.comments, dict(comment='格式无效'), 'POST'),
            (self.comment, dict(comment='格式无效'), 'PUT'),
        ]:
            self.request(path+'?format=invalid', body, verb, 422)
        for key in ('0', '-1'):
            self.request('/projects/'+key+'/announcement', status=403 if self.rust else 422)
        self.request(self.labels, {}, status=422 if self.rust else 400)
        invalid_id = 400 if self.rust else 422
        for path in ('/labels/bad', '/projects/bad/announcement', '/tasks/bad/comments',
                     self.comments+'/bad', '/tasks/bad/labels', '/comments/bad/reactions'):
            self.request(path, status=invalid_id)
        self.request(self.labels+'/bad', method='DELETE', status=invalid_id)
        for path, code in [('/projects/9/reactions', 404 if self.rust else 422),
                           ('/tasks/bad/reactions', invalid_id)]:
            self.request(path, status=code)
            self.request(path, dict(value='⭐'), status=code)
            self.request(path+'/delete', dict(value='⭐'), status=code)
        if self.rust:
            self.request('/labels', {}, status=422)
        assert before == self.snapshot()
        if not self.rust:
            blank = self.create('/labels', {})
            assert blank['title'] == ''
            self.request('/labels/'+str(blank['id']), dict(title='补全标题'), 'PUT')
        print('PASS media types, methods, pagination, formats, missing fields and invalid IDs', flush=True)

    def restricted_writes(self):
        ops = [('/labels', dict(title='创建'), 'POST'), (self.label, None, 'DELETE'),
               (self.label, dict(title='修改'), 'PUT'), (self.label, replace('title', '修改'), 'PATCH'),
               (self.comment, None, 'DELETE'), (self.comment, dict(comment='修改'), 'PUT'),
               (self.comment, replace('comment', '修改'), 'PATCH')]
        for path in self.reactions:
            ops.extend([(path, dict(value='⭐'), 'POST'), (path+'/delete', dict(value='⭐'), 'POST')])
        return ops

    def shared_writes(self, actor, denied=None):
        revision = self.get(self.notice)['revision']
        title = '公告'+str(revision)
        operations = [
            (self.notice, dict(title=title, content='修订', revision=revision), 'PUT', 200),
            (self.notice, replace('content', '二校'), 'PATCH', 200),
            (self.spare, dict(label_id=self.lid), 'POST', 201),
            (self.spare+'/bulk', dict(labels=[dict(id=self.lid)]), 'PUT', 200),
            (self.spare+'/'+str(self.lid), None, 'DELETE', 204),
            (self.comments, dict(comment='链接原创'), 'POST', 201),
        ]
        for path, body, method, status in operations:
            result = self.request(path, body, method, denied or status, actor=actor)
        if denied:
            return

        own = result.json()
        assert own['author']['id'] == -self.shares[self.links.index(actor)]['id']
        path = self.comments+'/'+str(own['id'])
        self.request(path, dict(comment='链接更新'), 'PUT', actor=actor)
        self.request(path, replace('comment', '链接回读'), 'PATCH', actor=actor)
        assert self.get(path, self.links[0])['comment'] == '链接回读'
        self.request(path, method='DELETE', status=204, actor=actor)
        assert not self.get(self.spare, self.links[0])['items']
        assert self.get(self.notice, self.links[0])['revision'] == revision+2

    def links_on(self):
        for level, actor in enumerate(self.links):
            for path in self.reads:
                self.request(path, actor=actor)
            assert [v['id'] for v in self.get('/labels', actor)['items']] == [self.lid]
            for path in self.outside:
                self.request(path, actor=actor, status=403)
            before = self.snapshot()
            for path, body, method in self.restricted_writes():
                self.request(path, body, method, 403, actor=actor)
            self.request(self.spare, dict(label_id=self.private), status=403, actor=actor)
            self.request(self.spare+'/bulk', dict(labels=[dict(id=self.private)]), 'PUT', 403, actor=actor)
            if level == 0:
                self.shared_writes(actor, 403)
            assert self.snapshot() == before
            if level:
                self.shared_writes(actor)
        print('PASS read, write and admin links, private boundaries and author-only changes', flush=True)

    def comments_off(self):
        before = self.snapshot()
        for actor in (self.owner, self.links[1]):
            for path, body, method in [
                (self.comments, None, 'GET'), (self.comments, dict(comment='禁用'), 'POST'),
                (self.comment, None, 'GET'), (self.comment, dict(comment='禁用'), 'PUT'),
                (self.comment, replace('comment', '禁用'), 'PATCH'), (self.comment, None, 'DELETE'),
            ]:
                self.request(path, body, method, 404, actor=actor)
        assert before == self.snapshot()

        # .81 keeps the generic comment-reaction route. Rust deliberately hides it.
        for path in self.reactions:
            hidden = self.rust and path == self.comment_reactions
            before = self.snapshot()
            self.request(path, status=404 if hidden else 200, actor=self.links[0])
            self.request(path+'?format=invalid', dict(value='⭐'), status=404 if hidden else 201)
            if not hidden:
                assert '⭐' in self.get(path, self.links[0])
            self.request(path+'/delete?format=invalid', dict(value='⭐'), status=404 if hidden else 200)
            if not hidden:
                assert '⭐' not in self.get(path)
            assert before == self.snapshot()

        for path in ('/labels', self.label, self.labels, self.notice):
            self.request(path, actor=self.links[0])
        temp = self.create('/labels', dict(title='临时'))['id']
        path = '/labels/'+str(temp)
        self.request(path, dict(title='更新'), 'PUT')
        self.request(path, replace('title', '已核对'), 'PATCH')
        assert self.get(path)['title'] == '已核对'
        self.request(path, method='DELETE', status=204)
        self.create(self.spare+'?format=invalid', dict(label_id=self.lid))
        self.request(self.spare+'/bulk?format=invalid', dict(labels=[dict(id=self.lid)]), 'PUT')
        self.request(self.spare+'/'+str(self.lid), method='DELETE', status=204)
        revision = self.get(self.notice)['revision']
        self.request(self.notice, dict(title='关闭评论', content='通知', revision=revision), 'PUT')
        self.request(self.notice, replace('content', '公告仍可用'), 'PATCH')
        assert self.get(self.notice, self.links[0])['revision'] == revision+2
        print('PASS comments off, OpenAPI, both reaction kinds, labels and announcement writes', flush=True)

    def links_off(self):
        for path in self.reads:
            self.request(path)
        assert self.get(self.comment)['comment'] == '原稿'
        before = self.snapshot()
        with requests.Session() as anonymous:
            anonymous.trust_env = False
            self.request('/shares/'+self.shares[0]['hash']+'/auth', method='POST', status=404, actor=anonymous)
        for actor in self.links:
            for path in self.reads:
                self.request(path, status=401, actor=actor)
            for path, body, method in self.restricted_writes():
                self.request(path, body, method, 401, actor=actor)
            self.shared_writes(actor, 401)
            actor.close()
        assert before == self.snapshot()
        print('PASS links off, no new exchange, three prior tokens denied on 25 requests each', flush=True)


def exercise(rust, db, files):
    suite = Records(rust, db)
    with boot(rust, db, files) as base:
        suite.start(base)
        suite.setup()
        suite.arrays()
        suite.invalid()
        suite.links_on()
    for flag, check in [('TASKCOMMENTS', suite.comments_off), ('LINKSHARING', suite.links_off)]:
        with boot(rust, db, files, flag) as base:
            suite.start(base, flag)
            check()


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work:
        root = Path(work)
        archive = root/'reference.dump'
        digest = dump('reference', archive)
        for rust, stage in [(False, 'a'), (True, 'b')]:
            files = root/stage
            files.mkdir()
            with database(stage) as db:
                restore(db, archive, digest)
                exercise(rust, db, files)
            print('PASS', 'Rust' if rust else '.81', 'independent clone and three boots', flush=True)


if __name__ == '__main__':
    main()
