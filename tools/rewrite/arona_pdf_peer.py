"""Render a real isolated conversation with selectable Chinese text and private images."""

from http.server import ThreadingHTTPServer
import runpy
import ssl

shared = runpy.run_path("common")


class PdfPeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        if not prompt.startswith("请保留可检索的中文"):
            return False
        content = next(message["content"] for message in reversed(messages) if message["role"] == "user")
        count = sum(part["type"] == "image_url" for part in content)
        if count != 2:
            self.send_error(400)
            return True
        print("PDF fixture turn received two original private images", flush=True)
        self.reply(
            request,
            "# 中文检索记录\n\n可选文字保留。\n\n| 字段 | 状态 |\n|---|---|\n| 图文 | 已核对 |\n\n"
            "![远程图片](https://media.example.invalid/blocked.png)",
        )
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), PdfPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
