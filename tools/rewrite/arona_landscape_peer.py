"""Private streaming peer for replies arriving under browser dialogs."""

from http.server import ThreadingHTTPServer
import json
import re
import runpy
import ssl

shared = runpy.run_path("common")
SCREENS = ("profile", "drive", "rename", "export", "image", "floating")


class LandscapePeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = re.fullmatch(r"Deliver fixture landscape reply (profile|drive|rename|export|image|floating)\..*", prompt, re.DOTALL)
        if not match or not request.get("stream"):
            return False
        screen = match[1]
        if any(f"Landscape {prior} response finished." not in msg_text(messages, "assistant")
               for prior in SCREENS[:SCREENS.index(screen)]):
            self.send_error(400)
            return True
        self.open_stream()
        self.delta(f"Landscape {screen} response started.\n\n")
        if not shared["await_mode"]("finish-" + screen, "release-all"):
            return True
        synthetic = {"choices": [{"index": 0, "delta": {"reasoning_content": "Fixture-private-marker-1972"}}]}
        self.wfile.write(b"data: " + json.dumps(synthetic).encode() + b"\n\n")
        if screen == "profile":
            for i in range(1, 94):
                self.delta(f"Field note {i}. " + (
                    "A trail survey records the route, daylight and drainage observations across the valley. "
                    "Use the checkpoint markers to plan a later visit to the same section.\n\n"
                ))
        self.delta(f"Landscape {screen} response finished.")
        self.end_stream(4800 if screen == "profile" else 40)
        print("finished " + screen, flush=True)
        return True


def msg_text(messages, role):
    return "\n".join(message["content"] for message in messages
                     if message["role"] == role and isinstance(message.get("content"), str))


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), LandscapePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
