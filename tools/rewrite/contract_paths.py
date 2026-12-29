"""Expand SDK paths using synthetic values for local contract checks."""
import re

# Public metadata shared by v1 and v2. These are additions to the old schema,
# never a reason to ignore a missing field or a changed capability value.
NATIVE_GUARDS = frozenset({
    'routine_check_in_guards', 'routine_progress_guards',
    'conversation_history_window',
    'task_creation_receipts', 'automation_creation_receipts', 'creation_receipt_paths',
})
NATIVE_FIELDS = NATIVE_GUARDS | {'astering_modules'}


def verify_guards(data):
    for field in NATIVE_GUARDS:
        assert data[field] is True, field


def withheld(p):
    return 'unsplash' in p or '/auth/openid/' in p or bool(re.match('/migration/(todoist|trello|microsoft-todo)/',p))


def concrete(s):
    s=s.replace('{entitykind}','tasks').replace(':entitykind','tasks')
    s=s.replace('{entity}','task').replace(':entity/','task/')
    s=s.replace('{relationKind}','related').replace(':relationKind','related')
    return re.sub(r'\{[^}]+\}|:[a-zA-Z]+','17',s)
