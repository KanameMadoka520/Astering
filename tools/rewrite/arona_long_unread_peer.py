"""Private model for a many-turn conversation gaining an unread long reply."""

from http.server import ThreadingHTTPServer
import re
import runpy
import ssl

common = runpy.run_path("common")


class LongUnreadPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Write fixture survey checkpoint (\d+)\.", prompt)
        if match and 1 <= int(match[1]) <= 12:
            index = int(match[1])
            print(f"saved historic turn {index}", flush=True)
            self.reply(request, f"Fixture survey record {index}.\n\n" + (
                "The trail observations cover wind, tide, shore access and earlier survey checks. "
                "Keep these notes linked to the checkpoint for later reading.\n\n"
            ) * 5)
            return True
        if prompt != "Write the full unread survey conclusion.":
            return False
        print("new long reply started", flush=True)
        self.open_stream()
        self.delta("The unread survey report has begun.\n\n")
        if not common["await_mode"]("finish-long-unread", "stop"):
            return True
        for index in range(1, 66):
            self.delta(
                f"Survey segment {index}. This synthetic report reviews the shoreline approach, timing and tide. "
                "The next section records how to compare the field markers with the earlier survey checkpoints.\n\n"
            )
        self.delta("This is the end of the unread survey report.")
        self.end_stream(3480)
        print("new long reply reached its conclusion", flush=True)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), LongUnreadPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
