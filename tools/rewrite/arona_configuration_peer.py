"""Check that a composed browser configuration reaches the genuine model turn."""

import json
import runpy
import ssl
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")
tool_call = common["tool_call"]


class ConfiguredPeer(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        if prompt != "Confirm the composed runtime configuration.":
            return False
        last = messages[-1]
        tools = {row["function"]["name"] for row in request.get("tools", [])}
        server = "arona-layout-remote"
        if "find_mcp_tools" not in tools or "delegate_tasks" in tools:
            self.send_error(400)
        elif last["role"] == "user":
            print("configured model requested the chosen private ledger", flush=True)
            self.reply(request, "", tool_call("layout-ledger", "find_mcp_tools", {"server_id": server}))
        elif last.get("tool_call_id") == "layout-ledger":
            catalogue = json.loads(last["content"]).get("discovery", {})
            names = [entry["name"] for entry in catalogue.get("tools", [])]
            if catalogue.get("server_id") != server or names != ["first", "second"]:
                self.send_error(400)
                return True
            print("configured model received the genuine private catalogue", flush=True)
            self.open_stream()
            self.delta("The private ledger catalogue is ready.\n\n")
            if common["await_mode"]("release-configuration"):
                self.delta("The composed model and tool scope were applied.")
                self.end_stream(22)
        else:
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), ConfiguredPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
