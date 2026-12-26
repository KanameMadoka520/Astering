"""Private Compose deployment. Re-run after recreation to verify persistent volumes."""
from ipaddress import ip_address
from urllib.parse import urlparse
import os
import re
import requests

origin=os.environ["PREVIEW_ORIGIN"]
parsed=urlparse(origin)
assert parsed.scheme=="http" and parsed.port==3456 and ip_address(parsed.hostname).is_private
client=requests.Session()
client.trust_env=False


def call(path,body=None,files=None,status=200):
    method="POST" if files or body is not None else "GET"
    result=client.request(method,origin+path,json=body,files=files,timeout=20,allow_redirects=False)
    assert result.status_code==status,(method,path,status,result.status_code)
    return result


assert call("/health").json()['status']=="OK"
html=call('/projects/3/8')
assert '<title>Astering</title>' in html.text
asset=re.search('src="(/assets/[^"]+\\.js)"',html.text).group(1)
assert "immutable" in call(asset).headers['Cache-Control']
assert call('/api/v2/info').json()['auth']['local']['registration_enabled'] is False
call('/api/v2/register',{},status=404)
call('/api/v2/projects',status=401)
call('/api/v1/projects',status=401)
print("Static and private response boundaries passed.")
actor=call('/api/v2/login',{"username":"preview","password":os.environ["PREVIEW_LOGIN"]}).json()
client.headers['Authorization']='Bearer '+actor['token']
account=call('/api/v2/user').json()
assert account['username']=='preview' and not account.get('is_admin')
inbox=next(p for p in call('/api/v1/projects').json() if p['id']>0)
tasks='/projects/'+str(inbox['id'])+'/tasks'
title='Container verification'
payload=b'Persistent file across process and container changes.\n'
existing=next((x for x in call('/api/v2'+tasks).json()['items'] if x['title']==title),None)
task=existing or call('/api/v2'+tasks,{'title':title},status=201).json()
path='/tasks/'+str(task['id'])
assert call('/api/v1'+path).json()['title']==title
links=call('/api/v1'+path+'/attachments').json()
if not links:
    uploaded=call('/api/v2'+path+'/attachments',files={'files':('sample.txt',payload)},status=201).json()
    links=uploaded['success']
assert len(links)==1
file=links[0]
assert call('/api/v1'+path+'/attachments/'+str(file['id'])).content==payload
assert call('/api/v2/drive/files/'+str(file['file']['id'])+'/download').content==payload
call('/api/v2/logout',{})
print("Non-admin login, persistent task, attachment and drive bytes passed.", "reused" if existing else "created")
