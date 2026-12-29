"""Compare .81 and Rust task predicates on one isolated synthetic database."""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode

from identity_contract import user
from restore import database, dump, new, old, restore, verify_lab
from task_archive_relations import site


CARDS = {
    'Early': (False, 5, ('2033-06-04T20:00:00Z',)),
    'Late': (False, 5, ('2033-06-05T17:00:00Z',)),
    'Done low': (True, 1, ()),
    'Split': (False, 5, ('2033-06-02T12:00:00Z', '2033-06-13T12:00:00Z')),
    'None': (False, 0, ()),
}
ALL = set(CARDS)
LATER_CARD = 'Later task with literal bucket_id = 0'


def fixture(source, uid):
    pid = source.add('/projects', title='Filter equivalence')
    root = f'/projects/{pid}'
    plain = source.add(root + '/views', title='Plain list', view_kind='list')
    nulls = source.add(root + '/views', title='List including empty', view_kind='list',
                       filter={'filter': 'reminders >= 2033-06-05', 'filter_include_nulls': True})
    [board] = [row for row in source(root)['views'] if row['view_kind'] == 'kanban']
    labels = [source.add('/labels', title=title) for title in ('First filter label', 'Second filter label')]
    cards = {}
    for title, (done, priority, reminders) in CARDS.items():
        cards[title] = source.add(root + '/tasks', title=title, done=done, priority=priority,
                                  reminders=[{'reminder': when} for when in reminders])
    for title, label in zip(('Late', 'Split'), labels, strict=True):
        source(f'/tasks/{cards[title]}/labels', {'label_id': label}, code=201)
    source(f'/tasks/{cards["Late"]}/assignees', {'user_id': uid}, code=201)
    urls = [f'{root}/views/{key}/tasks' for key in (plain, nulls, board['id'])]
    return make_cases(urls, source.owner.name, labels, board)


def make_cases(urls, username, labels, board):
    plain, nulls, kanban = urls
    one, two = labels
    queue, done = (board[key] for key in ('default_bucket_id', 'done_bucket_id'))
    names = f'"{username},absent-account"'
    return [
        ('mixed AND and OR', plain, 'done = true || reminders >= 2033-06-05 && priority = 5', {'Late', 'Split'}, {}),
        ('reminder timezone', plain, 'reminders >= 2033-06-05 && reminders < 2033-06-06', {'Early'},
         {'filter_timezone': 'Asia/Shanghai'}),
        ('view null setting also applies to query', nulls, 'due_date < 2033-06-10', ALL - {'Early'}, {}),
        ('reminder equality', plain, 'reminders = 2033-06-02T12:00:00Z', {'Split'}, {}),
        ('reminder inequality', plain, 'reminders != 2033-06-02T12:00:00Z', ALL - {'Split'}, {}),
        ('reminder range needs one row', plain, 'reminders >= 2033-06-05 && reminders < 2033-06-10', {'Late'}, {}),
        ('creator equality with usernames', plain, f'created_by = {names}', ALL, {}),
        ('creator inequality with usernames', plain, f'created_by != {names}', set(), {}),
        ('assignee equality with usernames', plain, f'assignees = {names}', {'Late'}, {}),
        ('assignee inequality with usernames', plain, f'assignees != {names}', ALL - {'Late'}, {}),
        ('zero label equality', plain, 'labels = 0', set(), {}),
        ('zero label inequality', plain, 'labels != 0', ALL, {}),
        ('label membership', plain, f'labels in {one},{two}', {'Late', 'Split'}, {}),
        ('label exclusion', plain, f'labels not in {one}', ALL - {'Late'}, {}),
        ('label membership sigil', plain, f'labels ?= {one},{two}', {'Late', 'Split'}, {}),
        ('label exclusion sigil', plain, f'labels ?!= {one}', ALL - {'Late'}, {}),
        ('title LIKE sigil', plain, 'title ~ Late', {'Late'}, {}),
        ('bucket equality', kanban, f'bucket_id = {done}', {'Done low'}, {}),
        ('bucket inequality', kanban, f'bucket_id != {queue}', {'Done low'}, {}),
        ('bucket membership', kanban, f'bucket_id in {queue},{done}', ALL, {}),
        ('bucket exclusion', kanban, f'bucket_id not in {queue}', {'Done low'}, {}),
        ('zero bucket equality', kanban, 'bucket_id = 0', set(), {}),
    ]


def bucket_cases(source):
    pid = source.add('/projects', title='Bucket filter equivalence')
    root = f'/projects/{pid}'
    for title, due in (('No date', None), ('Earlier task', '2033-06-02T12:00:00Z'),
                       (LATER_CARD, '2033-06-13T12:00:00Z')):
        source.add(root + '/tasks', title=title, **({'due_date': due} if due else {}))
    plain = source.add(root + '/views', title='Ordinary list', view_kind='list')
    board = dict(view_kind='kanban', bucket_configuration_mode='filter')
    later = {'filter': 'due_date >= 2033-06-05'}
    earlier = {'filter': 'due_date < 2033-06-05'}

    def computed(title, columns, **fields):
        vid = source.add(root + '/views', title=title, **board, **fields,
                         bucket_configuration=[{'title': name, 'filter': rule} for name, rule in columns])
        return f'{root}/views/{vid}'

    columns = [('Later', later), ('Earlier', earlier)]
    strict = computed('Strict date columns', columns)
    view_nulls = computed('Include empty dates across the view', columns,
                          filter={'filter': 'done = false', 'filter_include_nulls': True})
    column_nulls = computed('Only one column has the option',
                            [('Later', {**later, 'filter_include_nulls': True}), ('Earlier', earlier)])
    overlap = computed('Overlapping columns', [('Later A', later), ('Later B', later)])
    regular = {'Later': [LATER_CARD], 'Earlier': ['Earlier task']}
    nullable = {'Later': [LATER_CARD, 'No date'], 'Earlier': ['Earlier task', 'No date']}
    cases = [
        ('computed columns', strict + '/buckets/tasks', '', regular, {}),
        ('computed column zero only', strict + '/tasks', 'bucket_id = 0', {LATER_CARD}, {}),
        ('computed column one only', strict + '/tasks', 'bucket_id = 1', {'Earlier task'}, {}),
        ('missing computed column', strict + '/tasks', 'bucket_id = 2', set(), {}),
        ('same computed column twice', strict + '/tasks', 'bucket_id = 0 || bucket_id = 0', {LATER_CARD}, {}),
        ('computed columns inherit view nulls', view_nulls + '/buckets/tasks', '', nullable, {}),
        ('computed columns inherit request nulls', strict + '/buckets/tasks', '', nullable,
         {'filter_include_nulls': 'true'}),
        ('single computed column null option', column_nulls + '/buckets/tasks', '', regular, {}),
        ('column and global null option combine', column_nulls + '/buckets/tasks', '', nullable,
         {'filter_include_nulls': 'true'}),
        ('same card can appear in both computed columns', overlap + '/buckets/tasks', '',
         {'Later A': [LATER_CARD], 'Later B': [LATER_CARD]}, {}),
        ('overlap first computed column', overlap + '/tasks', 'bucket_id = 0', {LATER_CARD}, {}),
        ('overlap second computed column', overlap + '/tasks', 'bucket_id = 1', {LATER_CARD}, {}),
        ('computed OR 0 then 1', strict + '/tasks', 'bucket_id = 0 || bucket_id = 1', {LATER_CARD}, {}),
        ('computed OR 1 then 0', strict + '/tasks', 'bucket_id = 1 || bucket_id = 0', {'Earlier task'}, {}),
        ('computed AND 0 then 1', strict + '/tasks', 'bucket_id = 0 && bucket_id = 1', {LATER_CARD}, {}),
        ('computed lane membership', strict + '/tasks', 'bucket_id in 0,1', set(), {}),
        ('quoted bucket text remains literal', strict + '/tasks', f"title = '{LATER_CARD}'", None, {}),
        ('quoted bucket text with real bucket condition', strict + '/tasks', f"title = '{LATER_CARD}' && bucket_id = 0", None, {}),
        *missing_place_cases(f'{root}/views/{plain}/tasks'),
    ]
    # .81 uses its first bucket equality to replace every bucket equality in
    # the expression. Rust applies each condition to its own virtual column.
    union = {LATER_CARD, 'Earlier task'}
    intentional = {
        'single computed column null option': {'Later': [LATER_CARD, 'No date'], 'Earlier': ['Earlier task']},
        'computed OR 0 then 1': union,
        'computed OR 1 then 0': union,
        'computed AND 0 then 1': set(),
        'computed lane membership': union,
        'quoted bucket text remains literal': {LATER_CARD},
        'quoted bucket text with real bucket condition': {LATER_CARD},
    }
    return cases, intentional


def missing_place_cases(path):
    all_cards = {'No date', 'Earlier task', LATER_CARD}
    cases = []
    for op, value in (('=', '3777'), ('!=', '3777'), ('in', '0,3777'), ('not in', '3777'), ('=', '0')):
        for flag, expected in (('false', set()), ('true', all_cards)):
            cases.append((f'missing physical placement {op} {value} include nulls {flag}', path,
                          f'bucket_id {op} {value}', expected, {'filter_include_nulls': flag}))
    return cases


def evaluate(api, generation, cases, intentional):
    failures = []
    checked = {'compatible': 0, 'intentional': 0}
    passed = checked.copy()
    for name, path, rule, expected, options in cases:
        group = 'intentional' if name in intentional else 'compatible'
        if generation == 'Rust' and group == 'intentional':
            expected = intentional[name]
        if expected is None:
            continue
        checked[group] += 1
        query = urlencode({**options, 'filter': rule} if rule else options)
        response = api.send(f'{path}?{query}', code=None)
        desired = expected if isinstance(expected, dict) else sorted(expected)
        if not response.ok:
            actual = f'HTTP {response.status_code}'
        elif isinstance(expected, dict):
            actual = {lane['title']: sorted(card['title'] for card in lane.get('tasks') or [])
                      for lane in response.json()['items']}
        else:
            actual = sorted(card['title'] for card in response.json()['items'])
        if actual != desired:
            failures.append(name)
            print(f'FAIL {generation} {group} {name} expected={desired} actual={actual}', flush=True)
        else:
            passed[group] += 1
    print(f'RESULT {generation} ' + ' '.join(f'{key}={passed[key]}/{checked[key]}' for key in checked), flush=True)
    assert not failures, ', '.join(failures)


def main():
    os.umask(0o077)
    verify_lab()
    with TemporaryDirectory() as work, database('a') as db:
        root = Path(work)
        files = root / 'files'
        files.mkdir()
        snapshot = root / 'reference.pgdump'
        restore(db, snapshot, dump('reference', snapshot))
        with old(db, files) as base:
            account = user(base)
            source = site(base, *account)
            cases = fixture(source, account[0])
            computed, intentional = bucket_cases(source)
            cases.extend(computed)
            evaluate(source, '.81', cases, intentional)
        with new(db, files) as base:
            evaluate(site(base, *account), 'Rust', cases, intentional)


if __name__ == '__main__':
    main()
