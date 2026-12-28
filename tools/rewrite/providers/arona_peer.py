"""OpenAI-compatible peer for synthetic Arona workflows inside the isolated network."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import ssl
import time

TOKEN = Path("token").read_text()
DOMAIN = Path("domain").read_text() if Path("domain").is_file() else "models.example.invalid"
PUBLIC_NOTE = "Field log verified by the assistant."
RESULT = "The field log was updated while you were away."
FIRST = "Record the first checkpoint marker."
SECOND = "Record the second checkpoint marker."
USE_SUMMARY = "Use the compacted checkpoint."
RECOVER = "Recover this branch and return a long answer."
FIRST_REPLY = "Checkpoint one records the amber trail."
SECOND_REPLY = "Checkpoint two records the cobalt river."
SUMMARY = "Compact trail summary includes amber and cobalt checkpoints."
LONG_START = "Streaming the recovered branch answer."
LONG_END = "End of the long branch answer."
STEER = "Start the steerable survey briefing."
STEER_FIRST = "Use the north trail for the survey."
STEER_SECOND = "Keep the original timing and budget."
STEER_FINAL = "The final survey keeps the timing and budget and uses the north trail."
COMPASS_TITLE = "New fixture compass entry"
COMPASS_CONTENT = "<p>A verified observation from the isolated model.</p>"
COMPASS_FINAL = "The compass entry is now in the open library."
AUTOMATION_TASK = "Created by the unattended fixture automation"
AUTOMATION_DONE = "The stored approval scope allowed the task to be created."
AUTOMATION_REFUSED = "The automation could not write outside its saved project scope."


def tool_call(call_id, name, arguments):
    return {
        "id": call_id, "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments)},
    }


def await_mode(*values):
    for _ in range(350):
        if Path("mode").read_text() in values:
            return True
        time.sleep(0.1)
    return False


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, request, answer, tool=None, *, finish_reason=None, usage_trailer=None):
        message = {"role": "assistant", "content": answer}
        finish = finish_reason or ("tool_calls" if tool else "stop")
        if request.get("stream"):
            if tool:
                message["tool_calls"] = [dict(tool, index=0)]
            frames = [
                {"choices": [{"index": 0, "delta": message}]},
                {
                    "choices": [{"index": 0, "delta": {}, "finish_reason": finish}],
                },
            ]
            if usage_trailer is None:
                frames[-1]["usage"] = {"prompt_tokens": 240, "completion_tokens": 22, "total_tokens": 262}
            else:
                frames.append({"choices": [], "usage": usage_trailer})
            payload = b"".join(b"data: " + json.dumps(frame).encode() + b"\n\n" for frame in frames)
            payload += b"data: [DONE]\n\n"
        else:
            if tool:
                message["tool_calls"] = [tool]
            payload = json.dumps({"choices": [{"message": message, "finish_reason": finish}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if request.get("stream") else "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        if not (
            self.connection.approved and self.headers.get("Host") == DOMAIN + ":8443"
            and self.headers.get("Authorization") == "Bearer " + TOKEN
            and self.path == "/v1/chat/completions"
        ):
            self.send_error(403)
            return
        size = int(self.headers.get("Content-Length", "0"))
        if not 0 < size < 128 * 1024:
            self.send_error(400)
            return
        request = json.loads(self.rfile.read(size))
        if request.get("model") != "arona-lab":
            print("wrong fixture model", flush=True)
            self.send_error(400)
            return
        messages = request["messages"]
        prompt = next((msg["content"] for msg in reversed(messages) if msg["role"] == "user"), "")
        if isinstance(prompt, list):
            prompt = "\n".join(part["text"] for part in prompt if part.get("type") == "text")
        if (
            self.branch_request(request, messages, prompt)
            or self.steering_request(request, messages, prompt)
            or self.automation_request(request, messages, prompt)
            or self.compass_request(request, messages, prompt)
            or self.board_request(request, messages, prompt)
            or self.tasks_request(request, messages, prompt)
            or self.background_request(request, messages, prompt)
        ):
            return
        match = re.search(r"Update fixture note (\d+) from revision (\d+)\.", prompt)
        if not match:
            print("fixture prompt missing", flush=True)
            self.send_error(400)
            return
        article, revision = map(int, match.groups())
        last = messages[-1]
        if last["role"] != "tool":
            names = {tool["function"]["name"] for tool in request.get("tools", [])}
            if "find_tools" not in names or "create_task" in names:
                self.send_error(400)
                return
            print("note discovery", flush=True)
            self.reply(request, "", tool_call("find-note", "find_tools", {"query": "update_note"}))
            return
        receipt = json.loads(last["content"])
        if last.get("tool_call_id") == "find-note":
            if not (
                receipt.get("transport") == "invoke_tool_v1"
                and [tool["name"] for tool in receipt["tools"]] == ["update_note"]
            ):
                self.send_error(400)
                return
            print("proposal", flush=True)
            arguments = dict(id=article, expected_revision=revision, content=PUBLIC_NOTE)
            self.reply(request, "I will update the requested field log.",
                       tool_call("edit-note", "invoke_tool", {"name": "update_note", "arguments": arguments}))
            return
        note = receipt.get("note", {})
        if not (
            last.get("tool_call_id") == "edit-note"
            and receipt.get("verified") is True and receipt.get("success") is True
            and receipt.get("note_id") == article and note.get("revision") == revision + 1
            and "content" not in note
        ):
            print("invalid note receipt", flush=True)
            self.send_error(400)
            return
        print("verified note receipt", flush=True)
        if await_mode("release"):
            self.reply(request, RESULT)
        else:
            self.send_error(504)

    def branch_request(self, request, messages, prompt):
        if messages[0]["content"].startswith("Summarize earlier turns for continuity"):
            history = json.loads(prompt)
            if not (
                not request.get("tools") and not history["previous"]
                and all(part in history["batch"] for part in (FIRST, FIRST_REPLY, SECOND, SECOND_REPLY))
            ):
                self.send_error(400)
            elif (mode := Path("mode").read_text()) in ("limit-summary", "no-summary-usage"):
                first = "12000 characters." in messages[0]["content"]
                if mode == "no-summary-usage":
                    print("summary hit the output limit without usage", flush=True)
                    usage = {}
                else:
                    print("summary hit the output limit with " + ("both counters" if first else "input only"), flush=True)
                    usage = {"prompt_tokens": 0, "completion_tokens": 4096} if first else {"prompt_tokens": 200}
                self.reply(request, "Undelivered synthetic summary fragment.", finish_reason="length", usage_trailer=usage)
            elif await_mode("release-summary", "finish-long"):
                print("summary produced from stored turns", flush=True)
                self.reply(request, SUMMARY)
            else:
                self.send_error(504)
            return True
        if prompt == FIRST:
            print("first checkpoint", flush=True)
            self.reply(request, FIRST_REPLY)
            return True
        if prompt == SECOND:
            historic = {message["content"] for message in messages[:-1]}
            if not {FIRST, FIRST_REPLY} <= historic:
                self.send_error(400)
                return True
            print("second checkpoint reused the first turn", flush=True)
            self.reply(request, SECOND_REPLY)
            return True
        if prompt == USE_SUMMARY:
            historic = [message["content"] for message in messages[:-1]]
            if not (
                any(text.endswith(SUMMARY) for text in historic)
                and not any(text in {FIRST, FIRST_REPLY, SECOND, SECOND_REPLY} for text in historic)
            ):
                self.send_error(400)
                return True
            print("compacted checkpoint reused", flush=True)
            self.reply(request, "The compacted checkpoint supplied both markers.")
            return True
        if prompt != RECOVER:
            return False
        historic = {message["content"] for message in messages[:-1]}
        if not (
            {FIRST, FIRST_REPLY} <= historic
            and historic.isdisjoint({SECOND, SECOND_REPLY, USE_SUMMARY})
            and not any(text.endswith(SUMMARY) for text in historic)
        ):
            self.send_error(400)
        elif Path("mode").read_text() == "fail-long":
            print("recoverable model interruption", flush=True)
            self.send_error(503)
        elif request.get("stream"):
            print("branch streamed after retry", flush=True)
            self.long_reply()
        else:
            self.send_error(400)
        return True

    def steering_request(self, request, messages, prompt):
        if prompt == STEER and request.get("stream"):
            print("original model stream held for steering", flush=True)
            self.open_stream()
            self.delta("Preparing the original survey scope.\n\n")
            if await_mode("release-steer"):
                self.end_stream(18)
            return True
        if prompt != STEER_SECOND:
            return False
        history = [message["content"] for message in messages if message["role"] == "user"]
        if not (
            STEER in history and history[-2:] == [STEER_FIRST, STEER_SECOND]
            and history.count(STEER_FIRST) == 1 and history.count(STEER_SECOND) == 1
            and "Private draft in the adjacent conversation." not in history
        ):
            print("unexpected steering sequence", flush=True)
            self.send_error(400)
            return True
        print("ordered instructions each reached the model once", flush=True)
        self.reply(request, STEER_FINAL)
        return True

    def automation_request(self, request, messages, prompt):
        match = re.fullmatch(r"(Create|Decline) an automated fixture task in project (\d+)\.", prompt)
        if not match:
            return False
        kind, project = match.groups()
        allowed = kind == "Create"
        last = messages[-1]
        if last["role"] != "tool":
            print("automation discovered task creation", flush=True)
            if allowed and not await_mode("release-automation", "finish-automation"):
                self.send_error(504)
                return True
            self.reply(request, "", tool_call("auto-find", "find_tools", {"query": "create_task"}))
            return True
        receipt = json.loads(last["content"])
        if last.get("tool_call_id") == "auto-find":
            if [tool["name"] for tool in receipt.get("tools", [])] != ["create_task"]:
                self.send_error(400)
                return True
            print("automation invoked task creation", flush=True)
            args = dict(project_id=int(project), title=AUTOMATION_TASK)
            self.reply(request, "", tool_call("auto-write", "invoke_tool", {"name": "create_task", "arguments": args}))
            return True
        if last.get("tool_call_id") != "auto-write":
            self.send_error(400)
        elif allowed and receipt.get("verified") is True and receipt.get("project_id") == int(project):
            print("automation received stored task receipt", flush=True)
            self.reply(request, AUTOMATION_DONE)
        elif not allowed and receipt.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("automation scope denied the write", flush=True)
            self.reply(request, AUTOMATION_REFUSED)
        else:
            self.send_error(400)
        return True

    def compass_request(self, request, messages, prompt):
        match = re.fullmatch(r"Create a fixture library entry in space (\d+)\.", prompt)
        if not match:
            return False
        space = int(match[1])
        last = messages[-1]
        if last["role"] != "tool":
            print("compass discovery", flush=True)
            self.reply(request, "", tool_call("compass-find", "find_tools", {"query": "create_compass_entry"}))
            return True
        receipt = json.loads(last["content"])
        if last.get("tool_call_id") == "compass-find":
            if [tool["name"] for tool in receipt.get("tools", [])] != ["create_compass_entry"]:
                self.send_error(400)
                return True
            print("compass proposal", flush=True)
            args = dict(space_id=space, title=COMPASS_TITLE, kind="note", content=COMPASS_CONTENT)
            self.reply(request, "", tool_call("compass-write", "invoke_tool", {"name": "create_compass_entry", "arguments": args}))
            return True
        if not (
            last.get("tool_call_id") == "compass-write" and receipt.get("verified") is True
            and receipt.get("space_id") == space and receipt.get("title") == COMPASS_TITLE
            and receipt.get("revision") == 1 and isinstance(receipt.get("id"), int)
            and "content" not in receipt
        ):
            self.send_error(400)
        else:
            print("verified compass receipt", flush=True)
            if await_mode(f"release-compass-{space}"):
                self.reply(request, COMPASS_FINAL)
            else:
                self.send_error(504)
        return True

    def board_request(self, request, messages, prompt):
        match = re.fullmatch(r"Move fixture card (\d+) to the head of project (\d+) view (\d+) lane (\d+)\.", prompt)
        if not match:
            return False
        task, project, view, lane = map(int, match.groups())
        scope = dict(project_id=project, view_id=view, bucket_id=lane)
        last = messages[-1]
        if last["role"] != "tool":
            self.reply(request, "", tool_call("board-find-read", "find_tools", {"query": "list_view_tasks"}))
            return True
        call = last.get("tool_call_id")
        result = json.loads(last["content"])
        if call == "board-find-read" and [t["name"] for t in result.get("tools", [])] == ["list_view_tasks"]:
            self.reply(request, "", tool_call("board-read", "invoke_tool", {"name": "list_view_tasks", "arguments": scope}))
        elif call == "board-read" and result.get("total") == 60 and result.get("items"):
            print("read live board order", flush=True)
            self.reply(request, "", tool_call("board-find-write", "find_tools", {"query": "reorder_view_tasks"}))
        elif call == "board-find-write" and [t["name"] for t in result.get("tools", [])] == ["reorder_view_tasks"]:
            stored = json.loads(next(msg["content"] for msg in messages if msg.get("tool_call_id") == "board-read"))
            args = dict(scope, task_ids=[task], after_task_id=0, before_task_id=stored["items"][0]["id"],
                        order_version=stored["order_version"])
            print("proposed reorder with live scope version", flush=True)
            self.reply(request, "", tool_call("board-write", "invoke_tool", {"name": "reorder_view_tasks", "arguments": args}))
        elif (
            call == "board-write" and result.get("manual_order_saved") is True
            and result.get("task_ids") == [task] and all(result.get(key) == value for key, value in scope.items())
        ):
            print("verified board order receipt", flush=True)
            if await_mode("release-board-order"):
                self.reply(request, "The card moved to the first position in its column.")
            else:
                self.send_error(504)
        else:
            print("board fixture rejected", call, result.get("error_code"), flush=True)
            self.send_error(400)
        return True

    def tasks_request(self, request, messages, prompt):
        create = re.fullmatch(r"Create a fixture card for project (\d+) lane (\d+)\.", prompt)
        complete = re.fullmatch(r"Complete fixture card (\d+)\.", prompt)
        delete = re.fullmatch(r"Delete fixture card (\d+)\.", prompt)
        if create:
            tool, operation = "create_task", "creation"
            args = dict(project_id=int(create[1]), bucket_id=int(create[2]), title="Fixture card created by Arona")
        elif complete:
            tool, operation = "update_task", "completion"
            args = dict(id=int(complete[1]), done=True)
        elif delete:
            tool, operation = "delete_task", "deletion"
            args = dict(id=int(delete[1]))
        else:
            return False
        last = messages[-1]
        if last["role"] != "tool":
            self.reply(request, "", tool_call("task-find", "find_tools", {"query": tool}))
            return True
        call = last.get("tool_call_id")
        result = json.loads(last["content"])
        if call == "task-find" and [t["name"] for t in result.get("tools", [])] == [tool]:
            print(f"reviewed fixture card {operation}", flush=True)
            self.reply(request, "", tool_call("task-write", "invoke_tool", {"name": tool, "arguments": args}))
        elif call == "task-write" and result.get("verified") is True and isinstance(result.get("id"), int):
            print(f"verified fixture card {operation}", flush=True)
            self.reply(request, f"The fixture card {operation} was verified.")
        else:
            print("task fixture rejected", call, result.get("error_code"), flush=True)
            self.send_error(400)
        return True

    def background_request(self, request, messages, prompt):
        match = re.search(r"Set the fixture chat image as the background for project (\d+)\.", prompt)
        if not match:
            return False
        project = int(match[1])
        last = messages[-1]
        if last["role"] != "tool":
            self.reply(request, "", tool_call("image-find-read", "find_tools", {"query": "list_project_background_images"}))
            return True
        call = last.get("tool_call_id")
        result = json.loads(last["content"])
        if call == "image-find-read" and [t["name"] for t in result.get("tools", [])] == ["list_project_background_images"]:
            self.reply(request, "", tool_call("image-read", "invoke_tool", {"name": "list_project_background_images", "arguments": {}}))
        elif call == "image-read" and len(result.get("items", [])) == 1:
            print("read sent background image", flush=True)
            self.reply(request, "", tool_call("image-find-write", "find_tools", {"query": "set_project_background"}))
        elif call == "image-find-write" and [t["name"] for t in result.get("tools", [])] == ["set_project_background"]:
            stored = json.loads(next(msg["content"] for msg in messages if msg.get("tool_call_id") == "image-read"))
            args = dict(project_id=project, source_id=stored["items"][0]["source_id"], request_review=True)
            print("proposed the actual image source", flush=True)
            self.reply(request, "", tool_call("image-write", "invoke_tool", {"name": "set_project_background", "arguments": args}))
        elif (
            call == "image-write" and result.get("has_background") is True and result.get("verified") is True
            and result.get("project_id") == project and isinstance(result.get("drive_file_id"), int)
        ):
            print("verified project background", flush=True)
            self.reply(request, "The project now uses the approved fixture image.")
        elif call == "image-write" and result.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("background approval declined", flush=True)
            self.reply(request, "The project background was left empty after you declined.")
        else:
            print("background fixture rejected", call, result.get("error_code"), flush=True)
            self.send_error(400)
        return True

    def open_stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()

    def delta(self, text):
        chunk = {"choices": [{"index": 0, "delta": {"role": "assistant", "content": text}}]}
        self.wfile.write(b"data: " + json.dumps(chunk).encode() + b"\n\n")
        self.wfile.flush()

    def end_stream(self, tokens):
        chunk = {
            "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 240, "completion_tokens": tokens, "total_tokens": 240 + tokens},
        }
        self.wfile.write(b"data: " + json.dumps(chunk).encode() + b"\n\ndata: [DONE]\n\n")

    def long_reply(self):
        self.open_stream()
        self.delta(LONG_START + "\n\n")
        if not await_mode("finish-long"):
            return
        for number in range(1, 94):
            self.delta(f"Field observation {number}. " + (
                "Synthetic observations describe the drainage conditions along the amber trail, "
                "the survey timing, and the practical checklist for returning to this checkpoint. "
                "These details are included for continuous reading on a narrow screen.\n\n"
            ))
        self.delta(LONG_END)
        self.end_stream(4600)


def check_sni(sock, name, _context):
    sock.approved = name == DOMAIN


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = check_sni
    http = ThreadingHTTPServer(("0.0.0.0", 8443), Peer)
    http.socket = tls.wrap_socket(http.socket, server_side=True)
    print("ready", flush=True)
    http.serve_forever()
