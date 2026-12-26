"""Inventory .81 config declarations and Rust consumers, never deployment values."""
from collections import Counter
import csv
from io import StringIO
import re
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[2]
BASE=Path("pkg/config/config.go")
APP=Path("server/crates/app/src")
DEST=ROOT/"docs/rewrite/CONFIG.csv"
KEY=re.compile(r'^\s*([A-Za-z0-9_]+)\s+Key\s*=\s*[' + chr(96) + r'"]([^' + chr(96) + r'"]+)')

# Point at the actual consumer. A diagnostic check does not imply support.
FILES=("config.rs", "features.rs", "openid.rs", "ldap.rs", "collaboration.rs",
       "collaboration/grants.rs", "drive.rs", "drive/unsplash/photos.rs",
       "notifications/mail.rs", "system/mail.rs", "webhooks.rs", "webhooks/dispatch.rs",
       "imports/cloud/auth.rs", "cli/diagnostics.rs")
SRC={p:(ROOT/APP/p).read_text().splitlines() for p in FILES}

DIFFERENCES={
    "service.secret":"必须稳定配置，新服务不自动生成。",
    "service.jwtsecret":"兼容别名，优先使用 service.secret。",
    "service.interface":"仅 TCP 的 IP 与端口，默认监听回环。",
    "service.apiurl":"用于识别已有富文本中本站图片的地址。",
    "service.enableregistration":"默认关闭，本地认证关闭时保持不可注册。",
    "service.enableemailreminders":"另需显式开启相应的捕获、调度与投递作业。",
    "auth.openid.providers":"读取完整 JSON 对象，尚未验证嵌套环境覆盖及配置文件转码。",
    "database.type":"生产服务仅 PostgreSQL，其他引擎另走离线转换。",
    "database.host":"单个主机与可选端口。DATABASE_URL 优先。",
    "database.sslmode":"由 SQLx 解析，旧证书三项和代理链仍待实测。",
    "mailer.skiptlsverify":"旧值保留，doctor 标记为异常。",
    "mailer.authtype":"仅支持 plain、login、cram-md5 和 none。",
    "mailer.enabled":"加密的运行时设置优先，账户邮件和通知投递另需打开作业。",
    "log.path":"当前只用于审计日志默认目录。",
    "ratelimit.noauthlimit":"进程内凭据请求限额，待多节点测试。",
    "ratelimit.tokenrefreshlimit":"进程内刷新限额，待多节点测试。",
    "webhooks.enabled":"投递和捕获另有显式开关。",
    "webhooks.timeoutseconds":"仅用于 Webhook 投递。其他出站请求不继承。",
    "defaultsettings.overdue_tasks_reminders_time":"用于逾期邮件汇总未填值时的回退时间。",
    "license.key":"只接受真实有效授权。无授权时相关操作关闭。",
}
PENDING={
    "service.unixsocket":"目前只支持 TCP 监听。",
    "service.unixsocketmode":"依赖 Unix socket 支持。",
    "service.rootpath":"需要先确定配置文件和相对路径基准。",
    "service.ipextractionmethod":"尚未启用转发头信任。",
    "service.trustedproxies":"尚未启用转发头信任。",
    "database.path":"文件数据库走独立离线转换。",
    "database.schema":"迁移工具当前仅管理 public。",
    "database.tls":"不作为 PostgreSQL 的 sslmode 别名。",
    "service":"需要独立的服务行为或前端实现。",
    "database":"连接池或连接凭据需要额外映射。",
    "mailer":"队列和等待周期当前使用固定上限。",
    "redis":"当前没有 Redis 后端。",
    "sentry":"不自动启用外部错误上报。",
    "log":"tracing 固定输出，不沿用原日志路由。",
    "ratelimit":"需要核对速率策略、窗口和跨进程限制。",
    "files":"在线文件目录当前使用本地存储。",
    "migration":"另需核对导入上限及超时。",
    "cors":"目前需由反向代理配置跨域。",
    "avatar":"需要头像代理支持。",
    "keyvalue":"不沿用旧缓存后端。",
    "metrics":"非原版 metrics 或 pprof 接口。",
    "defaultsettings":"需要映射到账户首次初始化。",
    "webhooks":"旧代理策略不能自动放宽出网限制。",
    "outgoingrequests":"不沿用旧出站代理或私网例外。",
    "autotls":"证书暂由反向代理管理。",
    "plugins":"旧 Go 插件 ABI 无法直接载入。",
}


def classify(name):
    key=name.upper().replace(".","_")
    for p,lines in SRC.items():
        cloud=p=="imports/cloud/auth.rs" and name.startswith(("migration.trello.","migration.todoist.","migration.microsofttodo."))
        for index,line in enumerate(lines,1):
            if (cloud and '"MIGRATION_{}_{}"' in line) or f'"{key}"' in line or f'"ASTERING_{key}"' in line:
                origin=f"{APP/p}:{index}"
                if p=="cli/diagnostics.rs":
                    return "仅诊断",origin,PENDING[name.split(".")[0]]
                if name in DIFFERENCES:
                    return "条件映射",origin,DIFFERENCES[name]
                if name.startswith("mailer."):
                    return "条件映射",origin,"加密的管理员运行时设置优先。"
                if name.startswith("audit."):
                    return "条件映射",origin,"需要相应的正式许可。"
                if name.startswith("auth.ldap."):
                    return "条件映射",origin,"LDAP 要求受信 TLS，仅回环可显式明文。"
                return "已读取",origin,"仍需对照默认值、边界及组合。"
    if name=="service.testingtoken":
        return "不迁移","—","拒绝测试凭据进入正式认证链。"
    return "待适配","—",PENDING.get(name) or PENDING[name.split(".")[0]]


def generate():
    data=StringIO()
    writer=csv.writer(data,lineterminator="\n")
    writer.writerow([".81 YAML 路径","Go 声明","Astering 环境键","旧环境键","读取状态","Rust 读取位置","说明"])
    seen=set()
    counts=Counter()
    for i,line in enumerate((ROOT/BASE).read_text().splitlines(),1):
        m=KEY.match(line)
        if not m:
            continue
        name=m.group(2).lower()
        field=name.upper().replace(".","_")
        if field in seen:
            raise RuntimeError(f"duplicate mapping for {field}")
        seen.add(field)
        status,reader,detail=classify(name)
        counts[status]+=1
        writer.writerow([name,f"{BASE}:{i}","ASTERING_"+field,"VIKUNJA_"+field,status,reader,detail])
    if len(seen)!=185:
        raise RuntimeError("Review updated configuration declarations")
    print(len(seen),dict(counts))
    return data.getvalue()


if __name__=="__main__":
    data=generate()
    if sys.argv[1:]==["--write"]:
        DEST.write_text(data,encoding="utf-8-sig")
    elif sys.argv[1:] or DEST.read_text(encoding="utf-8-sig")!=data:
        raise SystemExit("Check Rust consumers, then refresh with --write")
