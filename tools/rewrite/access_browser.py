"""Browser mail roundtrip. Disposable database, local SMTP, no external browser traffic."""
import os
from pathlib import Path
import tempfile
from threading import Thread
from queue import Queue, Empty
from socketserver import ThreadingTCPServer
import subprocess as sp
from restore import ROOT,verify_lab,database,new,restore,dump
from mail_http import Relay


def journey():
    verify_lab()
    os.umask(0o077)
    with tempfile.TemporaryDirectory() as work, database("a") as db:
        files=Path(work)/'files'
        files.mkdir()
        data=Path(work)/'base'
        restore(db,data,dump('reference',data))
        with ThreadingTCPServer(('127.0.0.1',0),Relay) as smtp:
            smtp.queue=Queue()
            forward=Thread(target=smtp.serve_forever,daemon=True)
            forward.start()
            try:
                with new(db,files,local_smtp=smtp.server_address[1],account_preview=True) as base:
                    origin=base.removesuffix('/api')
                    with sp.Popen(['node','tests/access.mjs'],cwd=ROOT/'web',env={**os.environ,'LAB_ORIGIN':origin},text=True,stdin=sp.PIPE) as browser:
                        try:
                            for key in ['userEmailConfirm','userPasswordReset',None]:
                                for _ in range(100):
                                    if browser.poll() is not None:
                                        raise RuntimeError("Browser stopped before expected mail")
                                    try:
                                        message=smtp.queue.get(timeout=0.5)
                                        break
                                    except Empty:
                                        pass
                                else:
                                    raise TimeoutError("Expected account email")
                                text=message.get_body(preferencelist=('plain',)).get_content()
                                if key is not None:
                                    link=next(word for word in text.split() if word.startswith(origin+'/#'+key+'='))
                                    print(link,file=browser.stdin,flush=True)
                            assert browser.wait(65)==0
                        finally:
                            if browser.poll() is None:
                                browser.terminate()
            finally:
                smtp.shutdown()
                forward.join(5)


if __name__=="__main__":
    journey()
