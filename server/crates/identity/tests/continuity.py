"""Independent browser stores, session revocation and concurrent switches.

Only run under tools/rewrite/lab with the private identity test database.
"""
from concurrent.futures import ThreadPoolExecutor
import secrets
import requests

from interop import DEVICE, ORIGIN, call, normalized, pair, servers

ROOT = "/v2/user/account-sessions"
SESSIONS = "/v2/user/sessions"


def register(base):
    name = "accounts-" + secrets.token_hex(8)
    data = {"username":name, "password":secrets.token_urlsafe(24)}
    call(base, "/v2/register", data={**data, "email":name+"@example.test"}, code=201)
    return data


def remember(base, login, cookie=""):
    token, refresh = pair(call(base, "/v2/login", data=login))
    added = call(base, ROOT + "/remember", token=token, cookie=cookie, data={})
    dev = DEVICE+"="+added.cookies[DEVICE]
    if cookie:
        assert dev == cookie
    entry = next(a for a in added.json()["accounts"] if a["username"] == login["username"])
    return dev, entry["session_id"], token, refresh


def overlap(base, device, sid, action):
    # Either the switch wins and its newly issued token is revoked, or
    # it sees no live device session. No outcome may revive the credential.
    def switch():
        with requests.Session() as client:
            client.trust_env = False
            return client.post(base+ROOT+"/switch", json={"session_id":sid}, timeout=8,
                headers={"Origin":ORIGIN,"Cookie":device,"X-Astering-Account-Intent":"manage"})
    with ThreadPoolExecutor(max_workers=2) as pool:
        future = pool.submit(switch)
        body = {"session_id":sid} if action=="forget" else {}
        call(base, ROOT+"/"+action, data=body, cookie=device, code=204)
        result = future.result()
        assert result.status_code in {200,401}, result.status_code
        if result.ok:
            access, refresh = pair(result)
            call(base, "/v2/user", token=access, code=401)
            call(base, "/v2/user/token/refresh", cookie=refresh, data={}, code=401)
    call(base, ROOT+"/switch", data={"session_id":sid}, cookie=device, code=401)


def run(go, base):
    owner, second = register(go), register(base)
    one, a, bearer, cookie = remember(base, owner)
    two, b, separate, other_refresh = remember(go, owner)
    _, c, alternate, _ = remember(base, second, one)
    assert a != b and one != two
    for device, count in [(one,2),(two,1)]:
        actual = normalized(call(base, ROOT, cookie=device))
        assert len(actual["accounts"]) == count
        assert actual == normalized(call(go, ROOT, cookie=device))
    call(base, ROOT + "/switch", cookie=two, data={"session_id":a}, code=401)
    print("PASS .81 and candidate agree on separate remembered devices")
    for server in [go, base]:
        legacy = call(server,"/v1/user/sessions?per_page=1",token=bearer)
        assert len(legacy.json())==1
        assert legacy.headers["x-pagination-total-pages"]=="2"
        assert legacy.headers["x-pagination-result-count"]=="1"
        current = call(server,SESSIONS,token=bearer).json()
        assert current["total"]==2 and {s["id"] for s in current["items"]}=={a,b}
        assert all("token" not in repr(s) for s in current["items"])
    print("PASS v1 pagination headers and v2 session lists")
    call(base, SESSIONS + "/" + b, token=alternate, method="DELETE", code=403)
    call(base, SESSIONS + "/" + b, token=bearer, method="DELETE", code=204)
    call(base, "/v2/user", token=separate, code=401)
    call(go, "/v2/user/token/refresh", cookie=other_refresh, data={}, code=401)
    assert not call(go,ROOT,cookie=two).json()["accounts"]
    assert call(base,ROOT,cookie=one).json()["accounts"]
    print("PASS cross-account refusal and .81 after individual revocation")


def concurrent(go, base):
    owner, second = register(go), register(base)
    one, a, _, cookie = remember(go, owner)
    _, c, alternate, _ = remember(base, second, one)
    overlap(base, one, a, "forget")
    call(go, "/v2/user/token/refresh", cookie=cookie, data={}, code=401)
    call(base, "/v2/user", token=alternate)
    print("PASS simultaneous forget and switch, unaffected sibling account")
    third, _, another, _ = remember(go, second)
    overlap(base, one, c, "clear")
    call(base, "/v2/user", token=alternate, code=401)
    assert not call(go,ROOT,cookie=one).json()["accounts"]
    call(base, "/v2/user", token=another)
    assert len(call(base,ROOT,cookie=third).json()["accounts"])==1
    print("PASS simultaneous device clear and switch, unaffected separate device")


if __name__=="__main__":
    for group in [run, concurrent]:
        with servers() as endpoints:
            group(*endpoints)
