"""Isolated model for verifying metadata-only attachments and task sharing."""

from http.server import ThreadingHTTPServer
import json
import re
import runpy
import ssl

common = runpy.run_path("common")
tool_call = common["tool_call"]
FILES = "attach_chat_files_to_task"
LIST = "list_chat_attachments"
MEMBERS = "find_task_assignees"
ASSIGN = "assign_task"
PROMPT = re.compile(r"(Attach|Recheck) the fixture files for task (\d+)\.")
NAMES = {"coast-archive.zip", "coast-report.pdf", "coast-notes.txt"}


class TaskFiles(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = PROMPT.search(prompt)
        if not match:
            return False
        scenario, target = match[1], int(match[2])
        last = messages[-1]
        member = re.search(r"Assign to @(entry-[0-9a-f]+)\.", prompt)
        assert "TEXT_FIXTURE_MUST_STAY_PRIVATE" not in prompt
        assert all(name in prompt for name in NAMES)

        def find(step, name):
            self.reply(request, "", tool_call(scenario + "-" + step, "find_tools", {"query": name}))

        def invoke(step, name, args):
            self.reply(request, "", tool_call(scenario + "-" + step, "invoke_tool", {"name": name, "arguments": args}))

        if last["role"] != "tool":
            if scenario == "Attach":
                assert "File metadata only" in prompt
                print("the text-only model received file metadata without contents", flush=True)
            find("find-list", LIST)
            return True

        call = last.get("tool_call_id", "").removeprefix(scenario + "-")
        result = json.loads(last["content"])
        tools = [entry["name"] for entry in result.get("tools", [])]
        if call == "find-list" and LIST in tools:
            invoke("list", LIST, {})
        elif call == "list":
            files = [file for file in result["items"] if file["name"] in NAMES]
            assert {file["name"] for file in files} == NAMES
            find("find-write", FILES)
        elif call == "find-write" and FILES in tools:
            listed = next(json.loads(message["content"]) for message in reversed(messages)
                          if message.get("tool_call_id") == scenario + "-list")
            ids = [file["id"] for file in listed["items"] if file["name"] in NAMES]
            invoke("write", FILES, {"id": target, "attachment_ids": ids})
        elif call == "write" and result.get("task_id") == target and result.get("verified"):
            assert {file["name"] for file in result["attachments"]} == NAMES
            assert all(file["inserted"] == (scenario == "Attach") for file in result["attachments"])
            if scenario == "Attach":
                print("approved task links reused the conversation originals", flush=True)
                find("find-member", MEMBERS)
            else:
                print("reattaching the same originals reused the task links", flush=True)
                self.reply(request, "The task already has these files.")
        elif call == "find-member" and MEMBERS in tools:
            assert member
            invoke("member", MEMBERS, {"id": target, "query": member[1]})
        elif call == "member":
            assert member and result["task_id"] == target
            assert len(result["items"]) == 1 and not result["has_more"]
            user = result["items"][0]
            assert user["username"] == member[1] and not user["assigned"]
            find("find-assign", ASSIGN)
        elif call == "find-assign" and ASSIGN in tools:
            found = next(json.loads(message["content"]) for message in reversed(messages)
                         if message.get("tool_call_id") == scenario + "-member")
            invoke("assign", ASSIGN, {"id": target, "user_id": found["items"][0]["id"]})
        elif call == "assign" and result.get("task_id") == target and result.get("verified"):
            print("assigned the task to its team-only reader", flush=True)
            self.reply(request, "The files are available and the task is assigned.")
        else:
            print("unexpected task file tool checkpoint", call, result.get("error_code", ""), flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), TaskFiles)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
