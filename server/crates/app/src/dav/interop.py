"""DAV against an actual .81 instance on a disposable laboratory network."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
import xml.etree.ElementTree as ET
import requests

tokens=runpy.run_path(str(Path(__file__).resolve().parents[1]/"tokens/interop.py"))
drive, identity, client, sql=(tokens[k] for k in ("drive","identity","client","sql"))
ns={"D":"DAV:", "C":"urn:ietf:params:xml:ns:caldav"}
xmlns='xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"'
props=f'<D:propfind {xmlns}><D:prop><D:displayname/><D:resourcetype/><D:getetag/><D:sync-token/><D:current-user-principal/><C:calendar-home-set/><C:supported-calendar-component-set/></D:prop></D:propfind>'
request='<D:prop><D:getetag/><C:calendar-data/></D:prop>'
report=f'<C:calendar-query {xmlns}>{request}<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VTODO"/></C:comp-filter></C:filter></C:calendar-query>'


def access(base,login,password=None):
    def send(method,path,body=None,code=200,depth=0,**headers):
        auth=None if not login else (login["username"],password or login["password"])
        value="text/calendar" if method=="PUT" else "application/xml"
        with requests.Session() as session:
            session.trust_env=False
            response=session.request(method,base.removesuffix("/api")+path,allow_redirects=False,timeout=10,
                auth=auth,headers={"Depth":str(depth),"Content-Type":value,**headers},
                data=body.encode("utf-8") if body else None)
        assert code is None or response.status_code==code,(method,code,response.status_code)
        return response
    return send


def todo(uid,title="Routine",extra=""):
    return f"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Astering//EN\r\nBEGIN:VTODO\r\nUID:{uid}\r\nSUMMARY:{title}\r\n{extra}END:VTODO\r\nEND:VCALENDAR\r\n"


def items(response):
    return {entry.findtext("D:href",namespaces=ns):entry for entry in ET.fromstring(response.content).findall("D:response",ns)}


def content(response):
    return response.content.decode("utf-8").replace("\r\n ","").replace("\r\n","\n")


def sync(token=""):
    return f'<D:sync-collection {xmlns}><D:sync-token>{token}</D:sync-token><D:sync-level>1</D:sync-level>{request}</D:sync-collection>'


def checks(go,base,accounts):
    (uid,login,session,_),(outsider,other,second,_)=accounts
    owner,old,reader=client(base,session),client(go,session),client(base,second)
    assert owner("/info").json()["caldav_enabled"] is True
    assert owner("/routes").json()["caldav"]["access"]==old("/routes").json()["caldav"]["access"]
    principal=f"/dav/principals/{login['username']}/"
    dav,legacy,foreign=access(base,login),access(go,login),access(base,other)
    for path in ["/dav","/dav/","/.well-known/caldav",principal,"/dav/projects/"]:
        denial=access(base,None)("OPTIONS",path,code=401)
        assert "Basic" in denial.headers["WWW-Authenticate"]
        response=dav("OPTIONS",path)
        if path=="/.well-known/caldav":
            legacy("OPTIONS",path,code=204)
        else:
            assert response.headers["DAV"]==legacy("OPTIONS",path).headers["DAV"]
        assert "no-store" in response.headers["Cache-Control"]
    foreign("PROPFIND",principal,props,404)
    for service in [dav,legacy]:
        assert ET.fromstring(service("PROPFIND","/dav/",props,207).content).findtext(".//D:current-user-principal/D:href",namespaces=ns)==principal
        assert ET.fromstring(service("PROPFIND",principal,props,207).content).findtext(".//C:calendar-home-set/D:href",namespaces=ns).rstrip("/") == "/dav/projects"
    print("ok • authenticated .81 discovery, OPTIONS, login challenge and private principal URLs")

    # Test the opposite direction too. The new issuer must produce an app
    # password understood by the existing client and instantly revocable.
    create="/user/settings/token/caldav"
    minted=owner(create,method="POST",code=201).json()
    access(go,login,minted["token"])("OPTIONS","/dav/")
    access(base,login,minted["token"])("OPTIONS","/dav/")
    owner(create+"/"+str(minted["id"]),method="DELETE",code=204)
    access(base,login,minted["token"])("OPTIONS","/dav/",code=401)
    access(go,login,minted["token"])("OPTIONS","/dav/",code=401)
    scope=tokens["issue"](owner,{"caldav":["access"]})
    app_password=old("/user/settings/token/caldav",method="POST",code=201).json()
    for secret in [scope["token"],app_password["token"]]:
        access(base,other,secret)("OPTIONS","/dav/",code=401)
        access(base,login,secret)("OPTIONS","/dav/")
    access(base,login,tokens["issue"](owner,{"projects":["read_all"]})["token"])("OPTIONS","/dav/",code=401)
    owner(f"/tokens/{scope['id']}",method="DELETE",code=204)
    old(f"/user/settings/token/caldav/{app_password['id']}",method="DELETE",code=204)
    for secret in [scope["token"],app_password["token"]]:
        access(base,login,secret)("OPTIONS","/dav/",code=401)
    print("ok • .81 app credential, scoped key, username binding, active revocation over a warm authentication cache")

    pid=owner("/projects",body={"title":"Team & Calendar"},code=201).json()["id"]
    other_pid=reader("/projects",body={"title":"Private calendar"},code=201).json()["id"]
    other_item=reader(f"/projects/{other_pid}/tasks",body={"title":"foreign"},code=201).json()
    private_uid=sql(f"SELECT uid FROM tasks WHERE id={int(other_item['id'])}")
    project=f"/projects/{pid}"
    path=f"/dav/projects/{pid}/"
    obj=path+"task.ics"
    for service in [legacy,dav]:
        assert path[:-1] in items(service("PROPFIND","/dav/projects/",props,207,1))
        foreign("GET",path,code=404)
    assert f"/dav/projects/{other_pid}" not in items(dav("PROPFIND","/dav/projects/",props,207,1))
    legacy("PUT",obj,todo("task","Legacy"),201)
    response=dav("GET",obj)
    tag=response.headers["ETag"]
    seconds=legacy("GET",obj).headers["ETag"]
    # The same row exposes .81's seconds in both versions, but the object
    # validator adds microseconds. Old validators must force a fresh read.
    assert tag.rsplit(".",1)[0]+'"'==seconds and tag!=seconds
    assert dav("GET",obj,code=200,**{"If-None-Match":seconds}).headers["ETag"]==tag
    dav("PUT",obj,todo("task","Stale"),412,**{"If-Match":seconds})
    dav("DELETE",obj,code=412,**{"If-Match":seconds})
    assert "SUMMARY:Legacy" in content(dav("GET",obj))
    assert "SUMMARY:Legacy" in content(response)
    assert dav("HEAD",obj).headers["ETag"]==tag
    dav("GET",obj,code=304,**{"If-None-Match":tag})
    dav("PUT",obj,todo("task"),412,**{"If-None-Match":"*"})
    dav("DELETE",obj,code=412,**{"If-Match":'"stale"'})
    dav("PUT",obj,todo("mismatch"),409)
    dav("PUT",obj,todo("task","Rust","DESCRIPTION:Hello **world**\r\nPRIORITY:2\r\nCATEGORIES:A,B\r\nDTSTART;TZID=Asia/Shanghai:20261227T113000\r\nDURATION:PT2H\r\nBEGIN:VALARM\r\nTRIGGER;RELATED=END:-PT5M\r\nEND:VALARM\r\n"),201,**{"If-Match":tag})
    tid=int(sql(f"SELECT id FROM tasks WHERE uid='task' AND project_id={pid}"))
    task=old(f"/tasks/{tid}").json()
    assert task["title"]=="Rust" and task["priority"]==4 and "<strong>world</strong>" in task["description"]
    assert sorted(v["title"] for v in task["labels"])==["A","B"]
    assert task["reminders"][0]["relative_period"]==-300 and task["reminders"][0]["relative_to"]=="end_date"
    for service in [legacy,dav]:
        data=content(service("GET",obj))
        for value in ["SUMMARY:Rust","DTSTART:20261227T033000Z","DTEND:20261227T053000Z","DESCRIPTION:Hello **world**","PRIORITY:2"]:
            assert value in data,value
    print("ok • old PUT → Rust conditional GET/HEAD/edit → old GET with article, categories, time zone and VALARM")

    day=path+"civil.ics"
    dav("PUT",day,todo("civil","日程","DTSTART;VALUE=DATE:20240229\r\nDURATION:P2D\r\nX-VIKUNJA-DUE:20240301T140000Z\r\nRELATED-TO;RELTYPE=PARENT:task\r\n"),201)
    assert "RELATED-TO;RELTYPE=CHILD:civil" in content(dav("GET",obj))
    for service in [legacy,dav]:
        data=content(service("GET",day))
        for value in ["DTSTART;VALUE=DATE:20240229","DURATION:P2D","X-VIKUNJA-DUE:20240301T140000Z","RELATED-TO;RELTYPE=PARENT:task"]:
            assert value in data,value
    dav("PUT",obj,todo("task","Changed","RELATED-TO;RELTYPE=PARENT:civil\r\n"),409)
    assert old(f"/tasks/{tid}").json()["title"]=="Rust"
    dav("PUT",day,todo("civil","Bad","DTSTART;VALUE=DATE:20240229\r\nDURATION:PT24H\r\n"),400)
    print("ok • civil date plus independent due time, bidirectional graph and atomic rejection of cycles")

    listing=items(dav("REPORT",path,report,207,1))
    assert set(listing)=={obj,day}
    assert "SUMMARY:Rust" in listing[obj].findtext(".//C:calendar-data",namespaces=ns)
    initial=dav("REPORT",path,sync(),207,1)
    token=ET.fromstring(initial.content).findtext("D:sync-token",namespaces=ns)
    assert token.startswith(f'data:,"{pid}-')
    legacy("REPORT",path,sync(token),207,1)
    wrong=f"/dav/projects/{other_pid}/{private_uid}.ics"
    multiget=f'<C:calendar-multiget {xmlns}>{request}<D:href>{obj}</D:href><D:href>{wrong}</D:href><D:href>{path}{private_uid}.ics</D:href></C:calendar-multiget>'
    subset=dav("REPORT",path,multiget,207,1)
    assert "foreign" not in subset.text and "SUMMARY:Rust" in subset.text
    dav("GET",path+private_uid+".ics",code=404)
    # Two distinct filenames with a slash and literal percent escape.
    for source,escaped in [("a/b","a%2Fb"),("a%2Fb","a%252Fb")]:
        dav("PUT",path+escaped+".ics",todo(source),201)
        assert "UID:"+source+"\n" in content(dav("GET",path+escaped+".ics"))
    patch=f'<D:propertyupdate {xmlns}><D:set><D:prop><D:displayname>No</D:displayname></D:prop></D:set></D:propertyupdate>'
    assert "403 Forbidden" in dav("PROPPATCH",path,patch,207).text
    assert owner(project).json()["title"]=="Team & Calendar"
    print("ok • collection report, scoped multiget, explicit property denial and exact percent encoding")

    owner(project+"/users",body={"permission":0,"username":other["username"]},code=201)
    assert "SUMMARY:Rust" in content(foreign("GET",obj))
    assert "PUT" not in foreign("OPTIONS",path).headers["Allow"]
    foreign("PUT",obj,todo("task"),403)
    foreign("DELETE",obj,code=403)
    view=reader("/filters",body={"title":"Private","filters":{"s":"Rust"}},code=201).json()["id"]
    virtual=f"/dav/projects/{-view-1}/"
    assert "SUMMARY:Rust" in content(foreign("GET",virtual))
    assert "valid-sync-token" in foreign("REPORT",virtual,sync(token),403).text
    dav("REPORT",virtual,sync(token),404)
    owner(project+"/users/"+other["username"],method="DELETE",code=204)
    foreign("GET",obj,code=404,**{"If-None-Match":dav("GET",obj).headers["ETag"]})
    assert "SUMMARY:Rust" not in content(foreign("GET",virtual))
    print("ok • advisory OPTIONS agrees with ACL, private saved filter, revocation invalidates direct and filtered access")

    dav("DELETE",day,code=204)
    legacy("GET",day,code=404)
    delta=items(dav("REPORT",path,sync(token),207,1))
    assert "404" in delta[day].findtext("D:status",namespaces=ns)
    assert "valid-sync-token" in dav("REPORT",path,sync('data:,"1-1"'),403).text
    with ThreadPoolExecutor(4) as worker:
        statuses=list(worker.map(lambda _:dav("PUT",path+"fresh.ics",todo("fresh"),None,**{"If-None-Match":"*"}).status_code,range(4)))
    assert sorted(statuses)==[201,412,412,412]
    assert sql(f"SELECT count(*) FROM tasks WHERE project_id={pid} AND uid='fresh'")=="1"
    print("ok • soft-delete tombstones, stale cursor reset, serializable conditional creation among four writers")


if __name__=="__main__":
    with identity["servers"]() as (go,base):
        checks(go,base,[drive["acl"]["register"](base) for _ in range(2)])
