"""Expand SDK paths using synthetic values for local contract checks."""
import re


def withheld(p):
    return 'unsplash' in p or '/auth/openid/' in p or bool(re.match('/migration/(todoist|trello|microsoft-todo)/',p))


def concrete(s):
    s=s.replace('{entitykind}','tasks').replace(':entitykind','tasks')
    s=s.replace('{entity}','task').replace(':entity/','task/')
    s=s.replace('{relationKind}','related').replace(':relationKind','related')
    return re.sub(r'\{[^}]+\}|:[a-zA-Z]+','17',s)
