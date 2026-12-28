"""Private chat/search peer supplying bounded protocol-defined citations."""

from http.server import ThreadingHTTPServer
import json
import runpy
import ssl

shared = runpy.run_path("common")
REFERENCE = "https://arona-references.invalid"
PROMPT = "Compare the two fixture public route reports. Private draft marker stays out of search."
QUERIES = ("Public route survey reports", "Public route survey follow-up")


def citation(title, url):
    return {"type": "url_citation", "url_citation": {"title": title, "url": url, "cited_text": "Synthetic source excerpt."}}


class SourcesPeer(shared["Peer"]):
    def branch_request(self, request, messages, prompt):
        if "web_search_options" in request:
            if any(prompt.endswith("Query: " + query) for query in QUERIES) and "Private draft marker" not in prompt:
                self.native_search(prompt.endswith(QUERIES[1]))
            else:
                self.send_error(400)
            return True
        if prompt != PROMPT:
            return False
        last = messages[-1]
        if last["role"] != "tool":
            visible = {tool["function"]["name"] for tool in request.get("tools", [])}
            if "web_search" not in visible:
                self.send_error(400)
                return True
            self.reply(request, "", shared["tool_call"]("sources-1", "web_search", {"query": QUERIES[0]}))
            return True
        step = last.get("tool_call_id")
        receipt = json.loads(last["content"])
        expected = [REFERENCE + "/first"] if step == "sources-1" else [REFERENCE + "/first", REFERENCE + "/second"]
        actual = [source.get("url") for source in receipt.get("sources", [])]
        if receipt.get("verified") is not True or actual != expected:
            print("search receipt incomplete", flush=True)
            self.send_error(400)
            return True
        if step == "sources-1":
            self.reply(request, "", shared["tool_call"]("sources-2", "web_search", {"query": QUERIES[1]}))
        elif step == "sources-2":
            print("chat received both verified search receipts", flush=True)
            self.open_stream()
            self.delta("The two reports were compared.\n\n")
            if shared["await_mode"]("finish-sources"):
                self.delta(f"[Final public report]({REFERENCE}/final)")
                usage = {
                    "prompt_tokens": 3200, "completion_tokens": 56, "total_tokens": 3256,
                    "prompt_tokens_details": {"cached_tokens": 2100},
                }
                chunk = {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}], "usage": usage}
                self.wfile.write(b"data: " + json.dumps(chunk).encode() + b"\n\ndata: [DONE]\n\n")
        else:
            self.send_error(400)
        return True

    def native_search(self, second):
        annotations = [citation("First public survey", REFERENCE + "/first")]
        if second:
            annotations.append(citation("Second public survey", REFERENCE + "/second"))
        else:
            annotations.extend([annotations[0], citation("Unsafe fixture citation", "javascript:void(0)")])
        self.open_stream()
        chunk = {"choices": [{"index": 0, "delta": {
            "role": "assistant", "content": "Synthetic public route observations.",
            "annotations": annotations, "search_entry_point": "<svg>Provider fixture card never shown</svg>",
        }}]}
        self.wfile.write(b"data: " + json.dumps(chunk).encode() + b"\n\n")
        self.end_stream(22)
        print("second protocol citation reply" if second else "first protocol citation reply", flush=True)


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = shared["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), SourcesPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
