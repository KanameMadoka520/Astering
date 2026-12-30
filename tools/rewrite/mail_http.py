"""Loopback-only fake SMTP. No user address, links or credentials in logs."""
from email.parser import BytesParser
from email.policy import default
from pathlib import Path
from queue import Queue
from socketserver import StreamRequestHandler, ThreadingTCPServer
from threading import Thread
from urllib.parse import urlparse, parse_qs
from secrets import token_urlsafe
import os
import tempfile
from restore import database, dump, restore, verify_lab, new, psql, out
from roundtrip import clients


class Relay(StreamRequestHandler):
    def handle(self):
        def answer(value):
            self.wfile.write(value+b'\r\n')
        answer(b'220 localhost')
        self.request.settimeout(8)
        while line := self.rfile.readline(2048):
            if line.startswith(b'EHLO'):
                answer(b'250-localhost\r\n250 8BITMIME')
            elif line.startswith(b'MAIL FROM:<sender@example.test>') or line.startswith((
                    b'RCPT TO:<guest@example.test>', b'RCPT TO:<reader-next@example.test>',
                    b'RCPT TO:<editor-next@example.test>')):
                answer(b'250 OK')
            elif line == b'DATA\r\n':
                answer(b'354 go')
                contents=bytearray()
                while line := self.rfile.readline(4096):
                    if line==b'.\r\n':
                        break
                    contents+=line
                    assert len(contents)<32768
                self.server.queue.put(BytesParser(policy=default).parsebytes(contents))
                answer(b'250 accepted')
            elif line == b'QUIT\r\n':
                answer(b'221 bye')
                return
            else:
                answer(b'550 unexpected')
                return


def test(db, files):
    with ThreadingTCPServer(('127.0.0.1',0),Relay) as smtp:
        smtp.queue=Queue()
        forward=Thread(target=smtp.serve_forever,daemon=True)
        forward.start()
        out(*psql, db, '-c', "UPDATE users SET email='guest@example.test' WHERE username='visitor'")
        # Seed pending requests predating the test. Exercise real delivery and
        # cancellation without shortening the new-address resend cooldown.
        out(*psql,db,'-c',"UPDATE users SET pending_email=username||'-next@example.test' WHERE username IN ('reader','editor')")
        try:
            with new(db,files,local_smtp=smtp.server_address[1],cloud_probe=True) as base:
                req,owner,reader,editor,guest=clients(base)
                assert len(req('/info')['available_migrators'])==8
                for provider,host in [('trello','trello.com'),('microsoft-todo','login.microsoftonline.com'),('todoist','app.todoist.com')]:
                    path='/migration/'+provider
                    state=req(path+'/status')
                    assert state['id'] == 0 and not state['error_kind']
                    u=req(path+'/auth')['url']
                    q=parse_qs(urlparse(u).query)
                    assert 'fixture-not-in-url' not in u
                    assert urlparse(u).hostname==host
                    if provider=='trello':
                        assert q['scope']==['read'] and q['expiration']==['1hour']
                        q=parse_qs(urlparse(q['return_url'][0]).query)
                    else:
                        assert q['code_challenge_method']==['S256']
                    # Never send a valid callback. No external API receives a code.
                    req(path+'/migrate', {'code':'synthetic','state':q['state'][0]},who=editor,status=400)
                    req(path+'/migrate', {'code':'synthetic','state':'not-issued'},status=400)
                    for user in [owner, editor]:
                        assert req(path+'/status',who=user)==state
                print('Three conditional authorizations and account isolation passed.',flush=True)
                def receive(recipient='guest@example.test'):
                    message=smtp.queue.get(timeout=12)
                    assert message['To'].addresses[0].addr_spec==recipient
                    assert message['From'].addresses[0].addr_spec=='sender@example.test'
                    assert 'Astering' in message['Subject']
                    return message.get_body(preferencelist=('plain',)).get_content()
                request='/user/password/token'
                assert req(request,{'email':'missing@example.test'},status=404)['code']==1005
                assert smtp.queue.empty()
                req(request,{'email':'guest@example.test'})
                body=receive()
                assert '#userPasswordReset=' in body
                token=body.split('#userPasswordReset=')[1].split()[0]
                data={'token':token,'new_password':token_urlsafe(24)}
                reset=base+'/v2/user/password/reset'
                r=owner.post(reset,json=data,timeout=12)
                assert r.status_code==200,r.status_code
                assert owner.post(reset,json=data,timeout=10).status_code in (400,401,404,412)
                assert guest.get(base+'/v2/user',timeout=10).status_code in (401,403)
                changed=receive()
                assert token not in changed and 'password' in changed.lower()
                # Login after password reset. The session used to request the
                # reset must remain unusable while the newer one can cancel.
                r=guest.post(base+'/v2/login',json={'username':'visitor','password':data['new_password']},timeout=12)
                assert r.status_code==200
                guest.headers['Authorization']='Bearer '+r.json()['token']
                proof={'password':data['new_password']}
                path='/user/deletion/'
                req(path+'request',proof,who=guest,status=204)
                message=receive()
                assert '#accountDeletionConfirm=' in message
                confirm={'token':message.split('#accountDeletionConfirm=')[1].split()[0]}
                assert req(path+'confirm',confirm,who=reader,status=403)['code']==1029
                req(path+'confirm',confirm,who=guest,status=204)
                assert req(path+'confirm',confirm,who=guest,status=400)['code']==1028
                pending="SELECT count(*) FROM users WHERE username='visitor' AND deletion_scheduled_at IS NOT NULL"
                assert out(*psql,db,'-c',pending)=='1'
                req(path+'cancel',proof,who=guest,status=204)
                assert out(*psql,db,'-c',pending)=='0' and smtp.queue.empty()
                export='/user/export'
                assert req(export,who=guest) is None
                req(export+'/request',proof,who=guest)
                message=receive()
                assert '/user/export/download' in message and '7 days' in message
                assert '?' not in message and '#' not in message and data['new_password'] not in message
                record=req(export,who=guest)
                assert record['size']>0 and record['id']>0
                assert req(export,who=reader) is None
                req(export+'/download',dict(password=os.environ['LAB_LOGIN']),who=reader,status=404)
                download=guest.post(base+'/v2'+export+'/download',json=proof,timeout=12)
                assert download.status_code==200 and download.content.startswith(b'PK')
                assert len(download.content)==record['size'] and smtp.queue.empty()
                print('PASS export ready email, private status and authenticated download',flush=True)
                print('PASS deletion email, owner check, replay and cancellation',flush=True)
                print('Loopback SMTP delivery, single-use reset and session revocation passed.',flush=True)
            # Password recovery and pending email changes are independent
            # fixtures. Each runs with a real, unmodified public throttle.
            operator = int(out(*psql, db, '-c', "SELECT id FROM users WHERE username='mapper'"))
            with new(db,files,local_smtp=smtp.server_address[1],operator=operator,mail_settings_admin=True) as base:
                req,owner,reader,editor=clients(base,('mapper','reader','editor'))
                mail = '/system/mail-settings'
                revision = req(mail)['revision']
                payload = {'recipient': 'guest@example.test', 'revision': revision}
                req(mail+'/test', payload, who=reader, status=403)
                req(mail+'/test', {**payload, 'revision': revision + 1}, status=409)
                req(mail+'/test', {**payload, 'recipient': 'guest@example.test\nBcc: other@example.test'}, status=422)
                assert smtp.queue.empty()
                req(mail+'/test', payload, status=204)
                assert 'This is a test email' in receive()
                req(mail+'/test', payload, status=429)
                assert smtp.queue.empty()
                assert req(mail)['revision'] == revision
                print('PASS SMTP test: role, revision, valid recipient, actual relay acceptance and cooldown', flush=True)
                url='/user/settings/email'
                for who,name,confirm in [(reader,'reader',False),(editor,'editor',True)]:
                    target=name+'-next@example.test'
                    previous=req('/user',who=who)['email']
                    req(url+'/resend',method='POST',who=who)
                    message=receive(target)
                    assert '#userEmailConfirm=' in message
                    proof={'token':message.split('#userEmailConfirm=')[1].split()[0]}
                    if confirm:
                        req('/user/confirm',proof,who=who)
                    else:
                        req(url,method='DELETE',who=who)
                    assert req('/user/confirm',proof,who=who,status=412)['code']==1010
                    profile=req('/user',who=who)
                    assert profile['email']==(target if confirm else previous)
                    assert not profile.get('pending_email')
                print('PASS pending address, confirmation mail, cancellation and consumed links',flush=True)
            with new(db,files,local_smtp=smtp.server_address[1],operator=operator,mail_settings_admin=True) as base:
                req,owner,reader,editor=clients(base,('mapper','reader','editor'))
                r = owner.post(base+'/v2'+mail+'/test', json={
                    'revision': revision, 'recipient': 'rejected@example.test',
                }, headers={'Accept-Language': 'zh-CN'}, timeout=12)
                assert r.status_code == 502 and '中继没有确认' in r.json()['detail']
                assert 'rejected@example.test' not in r.text and smtp.queue.empty()
        finally:
            smtp.shutdown()
            forward.join(5)


if __name__=='__main__':
    os.umask(0o077)
    verify_lab()
    with tempfile.TemporaryDirectory() as work, database('a') as db:
        files=Path(work)/'files'
        files.mkdir()
        data=Path(work)/'base'
        restore(db,data,dump('reference',data))
        test(db,files)
