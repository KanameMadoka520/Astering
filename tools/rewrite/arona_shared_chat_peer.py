"""An isolated model stream which can only finish if the test releases it."""

from http.server import ThreadingHTTPServer
import runpy
import ssl

shared = runpy.run_path("common")


class SharedChatPeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        if not request.get("stream"):
            return False
        if prompt == "Confirm the first shared reply.":
            print("initial shared reply", flush=True)
            self.reply(request, "The first shared reply was saved.")
        elif prompt == "Hold this shared reply for a transfer of access.":
            self.open_stream()
            self.delta("The shared reply is still underway.")
            print("revoked stream running", flush=True)
            if shared["await_mode"]("finish"):
                try:
                    self.delta("The obsolete grant should never deliver this text.")
                    self.end_stream(22)
                except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
                    pass
        elif prompt == "Keep this draft until I choose the new grant.":
            print("newly granted reply", flush=True)
            self.reply(request, "The draft reached the newly authorized model once.")
        else:
            return False
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), SharedChatPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
