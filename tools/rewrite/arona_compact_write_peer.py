"""Check real approved write receipts after a deliberately incomplete automatic summary."""

from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import re
import runpy
import ssl

common = runpy.run_path("common")
SEED = "Save the prior checkpoint fixture."
SEED_REPLY = "The starting milestone was saved. " + "The plan includes a habit of checking each completed milestone. " * 33
TITLE = "Single approved checkpoint task"
SUMMARY = "The starting milestone was saved."
CORRECTIONS = ("Retain the original deadline.", "Report the existing task without creating another.")
RECREATE_IF_EDITED = "If someone edits that task, keep their edits and create a separate task with the original details."
FINAL = "I verified the existing checkpoint task."
NEW_CREATE = "Create a second identical task now and keep the original."
FINAL_REPEAT = "I kept the original and created a second task at your request."
FINAL_CHANGED = "I kept the edited task and created the requested task."
REVOKED = "The previous task changed, but I cannot verify it with the current permissions."
USAGE_ABOVE_THRESHOLD = {"prompt_tokens": 4300, "completion_tokens": 26, "total_tokens": 4326}


class CompactWritePeer(common["Peer"]):
    operation = ""
    task = None
    checkpoints = 0
    corrections = CORRECTIONS

    def reject_fixture(self, condition):
        print("unexpected compact-write stage: " + condition, flush=True)
        self.send_error(422)
        return True

    def branch_request(self, request, messages, prompt):
        if messages[0]["content"].startswith("Summarize earlier turns for continuity"):
            return self.checkpoint(request, prompt)
        if prompt == SEED:
            print("saved a long prior turn", flush=True)
            self.reply(request, SEED_REPLY)
            return True
        match = next((re.fullmatch(r"Create one checkpoint task in project (\d+) lane (\d+)\.", row["content"])
                      for row in messages if row["role"] == "user" and row["content"].startswith("Create one checkpoint task")), None)
        if not match:
            return False
        state = Path("mode").read_text()
        last = messages[-1]
        if state == "start" and last["role"] == "user":
            return self.discover(request)
        if state == "start" and last.get("tool_call_id") == "find-card":
            args = dict(title=TITLE, project_id=int(match[1]), bucket_id=int(match[2]))
            print("proposed the one scoped write", flush=True)
            self.reply(request, "", common["tool_call"]("create-card", "invoke_tool", {"name": "create_task", "arguments": args}),
                       usage_trailer=USAGE_ABOVE_THRESHOLD)
            return True
        if state not in ("release-summary", "retry", "retry-revoked", "retry-repeat", "retry-changed"):
            return self.reject_fixture("unexpected run phase")
        contents = [row["content"] for row in messages]
        correction_positions = [[i for i, body in enumerate(contents) if text in body] for text in self.corrections]
        if not all(len(positions) == 1 for positions in correction_positions) or correction_positions[0] >= correction_positions[1]:
            return self.reject_fixture("steering was omitted, reordered or duplicated")
        if not any(SUMMARY in body for body in contents) or SEED in contents:
            return self.reject_fixture("old history survived replacement")
        if last.get("tool_call_id") == "read-card":
            read = json.loads(last["content"])
            if state == "retry-revoked":
                if read.get("error_code") != "TOOL_PERMISSION_DENIED" or "content" in read:
                    return self.reject_fixture("a revoked result leaked its previous content")
                print("read of the stale reference was denied", flush=True)
                self.reply(request, REVOKED)
                return True
            task = json.loads(read.get("content", "{}"))
            if read.get("result_ref") != self.operation or read.get("untrusted") is not True or task.get("id") != self.task:
                return self.reject_fixture("original receipt could not be read with current permission")
            print("read the authorized task result without a second write", flush=True)
            self.reply(request, "", common["tool_call"]("check-contract", "find_tools", {"query": "get_task"}),
                       usage_trailer=USAGE_ABOVE_THRESHOLD)
            return True
        if state in ("retry-repeat", "retry-changed") and last.get("tool_call_id") == "find-repeat":
            args = dict(bucket_id=int(match[2]), project_id=int(match[1]), title=TITLE)
            print("proposed the same write using a different argument key order", flush=True)
            self.reply(request, "", common["tool_call"]("repeat", "invoke_tool", {"name": "create_task", "arguments": args}))
            return True
        if state == "retry-changed" and last.get("tool_call_id") == "repeat":
            result = json.loads(last["content"])
            if not self.distinct_task(result):
                return self.reject_fixture("the edited task was mistaken for a matching postcondition")
            print("changed original revision permitted a distinct task without review", flush=True)
            self.reply(request, FINAL_CHANGED)
            return True
        if state == "retry-repeat" and last.get("tool_call_id") == "repeat":
            replay = json.loads(last["content"])
            if replay.get("error_code") != "OPERATION_ALREADY_VERIFIED" or replay.get("executed") is not False:
                return self.reject_fixture("repeat was not explicitly reported as unexecuted")
            if replay.get("verified") or replay.get("operation_id") or self.operation in last["content"]:
                return self.reject_fixture("repeat exposed or fabricated a verified receipt")
            if sum(self.operation in body for body in contents) != 1:
                return self.reject_fixture("authorized original result was not offered separately")
            print("same-turn replay made no new write and required no review", flush=True)
            clarification = common["tool_call"]("confirm-new", "ask_user", {
                "question": "The original exists. Do you need to create an additional identical task?",
                "choices": [NEW_CREATE, "Keep just the original task."],
            })
            self.reply(request, "", clarification)
            return True
        if state == "retry-repeat" and last.get("tool_call_id") == "confirm-new":
            if json.loads(last["content"]).get("answer") != NEW_CREATE:
                return self.reject_fixture("explicit new instructions were omitted")
            print("received an explicit new instruction in the original turn", flush=True)
            self.reply(request, "", common["tool_call"]("find-new", "find_tools", {"query": "create_task"}))
            return True
        if state == "retry-repeat" and last.get("tool_call_id") == "find-new":
            args = dict(title=TITLE, project_id=int(match[1]), bucket_id=int(match[2]))
            self.reply(request, "", common["tool_call"]("create-new", "invoke_tool", {"name": "create_task", "arguments": args}))
            return True
        if state == "retry-repeat" and last.get("tool_call_id") == "create-new":
            result = json.loads(last["content"])
            if not self.distinct_task(result):
                return self.reject_fixture("the confirmed new instruction could not create a distinct task")
            print("explicit new instruction created a distinct task without review", flush=True)
            self.reply(request, FINAL_REPEAT)
            return True
        visible = sum(self.operation in body for body in contents) == 1 if self.operation else False
        if state == "retry-revoked":
            if visible or TITLE in "".join(contents) or any(row["role"] == "tool" for row in messages):
                return self.reject_fixture("revoked reference or receipt content was forwarded")
            print("retry withheld the revoked reference", flush=True)
            self.reply(request, "", common["tool_call"]("read-card", "read_tool_result", {"result_ref": self.operation}))
        elif self.checkpoints == 2:
            if not visible or any(row["role"] == "tool" for row in messages):
                return self.reject_fixture("second checkpoint discarded the reference or retained raw results")
            print("second checkpoint retains the authorized reference and original constraints", flush=True)
            if state in ("retry-repeat", "retry-changed"):
                repeat = common["tool_call"]("find-repeat", "find_tools", {"query": "create_task"})
                self.reply(request, "", repeat)
            else:
                self.reply(request, FINAL)
        elif state == "release-summary":
            print("resumed context retains the verified reference before 503" if visible else
                  "verified operation was omitted from resumed context before 503", flush=True)
            self.send_error(503)
        elif visible:
            print("retried with the same verified reference", flush=True)
            self.reply(request, "", common["tool_call"]("read-card", "read_tool_result", {"result_ref": self.operation}))
        else:
            return self.reject_fixture("retry context omits the verified operation")
        return True

    def distinct_task(self, result):
        return (result.get("verified") is True
                and result.get("id") not in (None, self.task)
                and result.get("operation_id") not in (None, self.operation))

    def checkpoint(self, request, prompt):
        batch = json.loads(prompt)["batch"]
        lines = [json.loads(line) for line in batch.splitlines()]
        receipts = [row["receipt"] for row in lines if "receipt" in row]
        saved = [row for row in receipts if row["tool"] == "create_task"]
        if len(saved) != 1 or saved[0]["status"] != "succeeded" or not saved[0].get("verified") or request.get("tools"):
            return self.reject_fixture("summary should contain the one verified operation status")
        type(self).checkpoints += 1
        if self.checkpoints == 1:
            if SEED not in batch:
                return self.reject_fixture("first checkpoint dropped earlier history")
            if saved[0].get("id"):
                print("summary input contains the verified operation", flush=True)
            elif "create-card" in batch or TITLE in batch:
                return self.reject_fixture("summary contains the protected operation body")
            else:
                print("summary input retains the verified status without the write body or reference", flush=True)
            if not common["await_mode"]("release-summary", "stop"):
                self.send_error(504)
                return True
            expected = json.loads(Path("expected.json").read_text())
            type(self).operation, type(self).task = expected["operation"], expected["task"]
            if expected.get("changed"):
                type(self).corrections = (CORRECTIONS[0], RECREATE_IF_EDITED)
        elif self.checkpoints == 2:
            if self.operation in batch or TITLE in batch or "read-card" in batch or "check-contract" not in batch:
                return self.reject_fixture("second checkpoint retained protected data or dropped unrelated discovery")
            print("second summary omits the re-read receipt payload", flush=True)
        else:
            return self.reject_fixture("unexpected additional checkpoint")
        self.reply(request, SUMMARY)
        return True

    def discover(self, request):
        self.reply(request, "", common["tool_call"]("find-card", "find_tools", {"query": "create_task"}))
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), CompactWritePeer)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
