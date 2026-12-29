"""Verify live Rust task image receipts with a local OpenAI-compatible peer."""

from http.server import ThreadingHTTPServer
import json
import re
import runpy
import ssl

common = runpy.run_path("common")
tool_call = common["tool_call"]
LAYOUT = "get_task_description_layout"
ATTACHMENTS = "list_chat_attachments"
INSERT = "insert_chat_image"
REMOVE = "remove_task_description_image"
ALT = "Coast at sunrise"
FILE = "coast-receipt.png"
PROMPT = re.compile(r"(Insert|Decline removal of|Remove) the fixture image for task (\d+)\.")


class TaskImages(common["Peer"]):
    def branch_request(self, request, messages, prompt):
        match = PROMPT.search(prompt)
        if not match:
            return False
        scenario, target = match[1], int(match[2])
        write = INSERT if scenario == "Insert" else REMOVE
        prefix = {"Insert": "insert-", "Decline removal of": "decline-", "Remove": "remove-"}[scenario]
        last = messages[-1]

        def find(step, name):
            self.reply(request, "", tool_call(prefix + step, "find_tools", {"query": name}))

        def invoke(step, name, arguments):
            self.reply(request, "", tool_call(prefix + step, "invoke_tool", {"name": name, "arguments": arguments}))

        if last["role"] != "tool":
            find("find-layout", LAYOUT)
            return True
        call = last.get("tool_call_id", "").removeprefix(prefix)
        result = json.loads(last["content"])
        tools = [entry["name"] for entry in result.get("tools", [])]
        if call == "find-layout" and LAYOUT in tools:
            invoke("layout", LAYOUT, {"id": target})
        elif call == "layout" and result.get("id") == target:
            if write == INSERT:
                assert result["images"] == []
                find("find-files", ATTACHMENTS)
            else:
                [image] = result["images"]
                assert image["alt"] == ALT and image["image_index"] == 0
                find("find-write", write)
        elif call == "find-files" and ATTACHMENTS in tools:
            invoke("files", ATTACHMENTS, {})
        elif call == "files":
            [file] = result["items"]
            assert file["name"] == FILE and file["mime"] == "image/png" and not file["missing"]
            find("find-write", write)
        elif call == "find-write" and write in tools:
            def read(step):
                return next(json.loads(message["content"]) for message in reversed(messages)
                            if message.get("tool_call_id") == prefix + step)

            layout = read("layout")
            args = {"id": target, "description_version": layout["description_version"]}
            if write == INSERT:
                args.update(attachment_id=read("files")["items"][0]["id"], position="end", alt=ALT)
            else:
                [image] = layout["images"]
                args.update(image_index=image["image_index"], image_hash=image["image_hash"])
            invoke("write", write, args)
        elif call == "write" and scenario == "Decline removal of" and result.get("error_code") == "TOOL_PERMISSION_DENIED":
            print("review declined before removing the image", flush=True)
            self.reply(request, "The task image is still in the description.")
        elif call == "write" and result.get("id") == target and result.get("verified") and result.get("preserved_original"):
            if write == INSERT:
                assert result["attachment_id"] > 0
                print("approved insert returned a verified task attachment", flush=True)
                self.reply(request, "The task image is now in the description.")
            else:
                assert result["attachment_id"] is None
                print("approved removal kept the original attachment", flush=True)
                self.reply(request, "The description image was removed.")
        else:
            print("unexpected task image checkpoint", prefix, call, result.get("error_code", ""), flush=True)
            self.send_error(400)
        return True


if __name__ == "__main__":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("server.crt", "server.key")
    tls.sni_callback = common["check_sni"]
    server = ThreadingHTTPServer(("0.0.0.0", 8443), TaskImages)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    print("ready", flush=True)
    server.serve_forever()
