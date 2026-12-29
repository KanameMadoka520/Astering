"""Exercise reported model token counts and timing in actual transport responses."""

import json
import runpy
import ssl
import time
from http.server import ThreadingHTTPServer

common = runpy.run_path("common")


class OutputSpeedPeer(common["Peer"]):
    def frame(self, payload):
        self.wfile.write(b"data: " + json.dumps(payload).encode() + b"\n\n")
        self.wfile.flush()

    def timed_stream(self, usage, hold):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.frame({"choices": [{"index": 0, "delta": {"role": "assistant", "content": "Streaming the final "}}]})
        if hold and not common["await_mode"]("release-output-speed"):
            return
        time.sleep(0.25)
        self.frame({"choices": [{"index": 0, "delta": {"content": "fixture reply."}}]})
        self.frame({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
        if usage is not None:
            self.frame({"choices": [], "usage": usage})
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()

    def cached(self, request, messages):
        last = messages[-1]
        make = common["tool_call"]
        if last["role"] == "user":
            print("round one reported 90 cached of 100 input", flush=True)
            usage = {"prompt_tokens": 100, "completion_tokens": 10, "prompt_tokens_details": {"cached_tokens": 90}}
            tool = make("cache-discover", "find_tools", {"query": "list_projects"})
            self.reply(request, "", tool, usage_trailer=usage)
        elif last.get("tool_call_id") == "cache-discover":
            result = json.loads(last["content"])
            assert any(row["name"] == "list_projects" for row in result["tools"])
            print("round two reported 450 cached of 900 input", flush=True)
            usage = {"prompt_tokens": 900, "completion_tokens": 15, "prompt_tokens_details": {"cached_tokens": 450}}
            tool = make("cache-read", "invoke_tool", {"name": "list_projects", "arguments": {}})
            self.reply(request, "", tool, usage_trailer=usage)
        elif last.get("tool_call_id") == "cache-read":
            assert "Visible cache fixture project" in last["content"]
            assert "Other account cache fixture" not in last["content"]
            print("round three did not report a cache count", flush=True)
            self.reply(request, "The cache comparison is ready.", usage_trailer={"prompt_tokens": 100, "completion_tokens": 20})
        else:
            self.send_error(400)
        return True

    def usage_scopes(self, request, messages):
        steps = ["list_projects", "list_projects", "list_tasks", "list_tasks", "get_task", "get_task",
                 "get_project", "get_project", "list_view_tasks"]
        last = messages[-1]
        if last["role"] == "user":
            number = 1
        else:
            call_id = last.get("tool_call_id", "")
            assert call_id.startswith("usage-scope-")
            number = int(call_id.removeprefix("usage-scope-")) + 1
            data = json.loads(last["content"])
            if number % 2 == 0:
                assert [item["name"] for item in data["tools"]] == [steps[number - 2]]
            elif number == 3:
                assert any(item["title"] == "Usage fixture project" for item in data["items"])
            elif number == 5:
                assert any(item["title"] == "Usage fixture task" for item in data["items"])
            elif number == 7:
                assert data["title"] == "Usage fixture task"
            elif number == 9:
                assert data["title"] == "Usage fixture project" and data["views"]
        assert 1 <= number <= 10
        print(f"recorded scope request {number}", flush=True)
        if number == 10:
            self.open_stream()
            self.delta("Compiling the tenth result.")
            if common["await_mode"]("finish-usage-scopes"):
                self.frame({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
                self.frame({"choices": [], "usage": {"prompt_tokens": 140000}})
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()
            return True
        inputs = [120000] * 7 + [133090, 135029]
        outputs = [0] + [810] * 7 + [640]
        usage = {"prompt_tokens": inputs[number - 1], "completion_tokens": outputs[number - 1]}
        if number in (1, 9):
            usage["prompt_tokens_details"] = {"cached_tokens": 0 if number == 1 else 120000}
        call = common["tool_call"]
        reference = f"usage-scope-{number}"
        name = steps[number - 1]
        if number % 2 == 1:
            tool = call(reference, "find_tools", {"query": name})
        else:
            def found(round_number, title):
                data = next(json.loads(message["content"]) for message in messages
                            if message.get("tool_call_id") == f"usage-scope-{round_number}")
                return next(item["id"] for item in data["items"] if item["title"] == title)

            args = {}
            if number in (4, 8):
                args["project_id" if number == 4 else "id"] = found(2, "Usage fixture project")
            elif number == 6:
                args["id"] = found(4, "Usage fixture task")
            tool = call(reference, "invoke_tool", {"name": name, "arguments": args})
        self.reply(request, "", tool, usage_trailer=usage)
        return True

    def branch_request(self, request, messages, prompt):
        if prompt == "Inspect ten requests while their usage is recorded." and request.get("stream") is True:
            return self.usage_scopes(request, messages)
        if prompt == "Read the visible projects and compare the cache." and request.get("stream") is True:
            return self.cached(request, messages)
        if prompt == "Measure the reply after an earlier tool round." and request.get("stream") is True:
            if messages[-1]["role"] == "user":
                time.sleep(1.2)
                tool = common["tool_call"]("speed-discover", "find_tools", {"query": "list_projects"})
                print("the earlier tool round reported its own output", flush=True)
                self.reply(request, "", tool, usage_trailer={"prompt_tokens": 25, "completion_tokens": 999})
                return True
            result = json.loads(messages[-1]["content"])
            if messages[-1].get("tool_call_id") != "speed-discover" or not result.get("tools"):
                self.send_error(400)
                return True
            print("the final streamed reply reported separate visible and reasoning counts", flush=True)
            self.timed_stream({
                "prompt_tokens": 280, "completion_tokens": 101,
                "completion_tokens_details": {"reasoning_tokens": 25},
            }, hold=True)
            return True
        if prompt == "Measure the non-streaming reply." and not request.get("stream"):
            time.sleep(0.25)
            response = json.dumps({
                "choices": [{"message": {"role": "assistant", "content": "The non-streaming fixture reply."},
                             "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 280, "completion_tokens": 101},
            }).encode()
            print("a non-streaming request reported its own elapsed time and output", flush=True)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)
            return True
        if prompt == "Reply without reporting output tokens." and request.get("stream") is True:
            print("the last response reported input only", flush=True)
            self.timed_stream({"prompt_tokens": 280}, hold=False)
            return True
        return False


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), OutputSpeedPeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
