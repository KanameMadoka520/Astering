"""Send two synthetic chat replies, with finalization controlled by the browser test."""

from http.server import ThreadingHTTPServer
import runpy
import ssl

shared = runpy.run_path("common")
replies = {
    "Read the open reply when it is finished.": ("open", "The open reply is underway."),
    "Finish this reply with the panel closed.": ("hidden", "The hidden reply is underway."),
}


class AloudPeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt not in replies or not request.get("stream"):
            return False
        name, start = replies[prompt]
        self.open_stream()
        self.delta(start)
        print(f"{name} reply running", flush=True)
        if shared["await_mode"](f"release-{name}", "finish"):
            self.delta("\n\n[View the report](https://link.example.invalid/path).\n\n```text\nInternal code specimen\n```")
            self.end_stream(22)
            print(f"{name} reply completed", flush=True)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), AloudPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
