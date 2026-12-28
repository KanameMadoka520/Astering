"""Return links between the two real chats created by the browser fixture."""

import re
import runpy
import ssl
from http.server import ThreadingHTTPServer
from uuid import UUID

common = runpy.run_path("common")


class ChatNavigationPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt == "First visit draft.":
            print("first visit chat received its draft", flush=True)
            self.reply(request, "The first chat reply is ready.")
            return True
        fixture = re.fullmatch(r"Link to the (first|second) conversation ([0-9a-f-]{36})\.", prompt)
        if not fixture:
            return False
        destination, chat = fixture.groups()
        try:
            chat = UUID(chat)
        except ValueError:
            self.send_error(400)
            return True
        label = "Return to first conversation" if destination == "first" else "Open second conversation"
        print(f"returned the link to the {destination} conversation", flush=True)
        self.reply(request, f"[{label}](/ai?chat={chat})")
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), ChatNavigationPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
