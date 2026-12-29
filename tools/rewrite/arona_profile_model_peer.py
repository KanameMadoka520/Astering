"""The second isolated model connection for the named scenario journey."""

from http.server import ThreadingHTTPServer
import runpy
import ssl

common = runpy.run_path("common")


class SavedModel(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt != "Use the saved review model.":
            return False
        assert messages[-1]["role"] == "user" and request.get("stream")
        print("the saved alternate connection received the one real model request", flush=True)
        self.reply(request, "The saved review model answered.")
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), SavedModel)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
