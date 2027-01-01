"""Verify native API publication on a disposable lab, or export the full SDK input offline."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
from tempfile import TemporaryDirectory

from jsonschema import Draft202012Validator
import yaml

from contract_paths import NATIVE_GUARDS, verify_guards, withheld
from specification import SPEC

if not __debug__:
    raise SystemExit("Assertions required")

SOURCE = json.loads(SPEC.read_bytes())
METHODS = {"get", "post", "put", "patch", "delete"}


NATIVE_OPERATIONS = {
    ("get", "/drive/legacy-chat"): "drive-legacy-chat",
    ("get", "/drive/project-files"): "drive-project-files",
    ("post", "/drive/project-files/attach"): "drive-reuse-project-file",
    ("post", "/system/mail-settings/test"): "system-test-mail",
    ("get", "/compass/spaces/{space}/audience-options"): "compass-spaces-audience-options",
    ("get", "/notes/{id}/collaboration"): "note-collaboration",
    ("get", "/notes/{id}/activity"): "note-activity",
    ("post", "/notes/{id}/edits"): "note-edit",
    ("post", "/notes/{id}/presence"): "note-presence",
    ("post", "/notes/{id}/leave"): "note-collaboration-leave",
    ("put", "/notes/{id}/members"): "note-member-update",
    ("get", "/notes/{id}/updates"): "note-updates",
    ("get", "/wellness/settings"): "wellness-settings",
    ("post", "/media/convert-photo"): "convert-camera-photo",
    ("post", "/wellness/photo-entries"): "wellness-create-photo",
    ("post", "/wellness/photo-uploads"): "wellness-upload-photo",
    ("delete", "/wellness/photo-uploads/{id}"): "wellness-discard-photo",
    ("put", "/wellness/photo-entries/{id}"): "wellness-update-photo",
    ("get", "/wellness/sleep"): "wellness-sleep",
    ("post", "/wellness/sleep"): "wellness-create-sleep",
    ("put", "/wellness/sleep/{id}"): "wellness-update-sleep",
    ("delete", "/wellness/sleep/{id}"): "wellness-remove-sleep",
    ("get", "/wellness/reviews/preview"): "wellness-preview",
    ("get", "/wellness/reviews"): "wellness-reviews",
    ("post", "/wellness/reviews"): "wellness-generate-review",
    ("get", "/wellness/reviews/{id}"): "wellness-review",
    ("delete", "/wellness/reviews/{id}"): "wellness-remove-review",
    ("put", "/wellness/settings"): "wellness-save",
    ("post", "/wellness/people"): "wellness-lookup",
    ("put", "/wellness/shares/{id}"): "wellness-grant",
    ("delete", "/wellness/shares/{id}"): "wellness-revoke",
    ("get", "/wellness/summary"): "wellness-summary",
    ("get", "/wellness/entries"): "wellness-entries",
    ("post", "/wellness/entries"): "wellness-create",
    ("put", "/wellness/entries/{id}"): "wellness-update",
    ("delete", "/wellness/entries/{id}"): "wellness-delete",
    ("get", "/wellness/entries/{id}/photo"): "wellness-photo",
    ("get", "/wellness/entries/{id}/comments"): "wellness-comments",
    ("post", "/wellness/entries/{id}/comments"): "wellness-comment",
    ("post", "/wellness/entries/{id}/analyze"): "wellness-analyze",
    ("get", "/wellness/comments"): "wellness-history",
    ("delete", "/wellness/comments/{id}"): "wellness-remove-comment",
}


def operations(doc):
    return {(verb, path): op["operationId"] for path, methods in doc["paths"].items()
            for verb, op in methods.items() if verb in METHODS}


def walk(node):
    if isinstance(node, dict):
        yield node
        for item in node.values():
            yield from walk(item)
    elif isinstance(node, list):
        for item in node:
            yield from walk(item)


def schema_links(doc):
    # Reject remote and dangling references before running the schema validator.
    for obj in walk(doc):
        if "$ref" in obj:
            ref = obj["$ref"]
            assert ref.startswith(("#/components/schemas/", "#/definitions/")), ref
            model = doc
            for key in ref[2:].split("/"):
                model = model[key]
            assert isinstance(model, dict)
        for key in ("description", "summary"):
            text = obj.get(key)
            if not isinstance(text, str):
                continue
            for phrase in ("licensed ", "admin_panel", "user_invites", "license availability",
                           "vikunja.io/", "buy pro", "purchase pro", "upgrade to pro"):
                assert phrase not in text.lower(), phrase
            # The public protocol still accepts these historical wire identifiers.
            prose = text.replace("X-Vikunja-", "").replace("legacy vikunja- scheme", "")
            assert "vikunja" not in prose.lower(), (key, prose[:80])
    assert doc["info"]["title"] == "Astering API"
    assert doc["info"]["license"]["name"] == "AGPL-3.0-or-later"
    assert doc["info"]["version"].startswith("3.")


def canonical(doc):
    schema_links(doc)
    schemas = doc["components"]["schemas"]
    for schema in schemas.values():
        Draft202012Validator.check_schema(schema)
    def props(key):
        return schemas[key]["properties"]

    assert props("ShareControl")["revoke_only"]["type"]=="boolean"
    for field in NATIVE_GUARDS:
        assert props("VikunjaInfos")[field]["readOnly"] is True
        assert props("VikunjaInfos")[field]["type"] == "boolean"
    for path in ("/ai/automations", "/projects/{project}/tasks", "/projects/{project}/tasks/bulk",
                 "/compass/spaces/{space}/entries", "/notes"):
        operation = doc["paths"][path]["post"]
        assert operation["x-astering-receipt-path"] == path + "/with-receipt"
        header = next(p for p in operation["parameters"] if p["name"] == "Idempotency-Key")
        assert header["in"] == "header" and header["required"] is False
    progress = props("Task-routine-progressRequest")
    assert progress["expected_current_amount"]["maximum"] == 2**53-1
    assert progress["expected_completed_at"]["format"] == "date-time"
    assert set(schemas["Task-routine-progressRequest"]["required"]) == {"date", "revision", "amount"}
    push = doc["paths"]["/user/push/bark/test"]["post"]
    guard, = [p for p in push["parameters"] if p["in"] == "header" and p["name"] == "If-Match"]
    assert guard["required"] is False and guard["schema"]["example"] == '"17"'
    assert "412" in push["responses"]
    header = next(p for p in doc["paths"]["/tasks/calendar"]["get"]["parameters"]
                  if p["in"] == "header" and p["name"] == "X-Astering-Calendar-Pages")
    assert header["schema"]["maximum"] == 16 and header["schema"]["default"] == 1
    following = props("CalendarTasksResponse")["following_pages"]
    assert following["maxItems"] == 15
    assert following["items"]["items"] == {"$ref": "#/components/schemas/CalendarTask"}
    conditional = props("Task-routine-check-inRequest")
    assert conditional["expected_current_amount"]["maximum"] == 2**53-1
    assert conditional["expected_completed_at"]["format"] == "date-time"
    assert set(schemas["Task-routine-check-inRequest"]["required"]) == {"completed", "date"}
    assert props("VikunjaInfos")["enabled_pro_features"]["maxItems"] == 0
    assert props("VikunjaInfos")["enabled_pro_features"]["deprecated"]
    modules = props("VikunjaInfos")["astering_modules"]
    assert modules == props("Overview")["astering_modules"] and modules["readOnly"]
    assert set(modules["items"]["enum"]) == {"administration", "invitations", "time_tracking", "activity_log"}
    assert props("Overview")["license"]["deprecated"] and schemas["Info"]["deprecated"]
    sample = doc["paths"]["/admin/overview"]["get"]["responses"]["200"]["content"]["application/json"]["example"]
    assert "license" not in sample and sample == schemas["Overview"]["example"]
    validate(doc, schemas["Overview"], sample, "Overview example")
    for model, key in [("AdminUser", "is_protected"), ("Project", "owner_default"),
                       ("Project", "owner_protected")]:
        assert props(model)[key]["type"] == "boolean" and props(model)[key]["readOnly"]
    assert "is_protected" not in props("User")
    for model, key in [("AdminOwnerPatchBody", "owner_id"), ("AdminStatusPatchBody", "status"),
                       ("AdminIsAdminPatchBody", "is_admin"), ("AdminSetPasswordBody", "new_password")]:
        assert schemas[model]["required"] == [key] and key in props(model)
    assert props("AdminOwnerPatchBody")["expected_owner_id"]["type"] == "integer"
    assert schemas["CreateUserBody"]["required"] == ["username", "email", "password"]
    for path, routes in doc["paths"].items():
        for method, operation in routes.items():
            if path.startswith(("/admin/", "/system/")):
                assert operation["security"] == [{"JWTKeyAuth": []}]
            if "time-entries" not in path:
                continue
            assert operation["x-astering-module"] == "time_tracking"
            if method == "get" and path != "/time-entries/{id}":
                continue
            headers = {p["name"] for p in operation["parameters"] if p["in"] == "header"}
            assert headers == {"If-Match", "If-None-Match"}
            assert "412" in operation["responses"]
    entry = doc["paths"]["/time-entries/{id}"]
    assert "304" in entry["get"]["responses"]
    assert "ETag" in entry["get"]["responses"]["200"]["headers"]
    patch = entry["patch"]["requestBody"]["content"]
    assert set(patch["application/merge-patch+json"]["schema"]["properties"]) == {
        "start_time", "end_time", "comment", "project_id", "task_id"}
    assert patch["application/json-patch+json"]["schema"]["maxItems"] == 64
    preview = doc["paths"]["/drive/files/{file}/preview"]["get"]
    size = next(p for p in preview["parameters"] if p["name"] == "size")
    assert size["schema"]["enum"] == ["sm", "md", "lg", "xl"]
    assert set(preview["responses"]["200"]["content"]) == {"image/png", "image/jpeg", "image/gif"}
    assert "ETag" in preview["responses"]["200"]["headers"] and "304" in preview["responses"]


def check_client(root, doc):
    generator = SPEC.parents[2] / "sdk/generate.mjs"
    script = r"""
import { Socket } from 'node:net'
Socket.prototype.connect = () => { throw new Error('SDK generation must be offline') }
globalThis.fetch = () => { throw new Error('SDK generation must be offline') }
await import(process.env.GENERATOR)
"""
    with TemporaryDirectory(dir=root) as work:
        folder = Path(work)
        destination = folder / "temporary-sdk"
        input_file = folder / "input.json"
        input_file.write_text(json.dumps(doc))
        sp.run(["node", "--input-type=module"], input=script, text=True, cwd=folder,
               env={
                   "PATH": os.environ["PATH"],
                   "HOME": work,
                   "GENERATOR": generator.resolve(strict=True).as_uri(),
                   "ASTERING_OPENAPI_INPUT": str(input_file),
                   "ASTERING_SDK_OUTPUT": str(destination),
               },
               stdout=sp.DEVNULL, check=True, timeout=90)
        methods = (destination / "sdk.gen.ts").read_text()
        count = len(operations(doc))
        assert len(re.findall(r"^export const ", methods, re.M)) == count
        types = (destination / "types.gen.ts").read_text()

        def declaration(name):
            return types.split("export type " + name + " = {", 1)[1].split("\n};", 1)[0]

        for name in ("VikunjaInfos", "Overview"):
            assert "astering_modules:" in declaration(name)
        for field in NATIVE_GUARDS:
            assert field + "?" in declaration("VikunjaInfos")
            assert field not in declaration("VikunjaInfosWritable")
        for field in ("expected_current_amount?: number", "expected_completed_at?: string"):
            assert field in declaration("TaskRoutineProgressRequestWritable")
        assert "'If-Match'?: string" in declaration("BarkTestData")
        assert "expected_owner_id?: number" in declaration("AdminOwnerPatchBodyWritable")
        for name, key in [("AdminUser", "is_protected"), ("Project", "owner_default"),
                          ("Project", "owner_protected")]:
            assert key in declaration(name) and key not in declaration(name + "Writable")
        for key in ("can_manage_audience", "restricted"):
            assert key in declaration("CompassEntryBody") and key not in declaration("CompassEntryBodyWritable")
        assert "fallback_keys?" in declaration("Connection")
        assert "api_key" not in declaration("Connection")
        assert "size?" in declaration("DrivePreviewData")
        for name in ("TimeEntriesCreate", "TimeEntriesTimerStop", "TimeEntriesDelete",
                     "TimeEntriesRead", "PatchTimeEntriesRead", "TimeEntriesUpdate"):
            for key in ("If-Match", "If-None-Match"):
                assert f"'{key}'?: string" in declaration(name + "Data")
    print(f"PASS offline TypeScript generation, {count} functions, protected fields and conditional headers", file=sys.stderr)


def sdk(binary, generate=False):
    root = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    file = binary.resolve(strict=True)
    assert file.is_relative_to(root) and re.fullmatch(r"gate[0-9]+-test-bin", file.name)
    env = {"ASTERING_TEST_PRINT_OPENAPI": "1"}
    raw = sp.check_output([file, "--exact", "specification::tests::sdk_catalog", "--nocapture", "--quiet"],
                          env=env, timeout=30)
    assert b"1 passed" in raw
    body = raw.split(b"ASTERING_OPENAPI=", 1)[1].splitlines()[0]
    doc = json.loads(body)
    canonical(doc)
    assert doc["servers"] == [{"url": "/api/v2"}]
    expected = operations(SOURCE) | NATIVE_OPERATIONS
    assert operations(doc) == expected
    assert len(operations(SOURCE)) == 369
    assert len(set(operations(doc).values())) == 369 + len(NATIVE_OPERATIONS)
    if generate:
        check_client(root, doc)
    json.dump(doc, sys.stdout, ensure_ascii=False, sort_keys=True, indent=2)
    print()
    print(f"PASS 369 compatibility operations plus {len(NATIVE_OPERATIONS)} native operations", file=sys.stderr)


def validate(spec, rule, value, label):
    validator = Draft202012Validator({"components": spec["components"], **rule})
    errors = sorted({"/".join(map(str, e.absolute_schema_path)) for e in validator.iter_errors(value)})
    assert not errors, (label, errors[:6])


def standalone(host, spec):
    from traffic_http import request
    for name in ("VikunjaInfos", "Overview", "AdminUser", "AdminOwnerPatchBody", "Project",
                 "PaginatedProject", "TimeEntry", "TimeEntryReadBody", "PaginatedTimeEntry"):
        url = "/api/v2/schemas/" + name
        published = request(host, url + ".json").json()
        expected = spec["components"]["schemas"][name]
        original = json.loads(json.dumps(expected))
        for obj in walk(original):
            if "$ref" in obj:
                nested = obj["$ref"].split("/")[-1]
                obj["$ref"] = "/api/v2/schemas/" + nested + ".json"
        assert published == original == request(host, url).json()
        assert request(host, "/schemas/" + name + ".json").json() == published
    print("PASS nine linked schemas, extensionless and /schemas aliases")


def published(host):
    from traffic_http import request
    doc = None
    for suffix, version in (("", "3.1.0"), ("-3.0", "3.0.3")):
        base = "/api/v2/openapi" + suffix
        response = request(host, base + ".json")
        assert response.headers["Content-Type"].startswith("application/openapi+json")
        current = response.json()
        assert current["openapi"] == version
        expected = {k: v for k, v in operations(SOURCE).items() if not withheld(k[1])}
        assert operations(current) == expected | NATIVE_OPERATIONS
        assert len(expected) == 355
        assert len(operations(current)) == 355 + len(NATIVE_OPERATIONS)
        yaml_text = request(host, base + ".yaml")
        assert yaml_text.headers["Content-Type"].startswith("application/openapi+yaml")
        assert yaml.load(yaml_text.content, Loader=getattr(yaml, "CSafeLoader", yaml.SafeLoader)) == current
        if not suffix:
            doc = current
            canonical(doc)
        else:
            schema_links(current)
            for key in ("Project", "AdminUser", "AdminOwnerPatchBody", "Overview", "VikunjaInfos"):
                for field in ("astering_modules", "owner_default", "owner_protected", "expected_owner_id", "is_protected"):
                    old = doc["components"]["schemas"][key]["properties"].get(field)
                    assert old == current["components"]["schemas"][key]["properties"].get(field)
            assert current["components"]["schemas"]["TimeEntry"]["properties"]["end_time"]["nullable"]
    legacy = request(host, "/api/v1/docs.json").json()
    schema_links(legacy)
    assert legacy["swagger"] == "2.0"
    example = legacy["paths"]["/admin/overview"]["get"]["responses"]["200"]["examples"]["application/json"]
    assert example == doc["components"]["schemas"]["Overview"]["example"]
    legacy_source = SPEC.parents[2] / "compat/v81/pkg/swagger/swagger.json"
    assert legacy["info"]["license"] == json.loads(legacy_source.read_bytes())["info"]["license"]
    for key, name in (("models.Project", "owner_default"), ("models.Project", "owner_protected"),
                      ("admin.OwnerPatch", "expected_owner_id"), ("shared.AdminUser", "is_protected"),
                      ("models.Overview", "astering_modules"), ("shared.VikunjaInfos", "astering_modules")):
        assert name in legacy["definitions"][key]["properties"]
    for version, renderer in [("v1", "redoc"), ("v2", "scalar")]:
        url = f"/api/{version}/docs"
        page = request(host, url).text
        asset = url + "/" + renderer + ".standalone.js"
        assert "https://" not in page and asset in page and "Vikunja" not in page
        assert len(request(host, asset).content) > 800000
    print(f"PASS installed {len(operations(doc))} operations, both OpenAPI dialects in JSON/YAML, v1 Swagger and local docs")
    standalone(host, doc)
    return doc


def checked_request(host, spec, token):
    from traffic_http import request

    def send(template, verb="get", *, code=200, data=None, headers=None, query="", **keys):
        path = template.format(**keys)
        operation = spec["paths"][template][verb]
        route = "/api/v2" + path + query
        if data is not None:
            media = "application/merge-patch+json" if verb == "patch" and "time-entries" in template else "application/json"
            body_schema = operation["requestBody"]["content"][media]["schema"]
            validate(spec, body_schema, data, (template, verb, "request"))
        if headers or verb == "patch" and "time-entries" in template:
            from time_contract import Api
            resp = Api(host + "/api", token).send(path, data, code, verb.upper(), headers)
        else:
            resp = request(host, route, code, token=token, data=data, method=verb.upper())
        assert str(code) in operation["responses"], (verb, template, code)
        if code >= 300 or not resp.content:
            return resp
        body = resp.json()
        rule = operation["responses"][str(code)]["content"]["application/json"]["schema"]
        validate(spec, rule, body, (template, verb, code))
        return body

    return send


def preview_media(host, token, spec):
    import requests
    from avatar_contract import png
    from task_attachments import transparent
    from restore import lab

    preview = spec["paths"]["/drive/files/{file}/preview"]["get"]
    sizes = next(p for p in preview["parameters"] if p["name"] == "size")["schema"]["enum"]
    with requests.Session() as client:
        client.trust_env = False
        client.headers.update({"Authorization": "Bearer " + token, "Origin": lab["ORIGIN"]})
        base = host + "/api/v2/drive/files"
        for sample, mime, signature in [(png(45), "image/jpeg", b"\xff\xd8"),
                                        (transparent(180, 90), "image/png", b"\x89PNG")]:
            sent = client.post(base, files={"file": ("sample.png", sample, "image/png")},
                               timeout=15, allow_redirects=False)
            assert sent.status_code == 200 and mime in preview["responses"]["200"]["content"]
            url = base + "/" + str(sent.json()["file_id"]) + "/preview"
            for size in sizes:
                reply = client.get(url, params={"size": size}, timeout=15, allow_redirects=False)
                assert reply.status_code == 200 and reply.headers["Content-Type"] == mime
                assert reply.content.startswith(signature)
                cached = client.get(url, params={"size": size}, headers={"If-None-Match": reply.headers["ETag"]},
                                    timeout=15, allow_redirects=False)
                assert cached.status_code == 304 and not cached.content
    print("PASS declared drive preview sizes, PNG and JPEG media types and conditional reads")


def exercise(db, host, uid, operator, spec):
    from traffic_http import request, login, sql
    token = login(host)
    send = checked_request(host, spec, token)
    info = send("/info")
    assert not info["enabled_pro_features"]
    verify_guards(info)
    assert info["astering_modules"] == ["administration", "invitations", "time_tracking"]
    assert request(host, "/api/v1/info").json()["astering_modules"] == info["astering_modules"]
    overview = send("/admin/overview")
    assert overview["astering_modules"] == info["astering_modules"] and "license" not in overview
    assert request(host, "/api/v1/admin/overview", token=token).json()["astering_modules"] == info["astering_modules"]
    protected = send("/admin/users", query="?q=reader")["items"]
    assert next(row for row in protected if row["id"] == operator)["is_protected"]
    result = send("/admin/users", query="?q=mapper")["items"]
    assert next(row for row in result if row["id"] == uid)["is_protected"] is False
    print("PASS real /info, administration overview, operator protection and v1 discovery")

    def ordinary(name):
        return request(host, "/api/v2/login",
                       data={"username": name, "password": os.environ["LAB_LOGIN"]}).json()["token"]

    member = ordinary("editor")
    member_id = request(host, "/api/v2/user", token=member).json()["id"]
    request(host, "/api/v2/admin/overview", 404, token=member)
    protected_id = request(host, "/api/v2/projects", 201, token=ordinary("reader"),
                           data={"title": "Reserved project"}).json()["id"]
    target = request(host, "/api/v2/projects", 201, token=member,
                     data={"title": "Transfer specimen"}).json()["id"]
    rows = send("/admin/projects", query=f"?q={target},{protected_id}")["items"]
    assert {row["id"]: row["owner_protected"] for row in rows} == {target: False, protected_id: True}
    assert all(row["owner_default"] is False for row in rows)
    default_project = sql(db, f"SELECT default_project_id FROM users WHERE id={member_id}")
    if not default_project or int(default_project) <= 0:
        default_project = request(host, "/api/v2/projects", 201, token=member,
                                  data={"title": "Member default"}).json()["id"]
        sql(db, f"UPDATE users SET default_project_id={default_project} WHERE id={member_id}")
    assert send("/admin/projects", query=f"?q={default_project}")["items"][0]["owner_default"]
    change = "/admin/projects/{id}/owner"
    send(change, "patch", id=default_project, code=409, data={"owner_id": uid})
    send(change, "patch", id=protected_id, code=403, data={"owner_id": uid})
    send(change, "patch", id=target, code=409, data={"owner_id": uid, "expected_owner_id": uid})
    project = send(change, "patch", id=target, data={"owner_id": uid, "expected_owner_id": member_id})
    assert project["owner"]["id"] == uid and project["owner_default"] is False
    assert "owner_protected" not in project
    print("PASS declared owner guards, status 403/409 and successful administrative transfer")

    scopes = request(host, "/api/v2/routes", token=token).json()
    for path, methods in spec["paths"].items():
        if "time-entries" not in path:
            continue
        for verb, op in methods.items():
            group, action = op["x-astering-token-scope"].split(".")
            assert action in scopes[group], (path, verb)
    task = request(host, f"/api/v2/projects/{target}/tasks", 201, token=token, data={"title": "Shift"}).json()["id"]
    base, single, stop = "/time-entries", "/time-entries/{id}", "/time-entries/timer/stop"
    timer = send(base, "post", data={"task_id": task}, code=201, headers={"If-None-Match": "*"})
    ident = timer["id"]
    send(base)
    send("/tasks/{task_id}/time-entries", task_id=task)
    send("/projects/{project_id}/time-entries", project_id=target)
    read = send(single, id=ident)
    assert read["max_permission"] == 2

    def match():
        return request(host, f"/api/v2/time-entries/{ident}", token=token).headers["ETag"]

    first = match()
    send(single, id=ident, headers={"If-None-Match": first}, code=304)
    send(single, "patch", id=ident, data={"comment": "Revision"}, headers={"If-Match": first})
    send(stop, "post", code=412, headers={"If-Match": first})
    send(single, "put", id=ident, data={"project_id": target}, headers={"If-Match": match()})
    assert send(stop, "post", headers={"If-Match": match()})["end_time"]
    send(single, "delete", id=ident, headers={"If-Match": match()}, code=204)
    print("PASS all nine time operations, actual token scope catalog, condition headers and response schemas")
    preview_media(host, token, spec)


def module_filter(db, files):
    from traffic_http import candidate, request
    disabled = {"none": set(), "administration": {"administration"}, "time_tracking": {"time_tracking"}}
    for configuration, modules in disabled.items():
        with candidate(db, files, MODULES=configuration) as host:
            current = request(host, "/api/v2/openapi.json").json()
            old = request(host, "/api/v1/docs.json").json()
            assert set(request(host, "/api/v2/info").json()["astering_modules"]) == modules
            assert ("/admin/users" in old["paths"]) == ("administration" in modules)
            expected = set()
            for verb, path in operations(SOURCE):
                if withheld(path):
                    continue
                if path in ("/invite-links/check", "/admin/teams") or path.startswith("/admin/invite-links"):
                    continue
                if path.startswith("/admin/") and "administration" not in modules:
                    continue
                if "time-entries" in path and "time_tracking" not in modules:
                    continue
                expected.add((verb, path))
            assert set(operations(current)) == expected | NATIVE_OPERATIONS.keys(), configuration
    print("PASS site-specific documentation with all modules disabled, administration only and time only")


def docs_browser(host):
    env = {k: os.environ[k] for k in ("PATH", "HOME", "PLAYWRIGHT_BROWSERS_PATH") if k in os.environ}
    env["LAB_ORIGIN"] = host
    script = r"""
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
const base = process.env.LAB_ORIGIN
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const browser = await chromium.launch({ args: ['--disable-background-networking'] })
try {
    for (const [prefix, file] of [['v2','openapi.json'], ['v1','docs.json']]) {
        const page = await browser.newPage({ serviceWorkers:'block' })
        const errors = []
        const loaded = []
        page.on('pageerror', e => errors.push(e.name))
        page.on('response', r => { if (r.ok()) loaded.push(new URL(r.url()).pathname) })
        await page.route('**/*', route => {
            const url = new URL(route.request().url())
            if (url.origin !== base) {
                errors.push(['external request', url.hostname, route.request().resourceType()])
                return route.abort()
            }
            return route.continue()
        })
        await page.routeWebSocket(/.*/, ws => { errors.push('socket'); void ws.close() })
        const root = '/api/' + prefix + '/'
        await page.goto(base + root + 'docs')
        await page.waitForFunction(() => document.body.innerText.includes('Astering API'), null, {timeout: 30000})
        await page.waitForLoadState('networkidle')
        assert.ok(loaded.includes(root + file))
        const text = await page.locator('body').innerText()
        const claims = text.match(/.{0,60}(?:\blicensed\b|vikunja\.io|(?:buy|purchase|upgrade to) pro).{0,80}/ig)
        assert.deepEqual(claims, null)
        assert.deepEqual(errors, [])
        console.log('PASS', prefix, 'rendered on local Chromium, loaded local schema, no external requests')
        await page.close()
    }
} finally {
    await browser.close()
}
"""
    sp.run(["node", "--input-type=module"], input=script, text=True, cwd=SPEC.parents[2] / "web",
           env=env, check=True, timeout=100)


def contract(browser=False, generate=False):
    from restore import verify_lab, database, restore, dump
    from traffic_http import candidate, sql
    verify_lab()
    with TemporaryDirectory() as work, database("a") as db:
        root = Path(work)
        pg = root / "base"
        restore(db, pg, dump("reference", pg))
        store = root / "files"
        store.mkdir()
        uid = int(sql(db, "UPDATE users SET is_admin=true WHERE username='mapper' RETURNING id"))
        operator = int(sql(db, "SELECT id FROM users WHERE username='reader'"))
        with candidate(db, store, USAGE_ADMIN_IDS=str(operator)) as host:
            if browser:
                docs_browser(host)
                return
            doc = published(host)
            exercise(db, host, uid, operator, doc)
        module_filter(db, store)
    if generate:
        check_client(Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True), doc)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--sdk", type=Path, help="print the complete SDK input using the local Rust unit-test executable")
    group.add_argument("--browser", action="store_true", help="open both API references in local Chromium")
    parser.add_argument("--check-client", action="store_true", help="verify the SDK using a temporary local TypeScript build")
    options = parser.parse_args()
    if options.sdk:
        sdk(options.sdk, options.check_client)
    elif options.check_client and options.browser:
        parser.error("--check-client is only available for the API or SDK check")
    else:
        contract(options.browser, options.check_client)
