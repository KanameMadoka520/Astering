"""Race two team administrators. Only a single matching version may commit."""
from concurrent.futures import ThreadPoolExecutor
from http_lab import owner, editor, visitor, call, base

team = '/teams/' + str(call('/teams', {'name': '冬令营协作组'})['id'])
url = base+team
member = url+'/members/editor'
assert isinstance(call('/info')['public_teams_enabled'], bool)

def tag():
    response = owner.get(url,timeout=10)
    response.raise_for_status()
    return {'If-Match': response.headers['ETag']}

initial = tag()
assert owner.post(url+'/members',json=dict(username='editor'),headers=initial,timeout=10).status_code==201
present = tag()
assert initial != present
assert visitor.get(url,timeout=10).status_code==403
assert editor.post(member+'/admin',json={},headers=present,timeout=10).status_code==403
def promote(_):
    return owner.post(member+'/admin',json={},headers=present,timeout=15).status_code
with ThreadPoolExecutor(max_workers=2) as executor:
    assert sorted(executor.map(promote,range(2))) == [200,412]
assert call(team, auth=editor)['max_permission']==2
assert owner.delete(member, headers=present, timeout=10).status_code==412
assert owner.delete(url, headers=present, timeout=10).status_code==412
for method in ('PUT','PATCH'):
    assert owner.request(method,url,json={'name':'stale'},headers=present,timeout=10).status_code==412
assert owner.put(url,json={'name':'夜间协作组'},headers=tag(),timeout=10).status_code==200
assert owner.delete(member,headers=tag(),timeout=10).status_code==204
assert owner.delete(url,headers=tag(),timeout=10).status_code==204
print('Team: conditional add/edit/remove/delete, concurrent toggle 200/412, denied non-admin, role re-read OK')
