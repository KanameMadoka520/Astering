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
                print('Loopback SMTP delivery, single-use reset and session revocation passed.',flush=True)
            # Password recovery and pending email changes are independent
            # fixtures. Each runs with a real, unmodified public throttle.
            with new(db,files,local_smtp=smtp.server_address[1]) as base:
                req,owner,reader,editor=clients(base,('mapper','reader','editor'))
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
