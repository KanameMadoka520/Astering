"""Two independent SSE conversations with controllable background completions."""

from http.server import ThreadingHTTPServer
import runpy
import ssl

shared = runpy.run_path("common")


class UnreadPeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt == "Finish the first reply in the main conversation.":
            print("first main reply", flush=True)
            self.reply(request, "The first main reply.")
            return True
        stages = {
            "Finish the second reply in the main conversation.": (
                "held second main reply", "Preparing the second main reply.", "The second main reply is complete.",
            ),
            "Finish the reply in the separate conversation.": (
                "held separate conversation reply", "Preparing the separate reply.", "The separate reply is complete.",
            ),
        }
        if prompt not in stages:
            return False
        stage, partial, final = stages[prompt]
        print(stage, flush=True)
        self.open_stream()
        self.delta(partial + "\n\n")
        if shared["await_mode"]("release-unread-race"):
            self.delta(final)
            self.end_stream(18)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), UnreadPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
