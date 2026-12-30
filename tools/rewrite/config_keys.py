"""Inventory .81 config declarations and Rust consumers, never deployment values."""
from collections import Counter
import csv
from io import StringIO
import re
from pathlib import Path
import sys
from legacy_source import read_text

ROOT=Path(__file__).resolve().parents[2]
BASE=Path("pkg/config/config.go")
APP=Path("server/crates/app/src")
DEST=ROOT/"docs/rewrite/CONFIG.csv"
KEY=re.compile(r'^\s*([A-Za-z0-9_]+)\s+Key\s*=\s*[\x60"]([^\x60"]+)')
ALLOWED=set((ROOT/APP/"config/keys.txt").read_text().splitlines())

# Point at the actual consumer. A diagnostic check does not imply support.
FILES=("config.rs", "config/database.rs", "config/defaults.rs", "features.rs", "openid.rs", "ldap.rs", "collaboration.rs",
       "collaboration/grants.rs", "config/policy.rs", "drive.rs", "drive/object.rs", "drive/unsplash/photos.rs", "traffic/settings.rs", "cross_origin.rs", "listener.rs",
       "notifications/mail.rs", "system/mail.rs", "system/mail/delivery/queue.rs", "drive/gravatar.rs", "webhooks.rs", "webhooks/dispatch.rs",
       "imports/cloud/auth.rs", "imports/limits.rs", "telemetry/reports.rs","telemetry/output.rs", "telemetry/metrics.rs", "resources/branding.rs", "repair/previews.rs", "cli/diagnostics.rs")
SRC={p:(ROOT/APP/p).read_text().splitlines() for p in FILES}

LIMITED={
    "database.path":"PG 不打开本地数据库文件。使用 sqlite 的实例仍需离线迁移数据。",
    "database.tls":"只允许关闭。MySQL 专用，PostgreSQL 请改用 sslmode 和 sslrootcert。",
    "plugins.enabled":"Go 插件未迁移。只允许关闭。",
    "plugins.dir":"插件关闭时不访问旧目录。",
    "plugins.loader":"保留 native 或 yaegi 值，不加载可执行代码。",
}
for prefix in ["outgoingrequests.","webhooks."]:
    LIMITED[prefix+"proxyurl"]="部署代理未迁移。禁止带代理地址启动，避免绕开旧部署的出口限制。"
    LIMITED[prefix+"proxypassword"]="旧代理未迁移。只允许空值。"
    LIMITED[prefix+"allownonroutableips"]="全局私网例外不兼容，只允许关闭。"

DIFFERENCES={
    "autotls.enabled":"仅 TCP、HTTPS 和单个 DNS 域名。启用时使用私有本地目录及 ACME，禁止同时启用 Unix 套接字。",
    "autotls.email":"仅自动签发时用于联系证书账户。诊断不触发注册或签发。",
    "autotls.renewbefore":"沿用 Go 时长语法。非正值设为 30 天，提前量不超过证书寿命的一半。",
    "sentry.enabled":"显式开启时只发送 HTTP 5xx 状态、受控请求方法和路由模板。默认关闭。",
    "sentry.dsn":"必须为可公开解析的 HTTPS 项目 DSN。只使用公钥，禁止转发私网、重定向及代理。",
    "sentry.frontendenabled":"登录后仅报告固定错误类别。跳过账号、异常消息、请求内容及调用栈。",
    "sentry.frontenddsn":"经本站独立队列转发，地址不下发浏览器，同样限制 HTTPS 出站。",

    "outgoingrequests.timeoutseconds":"默认 30 秒，可缩短云端迁移、头像、背景、OpenID 与授权请求的时限。0 仍保留各自的最长时限。",
    "migration.claimtimeout":"默认 5m。0 停止过期回收。带 .81 上传文件的任务始终保留。",
    "migration.maxcsvrows":"CSV 识别、预览与导入最多 10 万行。",
    "migration.maxitems":"按来源归一化后最多 50 万项。备份解包时先行限制 10 万项。",
    "migration.vikunjafile.maxsize":"压缩包不超过 64 MiB 或上传限额，解包不超过 128 MiB。按配置进一步收紧。",
    "migration.vikunjafile.maxfiles":"压缩包最多 2 万条，默认允许 1 万个上传文件。",
    "migration.vikunjafile.maxuserstorage":"备份导入前与写入事务末分别检查用户已占和新增空间。",
    "service.customlogourl":"需配置 WEB_ROOT。站内根路径或 HTTPS 图片，禁止内联及凭据。",
    "service.customlogourldark":"同一站点的暗色或星辰主题图标，缺失则回用浅色图标。",
    "service.secret":"必须稳定配置，新服务不自动生成。凭据文件为空或不可读时拒绝启动。",
    "service.jwtsecret":"仅当 service.secret 缺失或为字面空字符串时采用。空白、新键解析错误和无有效密钥均拒绝。",
    "service.interface":"默认监听回环，localhost:端口固定为 IPv4 回环。显式 Unix socket 优先。",
    "service.unixsocket":"应用服务器使用单个 Unix 路径，启动时不删除已存在的文件。",
    "service.unixsocketmode":"默认 0o660，拒绝无属主写权限或所有人可写的模式。",
    "cors.origins":"支持完整来源或端口通配，拒绝全局星号。默认只放行公开站点。",
    "cors.enable":"只用于 API、探针和显式授权的 MCP 来源，账户切换和语音仍要求同源。",

    "service.apiurl":"用于识别已有富文本中本站图片的地址。",
    "service.enableregistration":"默认关闭，本地认证关闭时保持不可注册。",
    "service.enableemailreminders":"另需显式开启相应的捕获、调度与投递作业。",
    "auth.openid.providers":"接受按名称分组的 YAML 对象和完整 JSON。显式验证提供商设置。",
    "service.rootpath":"相对根目录以显式配置文件所在目录为基准。仅有环境变量时以工作目录为基准。dump 默认在此写入。",
    "files.basepath":"相对路径从服务根目录解析，绝对路径保持不变。S3 对象前缀使用原值。",
    "files.type":"本地文件或显式 S3，账户数据与临时文件仍依赖私有本地目录。",
    "database.schema":"当前只接受 public。",
    "database.type":"生产服务仅 PostgreSQL，其他引擎另走离线转换。",
    "database.host":"支持单个主机、IPv6 或 Unix 目录以及可选端口。DATABASE_URL 优先。进程继承的 PGHOSTADDR 与明确的 TCP 目标冲突时拒绝连接。",
    "database.sslmode":"verify-full 验链和服务端名称。指定 sslrootcert 时 require 提升为 verify-ca。URL 模式与显式配置不能冲突。",
    "database.sslcert":"客户端 PEM，必须与 sslkey 成对。仅允许强制 TLS。",
    "database.sslkey":"客户端 PEM 私钥路径。不会在诊断输出中显示。仅允许强制 TLS。",
    "database.sslrootcert":"自有 CA 文件路径。需配合 verify-ca、verify-full 或 require。",
    "database.maxopenconnections":"业务池正数硬上限，默认 12。启用实时订阅时另有单个 LISTEN。",
    "database.maxidleconnections":"空闲连接保留上限，0 立即断开。正数在连接归还后合并清理。",
    "database.maxconnectionlifetime":"按毫秒计算。0 不做年龄轮换，不影响空闲回收。",

    "mailer.skiptlsverify":"旧值保留，doctor 标记为异常。",
    "mailer.authtype":"仅支持 plain、login、cram-md5 和 none。",
    "mailer.enabled":"加密的运行时设置优先，账户邮件和通知投递另需打开作业。",
    "log.path":"标准文件日志与管理员审计默认目录，不得包含符号链接。",
    "metrics.enabled":"开启后必须同时设置独立用户名和密码。默认关闭，仅 /api/v1/metrics。",
    "metrics.username":"只用于指标 HTTP Basic 认证。与应用登录身份无关。",
    "metrics.password":"只用于指标 HTTP Basic 认证。推荐文件引用。",
    "metrics.pprof":"仅接受关闭。Rust 不提供 Go 调试接口。",
    "service.ipextractionmethod":"默认 direct，xff 或 realip 时须显式列出受信代理。",
    "service.trustedproxies":"仅信任指定 CIDR，无隐式本地、私网信任。",
    "ratelimit.noauthlimit":"每分钟鉴权、常规 WS 和语音 WS 分开计数。已通过授权的连接转入个人额度。",
    "ratelimit.tokenrefreshlimit":"每分钟会话续期、OAuth 交换额度，独立于登录。",
    "ratelimit.basicauthlimit":"按分钟预占，验证成功归还；DAV 与 Atom 共用。",
    "ratelimit.store":"仅 memory、redis 及使用 keyvalue.type 的兼容别名。",
    "ratelimit.kind":"按 IP 或已校验身份。无有效身份时按 IP。",
    "ratelimit.enabled":"仅控制全局限额，不关闭凭据、Basic 和语音保护。",
    "keyvalue.type":"仅用作 ratelimit.store=keyvalue 的限额后端选择和旧预览清理。",

    "webhooks.enabled":"投递和捕获另有显式开关。",
    "webhooks.timeoutseconds":"仅用于 Webhook 投递。其他出站请求不继承。",
    "defaultsettings.overdue_tasks_reminders_time":"账户首次初始化及逾期邮件的回退时间。小时 0–23，分钟两位。",
    "defaultsettings.language":"新账户未提供语言时采用，支持 .81 语言代码。",
    "defaultsettings.timezone":"未知值或未设置时，使用 service.timezone。",
    "defaultsettings.default_project_id":"新用户完成授权后仍须对目标有写权限，否则保留个人 Inbox。",
    "defaultsettings.avatar_file_id":"只允许重新使用已公开给站内登录用户的有效头像。不会公开私人网盘原件。",
    "defaultsettings.avatar_provider":"沿用旧头像标识。Gravatar 另需开启 ASTERING_AVATAR_NETWORK。",
    "avatar.gravatarexpiration":"进程内头像缓存时长，默认 3600 秒。0 关闭缓存复用。",
    "avatar.gravatarbaseurl":"公共 HTTPS 基础地址。另需显式开启 ASTERING_AVATAR_NETWORK。",
    "mailer.queuelength":"账户通知队列 2 至 4096，默认 100。0 或 1 保留两个邮箱变更凭据发送位置。",
    "mailer.queuetimeout":"空闲 SMTP 连接复用时间，默认 30 秒，最多 3600 秒。0 每次关闭。",
}
PENDING={
    "database.path":"文件数据库走独立离线转换。",
    "database.tls":"不作为 PostgreSQL 的 sslmode 别名。",
    "service":"需要独立的服务行为或前端实现。",
    "database":"连接池或连接凭据需要额外映射。",
    "sentry":"不自动启用外部错误上报。",
    "log":"tracing 固定输出，不沿用原日志路由。",
    "ratelimit":"需要核对速率策略、窗口和跨进程限制。",
    "files":"在线文件目录当前使用本地存储。",
    "migration":"另需核对导入上限及超时。",
    "cors":"目前需由反向代理配置跨域。",
    "metrics":"非原版 metrics 或 pprof 接口。",
    "defaultsettings":"需要映射到账户首次初始化。",
    "webhooks":"旧代理策略不能自动放宽出网限制。",
    "outgoingrequests":"不沿用旧出站代理或私网例外。",
    "plugins":"旧 Go 插件 ABI 无法直接载入。",
}


def classify(name):
    key=name.upper().replace(".","_")
    if name=="license.key":
        return "兼容忽略",str(APP/"config/file/yaml.rs"),"仅允许旧配置解析。独立模块由 ASTERING_MODULES 控制，不读取原权益。"
    if name in LIMITED:
        return "仅停用兼容",str(APP/"config/policy.rs"),LIMITED[name]
    if name in {"service.rootpath","database.schema"}:
        src=APP/"config/file.rs"
        return "条件映射",str(src),DIFFERENCES[name]
    for p,lines in SRC.items():
        cloud=p=="imports/cloud/auth.rs" and name.startswith(("migration.trello.","migration.todoist.","migration.microsofttodo."))
        for line in lines:
            if (cloud and '"MIGRATION_{}_{}"' in line) or f'"{key}"' in line or f'"ASTERING_{key}"' in line:
                origin=str(APP/p)
                if name.startswith("files.s3."):
                    return "条件映射",origin,"仅显式 S3 提供商。需要单独验证存储迁移、权限和恢复。"
                if name.startswith("redis."):
                    return "条件映射",origin,"只用于共享限流窗口和 repair attachment-previews 清理旧缓存。"
                if p=="repair/previews.rs":
                    return "仅清理旧缓存",origin,"只用于 repair attachment-previews，不能启动在线 Redis。"
                if p=="cli/diagnostics.rs":
                    return "仅诊断",origin,PENDING[name.split(".")[0]]
                if name in DIFFERENCES:
                    return "条件映射",origin,DIFFERENCES[name]
                if name.startswith("defaultsettings."):
                    return "条件映射",origin,"仅账户首次初始化。机器人禁用邮件和可发现性。"
                if name.startswith("log."):
                    return "条件映射",origin,"异步有界队列。仅输出静态事件元数据和受限数字，忽略外部日志、SQL 文本、路径值和账号。"
                if name.startswith("mailer."):
                    return "条件映射",origin,"加密的管理员运行时设置优先。"
                if name.startswith("audit."):
                    return "条件映射",origin,"独立操作日志，默认关闭。开启时须配置管理员专用日志目录。"
                if name.startswith("auth.ldap."):
                    return "条件映射",origin,"LDAP 要求受信 TLS，仅回环可显式明文。"
                return "已读取",origin,"仍需对照默认值、边界及组合。"
    if name=="service.testingtoken":
        return "不迁移","—","拒绝测试凭据进入正式认证链。"
    return "待适配","—",PENDING.get(name) or PENDING[name.split(".")[0]]


def generate():
    data=StringIO()
    writer=csv.writer(data,lineterminator="\n")
    writer.writerow([".81 YAML 路径","Go 声明","Astering 环境键","旧环境键","读取状态","显式 YAML","Rust 读取位置","说明"])
    seen=set()
    counts=Counter()
    for i,line in enumerate(read_text(BASE).splitlines(),1):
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
        accepted=status in {"已读取","条件映射","仅清理旧缓存","仅停用兼容","兼容忽略"}
        if accepted!=(name in ALLOWED):
            raise RuntimeError(f"review YAML policy for {name}")
        yaml=status if status in {"仅清理旧缓存","仅停用兼容","兼容忽略"} else ("接入" if accepted else "拒绝")
        writer.writerow([name,f"{BASE}:{i}","ASTERING_"+field,"VIKUNJA_"+field,status,yaml,reader,detail])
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
