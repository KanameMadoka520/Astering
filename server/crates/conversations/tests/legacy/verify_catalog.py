"""Read-only .81/Rust tool catalogues in a disposable local lab.

Settings preview describes contract shapes. The runtime has separate checks
for selected connections, opt-ins, caller permissions and side effects.
"""
import json
import os
from pathlib import Path
import tempfile

from verify_roundtrip import api, database, dump, new, old, restore, verify_lab

SCOPES = (
    '?mode=write&project_tasks=write&compass=write&notes=write&allow_delete=true',
    '?mode=read&project_tasks=read',
    '?mode=read&project_tasks=off&compass=read&notes=read',
    '?mode=write&project_tasks=off&compass=off&notes=off',
)
KEYS = ('required', 'enum', 'type', 'minItems', 'maxItems', 'minimum', 'maximum',
        'minLength', 'maxLength', 'format', 'pattern', 'additionalProperties')


def catalog(call, scope):
    body = call('/ai/prompt' + scope)
    data = json.loads(body['tool_schema'])
    result = {d['function']['name']: d['function']['parameters'] for d in data}
    assert len(result) == len(data)
    return result


def compare(path, old, new, issues):
    for k in KEYS:
        a, b = old.get(k), new.get(k)
        if k in ('enum', 'required'):
            a, b = sorted(a or []), sorted(b or [])
        if a != b:
            issues.append((k, path, a, b))
    left, right = old.get('properties', {}), new.get('properties', {})
    assert set(left) <= set(right), (path, sorted(set(left) - set(right)))
    for key in sorted(set(right) - set(left)):
        issues.append(('extension', f'{path}.{key}', None, right[key]['type']))
    for k, v in left.items():
        compare(f'{path}.{k}', v, right[k], issues)
    if 'items' in old:
        compare(path + '[]', old['items'], new['items'], issues)


def reviewed(k, path, a, b):
    # Only actual receipt-bound hashes, JSON-exact IDs, source validation
    # and empty input handling may be narrower than the .81 descriptions.
    name = path.split('.')[-1]
    if k == 'extension':
        return (path, b) in [('create_task.bucket_id', 'integer'), ('create_task.done', 'boolean')]
    if path == 'create_task.cover_image_attachment_id':
        return (k, a, b) in [('minimum', 0, None), ('enum', [], [0])]
    if k == 'maximum' and a is None:
        return b == 9007199254740991
    if name in {'attachment_id', 'source_id', 'image_hash', 'order_version',
                'description_version', 'expected_current_hash', 'plan_hash'}:
        return k in ('minLength', 'maxLength') and a is None and b == 64
    if name == 'hex_color':
        return k == 'pattern' or (k in ('minLength', 'maxLength') and a is None and b == 6)
    if path == 'create_label.title':
        return (k, a, b) in [('minLength', None, 1), ('maxLength', 12000, 250)]
    if path == 'add_comment.comment':
        return (k, a, b) == ('minLength', None, 1)
    if name in ('date_from', 'date_until'):
        return (k, a, b) == ('format', None, 'date')
    return False


def main():
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory(prefix='astering-test-') as work, database('a') as db:
        root = Path(work)
        archive, files = root / 'dump', root / 'files'
        restore(db, archive, dump('reference', archive))
        files.mkdir()
        views = []
        for app in [old, new]:
            with app(db, files) as base:
                call, _ = api(base)
                views.append([catalog(call, scope) for scope in SCOPES])
        for i, (before, after) in enumerate(zip(*views)):
            print('scope', i, 'old', len(before), 'new', len(after),
                  'missing', sorted(set(before) - set(after)), 'extra', sorted(set(after) - set(before)))
            assert set(before) == set(after)
        before, after = views[0][0], views[1][0]
        assert len(before) == 90
        issues = []
        for key in sorted(before):
            compare(key, before[key], after[key], issues)
        unexpected = []
        for k, path, a, b in issues:
            if not reviewed(k, path, a, b):
                unexpected.append((k, path, a, b))
                print('unreviewed', k, path, str(a)[:96], '=>', str(b)[:96])
        print('constraint differences', len(issues), 'unreviewed', len(unexpected))
        assert not unexpected


if __name__ == '__main__':
    main()
