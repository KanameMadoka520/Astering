"""Management UI fixture. Isolated identity DB, synthetic credentials only, SMTP off."""
from hashlib import sha256
from pathlib import Path
import json
import os
import runpy
import secrets
import subprocess
import tempfile

root=Path(__file__).resolve().parents[2]
test=runpy.run_path(str(root/'server/crates/app/src/system/interop.py'))
identity,sql=test["identity"],test["sql"]
lab=Path(os.environ["ASTERING_LAB_DIR"])/"management"
assert (lab/"dist/index.html").is_file()
assert identity["output"]("docker","network","inspect","-f","{{.Internal}}",identity["NETWORK"])=="true"
assert sql("SELECT current_database()")=="identity"
with tempfile.TemporaryDirectory() as temp:
    local=test["local"]
    work=Path(temp)
    with local(work) as api:
        users=[test["drive"]["acl"]["register"](api) for _ in range(3)]
    admin,member,reader=users
    uid=str(admin[0])
    proof=secrets.token_hex(32)
    digest=sha256(proof.encode()).hexdigest()
    sql(f"""INSERT INTO user_tokens(user_id,token,kind,created) VALUES(
        {member[0]},'{digest}',3,(clock_timestamp() AT TIME ZONE 'UTC')-interval '1 minute')""")
    with local(work,ASTERING_USAGE_ADMIN_IDS=uid+','+str(reader[0]),
               ASTERING_SETTINGS_ADMIN_IDS=uid,ASTERING_SUPERADMIN_IDS=uid) as api:
        assert api.startswith("http://127.0.0.1:")
        config={"api":api,"admin":admin[1],"member":member[1],"reader":reader[1],"proof":proof}
        env={k:os.environ[k] for k in ("PATH","HOME","TMPDIR","LANG","ENGINE","BROWSER_PATH") if k in os.environ}
        env["ASTERING_EVIDENCE"]=str(lab)
        for key in ("LD_LIBRARY_PATH","XDG_DATA_DIRS","GIO_EXTRA_MODULES","GST_PLUGIN_PATH_1_0",
                    "__EGL_VENDOR_LIBRARY_DIRS","LIBGL_DRIVERS_PATH","LIBGL_ALWAYS_SOFTWARE","EGL_PLATFORM"):
            if key in os.environ:
                env[key]=os.environ[key]
        subprocess.run(["node","tests/management.mjs"],cwd=root/"web",env=env,
                       input=json.dumps(config),text=True,check=True)
    assert sql(f"SELECT status||':'||(deletion_scheduled_at IS NULL)::text FROM users WHERE id={member[0]}")=="0:true"
