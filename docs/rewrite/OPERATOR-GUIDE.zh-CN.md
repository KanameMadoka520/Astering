# Astering 3.0 候选版自用指南

[English](OPERATOR-GUIDE.en.md)

本指南适用于在 Linux 本机使用 Rust 服务和随包 Svelte 网页。所有命令都以独立环境、合成数据和已核准的本地运行包为前提。旧版 .81 继续在原环境运行，本指南只使用独立的数据库、文件目录、配置和回环地址。README 中的 .81 SQLite 新装示例属于旧版。当前候选版使用 PostgreSQL 的 `public` 模式。

| 范围 | 当前状态 |
| --- | --- |
| 本地候选包 | 已有固定提交的 Linux amd64 包证据。可在本机核对归档、从空库安装、验证任务和附件，并在合成数据上演练升级、撤回和再次升级。 |
| 自用美术与依赖 | 自用包保留原阿罗娜头像。包内的第三方许可、署名与来源说明见 `site/credits/`。对外分发需另核头像及其他资源的授权范围。 |
| 正式发布与实际现场 | 最终交付包及其端到端验收、目标主机的身份和代理/TLS、最近一致性备份的恢复、外部投递对账仍需按实际目标验证。Android 物理设备、WebView 后台录音和实际提醒送达是独立的验收项。 |

按包的提交与摘要对应[分发记录](DISTRIBUTION.md)、[容器演练证据](HANDOVER.md)、[依赖与资源来源](DEPENDENCIES.md)和[当前状态](STATUS.md)。历史证据适用于各自记录的版本。

## 交付 ZIP 快速试用

**首次试用请用空库。** 每个状态目录只认创建它的运行包。继续试用旧版时，用原 ZIP 的 `open` 命令。需要保留数据换包时，先备份并在独立副本中按[私有安装与升级](PRIVATE-INSTALL.md)验证，切勿对旧库使用 `init`。

在解压后的根目录执行以下命令。`5432` 是 PostgreSQL 端口。网页固定使用本机 `13458`，请保持该端口空闲。使用 Linux x86-64 普通账户，先确认系统提供 glibc 2.34 或更高版本和 `libgcc_s.so.1`。另需 Python 3.11+、Bash、GNU tar、coreutils、cmp、flock、OpenSSL 和专用的本地 PostgreSQL 空库。使用 ZIP 内「开始使用.md」的新建库示例，也可参照[私有安装第 1 节](PRIVATE-INSTALL.md)并替换所有示例名称。已有库或角色重名时请换一组新名称，保留原账户和口令。在单独的受保护文件中保存**这个测试库**的口令。下例端口、库名、角色和口令文件路径请按本机实际值替换。

```bash
bash start-local.sh verify
bash start-local.sh init 5432 astering_trial_349f astering_trial_349f "$HOME/.astering-trial-349f-db-password"
```

使用提示分别设置 `lab-operator` 和 `lab-peer` 的口令。快捷脚本固定关闭注册、外发邮件、Webhook、自动化、提醒投递和 Bark。网络仍可用，手动调用已配置的外部服务仍可能向其发送数据。你可以保存提醒，快捷脚本不会到点投递。它会清除外部环境设置，验证实际投递请使用第 2 节手动启动方式，按第 4 节设置。确认服务成功监听后，用本机浏览器打开 <http://127.0.0.1:13458/>，按第 3 节试用。Ctrl+C 退出。再次启动时，使用首次运行输出的 `STATE` 绝对路径，例如 `bash start-local.sh open "/home/me/astering-lab.ABC12345"`。保留这个目录、原库、口令文件和解压的交付包。示例是本机隔离试用，包含凭据的个人状态目录不能加入分享包。

启动入口先验证归档和已安装文件，再检查数据库。同一状态目录被锁定、检查时网页端口已被占用、初装库非空，都会拒绝继续。端口检查不会保留端口。如果建库后发生端口冲突，请保留状态目录，释放端口后使用原包的 `open` 重开。进入迁移后即使操作中断也会保留状态目录。若已完成迁移但尚未创建两个账户，`open` 会继续提示。需要排查时参阅第 6 节。以下第 1、2 节为手动安装方式，请勿对同一库重复初始化。

## 将个人内容从旧试用包带到新包

1. 在旧试用包的解压目录用原包的 `bash start-local.sh open "旧 STATE 的绝对路径"` 启动，使用要接续内容的旧账户登录。打开「账户与显示」→「个人设置」→「导出个人数据」，选择「申请导出」或「重新申请导出」。按提示输入该账户口令。等页面显示新数据包已准备好，再点「下载 ZIP」。保留下载的完整 ZIP，无需解压，也无需等待邮件。
2. 确认下载完成，关闭旧包的浏览器标签页，在旧包终端按 Ctrl+C 正常停止。两包都使用 `http://127.0.0.1:13458/`，须先释放旧包占用的端口。按新版「开始使用」为新包准备独立空库、专用数据库角色、口令文件和新状态目录。保留旧包、旧状态目录、旧库及其口令文件。需要重开旧试用时，仍使用原包和原 `STATE`。
3. 在另一个浏览器配置文件访问新包，避免两个同源站点共用缓存、站点数据和登录会话。登录新试用账户，打开「账户与显示」→「个人设置」→「导入数据」→「Astering / Vikunja」。依次点「选择文件」「核对导入」「开始导入」。等「导入已完成」后点「查看项目」，核对项目、任务正文、视图及附件。重复导入会产生副本，请先核对已有结果。

个人 ZIP 用于接续个人内容。账户身份、原有共享权限、服务密钥与外部连接配置需另行保全。星图内容、未附到任务的网盘原件和阿罗娜会话需要分别导出或下载。需要保留整套实例时，请在停止写入后一起备份数据库、文件目录、原密钥和配置。若使用对象存储，还要保存同一时点的对象原件与版本清单。用独立副本验证恢复。

## 1. 核对运行包

从可信的本地来源取得归档，并从独立留存的交付记录取得源码提交和预期 SHA-256。解开自用交付 ZIP，在根目录用 Python 3.11 或更高版本运行下列命令。校验器只依赖标准库，也能在匹配的源码检出中运行。仅持有可信的 tar.gz 时，用第 2 节的独立摘要核对，另从交付记录确认对应提交。`ARCHIVE` 为本地归档的绝对路径，`REVISION` 和 `ARCHIVE_SHA256` 分别是交付记录的提交与摘要。先核对来源，再验证摘要和清单。

```bash
python3 -B tools/rewrite/distribution/package.py "$ARCHIVE" \
  --commit "$REVISION" --sha256 "$ARCHIVE_SHA256"
```

以下是可选的开发验收。需要匹配的 Git 工作树、Python 的 requests 依赖、Docker、Compose 和本地已缓存的构建与数据库镜像。仅使用交付 ZIP 时可直接进入第 2 节。它使用随机实验项目和私有网络，数据库与应用均无宿主端口映射。预期结果包括版本一致、空库初始化成功、网页和静态资源可用，以及替换应用后任务和原始附件仍可读取。

```bash
python3 -B tools/rewrite/distribution/rehearse.py "$ARCHIVE" \
  --commit "$REVISION" --sha256 "$ARCHIVE_SHA256"
```

## 2. 从空库安装并打开网页

下列是同一已校验包的本机前台用法。准备 Linux x86-64 主机（本包依赖 GNU 动态加载器、glibc 2.34 或更高版本和 `libgcc_s.so.1`）、GNU `sha256sum`、`openssl`、可用的回环端口和专用的本地 PostgreSQL 实例。隔离演练使用 PostgreSQL 18.7，见[容器演练记录](HANDOVER.md)。数据库服务的管理员先建一个空库，由独立的非超级用户应用角色拥有，赋予该角色在 `public` 中创建和管理应用对象的权限。把 `LAB_PG_PORT`、`LAB_PG_NAME`、`LAB_PG_USER` 和 `LAB_PG_PASSWORD_FILE` 设置为这个空库的参数。最后一项是只含数据库口令的受保护本地文件绝对路径。

在没有站点环境变量的交互式 Bash 终端内执行。先把命令保存成脚本，再用 Bash 运行，避免粘贴多行时后面的指令落入口令输入。此处需要第 1 节的 `ARCHIVE` 和 `ARCHIVE_SHA256`。程序解包到新目录，示例的状态、密钥和文件放在当前普通账户的个人目录中。把归档放在由当前账户控制的目录中，校验和解包使用同一个文件。以下命令使用环境变量配置。若使用配置文件，给相关命令一致传入 `--config /absolute/path/to/lab-config.yml`。以普通账户运行，保留状态目录直到演练与备份核验结束。

```bash
set -e
umask 077
[[ "${ARCHIVE_SHA256:?}" =~ ^[0-9a-f]{64}$ ]] || exit 1
[[ "${ARCHIVE:?}" = /* && -f "$ARCHIVE" ]] || exit 1
actual=$(sha256sum < "$ARCHIVE")
[[ "${actual%% *}" == "$ARCHIVE_SHA256" ]] || { echo "SHA-256 mismatch" >&2; exit 1; }
STATE=$(mktemp -d "$HOME/astering-lab.XXXXXXXX")
printf 'STATE=%s\n' "$STATE"
mkdir "$STATE/runtime" "$STATE/files"
tar -xzf "$ARCHIVE" -C "$STATE/runtime"
APP="$STATE/runtime/astering"
openssl rand -hex 32 >"$STATE/service-secret"

unset DATABASE_URL
export ASTERING_DATABASE_TYPE=postgres ASTERING_DATABASE_SCHEMA=public
export ASTERING_DATABASE_HOST="127.0.0.1:${LAB_PG_PORT:?}"
export ASTERING_DATABASE_DATABASE="${LAB_PG_NAME:?}"
export ASTERING_DATABASE_USER="${LAB_PG_USER:?}"
export ASTERING_DATABASE_PASSWORD_FILE="${LAB_PG_PASSWORD_FILE:?}"
export ASTERING_SERVICE_SECRET_FILE="$STATE/service-secret"
export ASTERING_SERVICE_INTERFACE=127.0.0.1:13458
export ASTERING_SERVICE_PUBLICURL=http://127.0.0.1:13458/
export ASTERING_SERVICE_ENABLEREGISTRATION=false
export ASTERING_SERVICE_TIMEZONE=Etc/UTC
export ASTERING_FILES_BASEPATH="$STATE/files"
export ASTERING_WEB_ROOT="$STATE/runtime/site"
export ASTERING_SERVICE_ROOTPATH="$STATE"
export ASTERING_MAILER_ENABLED=false ASTERING_WEBHOOKS_ENABLED=false
export ASTERING_JOBS_AUTOMATIONS=0 ASTERING_JOBS_REMINDERS=0 ASTERING_JOBS_MAIL=0
export ASTERING_JOBS_NOTIFICATION_MAIL=0 ASTERING_JOBS_BARK=0

"$APP" version
if [[ $("$APP" migrate status) == empty ]]; then
  "$APP" migrate init
else
  printf '%s\n' 'Expected a separate, empty PostgreSQL database.' >&2
  exit 1
fi
"$APP" migrate status
"$APP" doctor
(
  before=$(stty -g)
  trap 'stty "$before"' EXIT
  stty -echo
  "$APP" user create -u lab-operator -e lab-operator@example.test --language zh-CN
  "$APP" user create -u lab-peer -e lab-peer@example.test --language zh-CN
)
"$APP" web
```

`migrate status` 初始化后应报告 `base=.81 revisions=N/N action=status`，其中数字取自当前包。`doctor` 会在指定文件目录短暂创建探针，本例只在专用新目录执行。创建账户时终端会要求输入和确认密码，示例在提示前用 `stty` 关闭回显，创建结束后恢复原终端设置。请勿让自动化程序向交互提示抢先输入，非交互供给请用 CLI 的 `--password-stdin` 配合受控管道。示例为后续协作验证创建两个普通账户，各自使用独立口令。仅需单人试用可以跳过第二条 `user create`。记录 CLI 返回的数字账户 ID，记下运行时输出的状态目录。保持注册关闭。应用在前台运行，从同一台机器打开 `http://127.0.0.1:13458/`。可在第二个终端运行本机探针，之后用 Ctrl+C 让前台实例正常退出。

```bash
curl --noproxy '*' -fsS http://127.0.0.1:13458/ready
curl --noproxy '*' -fsS http://127.0.0.1:13458/web-version.json
```

## 3. 登录后完成第一个工作流

1. 用刚建的临时账户登录。在「账户与显示」→「个人设置」→「常规与偏好」选择显示语言、时区和默认视图；修改后保存。建议先把工作台、日历和提醒约定在同一时区核对。
2. 在工作台选「新建项目」，进入项目列表或看板，新增一件合成任务并打开详情。填写说明和截止时间；需要主动提醒时，另外添加明确的提醒时间。回到看板移动任务，在日历日程中读回日期，重载后核对持久化结果。
3. 附加一份合成文本，在任务或网盘打开并核对原件。笔记可以先创建纯文字并保存；录音、阿罗娜、外部图片和联网连接都可留待单独的受控测试。
4. 换一个浏览器配置文件，用刚才在终端创建的第二个实验账户 `lab-peer` 登录。先确认无法读取第一个账户的私有项目和附件，再用项目共享授予最小所需的读、写或管理角色。验证授权和撤回，最后退出实验账户。在「账户与显示」→「个人设置」→「登录设备」核对会话，需要时撤销指定设备。启用了两步验证且使用本地账户时，可在同一处的「两步验证」配置。

## 4. 站点角色、配置和提醒

| 操作 | 所需能力或配置 |
| --- | --- |
| 创建普通用户 | 管理员在受控终端用 `astering user create`。日常操作使用普通账户；从 CLI 结果取得实际的数字 ID。 |
| 管理账户状态和凭据 | 仅把受信任的 ID 放入 `ASTERING_SUPERADMIN_IDS`，多个 ID 用逗号分隔。在具备对应模块的站点可见「账号管理」。项目的访问权仍由资源共享决定。 |
| 查看用量统计 | 单独使用 `ASTERING_USAGE_ADMIN_IDS`，权限范围是相应统计。 |
| 管理站点发信等设置 | 单独使用 `ASTERING_SETTINGS_ADMIN_IDS`。相应入口为「发信配置」。数据库里的 `is_admin` 由 `user set-admin ID --admin` 或 `--no-admin` 修改，站点运维名单独立维护。 |

独立安装请生成独立服务密钥。演练旧站副本时，服务密钥、数据库、文件目录（含隐藏加密配置）、运行身份及文件权限需要成套保留。候选程序支持显式配置文件和已登记的环境变量；受支持的 `_FILE` 变量用于从文件读取值。配置变量以 [配置清单](CONFIG.csv) 为准。独立数据库示例使用分项设置；若采用 `DATABASE_URL`，它决定连接目标，SSL 设置须与之相符。将口令、密钥和真实外部地址留在受控配置中。

在手机等窄屏上，先进入「个人设置」再展开「更多设置」，即可找到「通知中心」「手机推送」以及当前角色有权使用的「账号管理」「发信配置」。

个人偏好位于「账户与显示」→「个人设置」→「常规与偏好」→「任务与邮件提醒」。「接收任务提醒邮件」和「每天汇总逾期任务」按账户保存；启用汇总后再设发送时刻。「通知中心」可用来核对站内结果。

- `ASTERING_JOBS_REMINDERS=1` 启用服务端的显式和周期任务提醒。首次文字试用可保持任务关闭；启用实验时用合成任务和明确的提醒时间。
- `ASTERING_JOBS_NOTIFICATION_MAIL=1` 启用通知邮件消费，仍需启用站点 SMTP。单独的 `ASTERING_JOBS_MAIL=1` 负责验证、找回密码、注销和安全提醒等账户邮件。已保存的 `.tcymc-smtp.enc` 优先于 SMTP 环境配置；它与服务密钥一起备份。在隔离环境仅使用经批准的本机邮件接收替身。
- Bark 位于「账户与显示」→「个人设置」→「手机推送」，每个账户可保存一个目的地。服务端 Bark 投递由 `ASTERING_JOBS_BARK=1` 启用。供应商接受请求、手机收到提醒和用户成功保存设置是三种独立结果。首次安装保持外发关闭。

详见[站点设置](../../server/crates/app/src/system/README.md)和[提醒与邮件任务开关](../../server/crates/app/src/notifications/mail/README.md)。

## 5. 在隔离副本升级、撤回并再次升级

请从与运行包提交一致的 Git 工作树根目录执行本节命令，快速试用 ZIP 没有独立运行演练所需的完整源代码。完整的旧站流程使用固定的本地 .81、PostgreSQL 和语音镜像。准备获准的 `SYNTHETIC_VOICE` 基准目录。这个专用探针需要能在临时目录设置 UID 1000 的权限，具体要求见[容器演练](HANDOVER.md)。它在随机实验项目中生成账户和文件。

```bash
python3 -Bu tools/rewrite/distribution/rehearse.py "$ARCHIVE" \
  --commit "$REVISION" --sha256 "$ARCHIVE_SHA256" \
  --host-sample "$SYNTHETIC_VOICE/generated-oral/00.wav"
```

如需核验自己的备用流程，在独立环境准备一套合成 .81 数据和固定旧镜像，走完整备份链路。

1. 记录旧镜像、包提交和摘要、身份和权限、配置以及外部存储范围。先停止接收新工作，让实际在途上传、导入、导出、录音、阿罗娜和投递排空并核对回执。对状态未知的外发保留记录并对账。停止所有写入方后制作一致性备份，还原数据库、文件、原服务密钥和配置。使用独立的隔离目录和存储。若使用对象存储，将同一冻结点的原件还原到隔离存储，按清单核对内容，确保演练只连接副本。
2. 所有应用进程停止时，在还原的副本上用候选 CLI 执行 `migrate status`、`migrate activity` 和 `migrate audit`。确认 .81 基线、其他数据库连接为零（含探针）且无预备事务，再执行 `migrate up`。空库初始化命令只用于第 2 节。迁移后复查状态和审计。一次只启动一个应用版本。签入验证旧账户和权限、任务、附件原字节，再用候选版写入新的合成任务和文件。
3. 需要撤回时，重新排空并备份**包含候选版新写入的最新状态**。在其另一个隔离副本上再次核对活动、审计和数据库独占条件，执行候选 CLI 的 `migrate rollback-additions`，再用 `migrate status` 核对回到 .81。撤回命令只移除受支持的新增结构，保留已有业务数据；保护条件不满足时，它会拒绝执行。保留最新副本及回执，停下来排查，等待确认未知外发结果。
4. 在该回退副本中启动一个全新 .81 进程，旧、新写入都要读回，另一账户仍须被拒绝。在恢复旧端写入前完成下方代理核验。让 .81 再写一轮，然后重复升级、回读和权限验证。记录每一步镜像或二进制、结构版本、退出状态和业务结果。

**回退时防止重复创建。** 旧服务不识别普通接口的回执键。先按[回退期间的代理规则](PRIVATE-INSTALL.md#回退期间保护尚未确认的新建)把 .81 上游与带键请求拦截一起启用。保持停写，验证配置、平滑加载并核实原有工作进程已退出，再在隔离副本核验单条任务、批量任务、笔记、星图文章和自动化。带键的普通新建应收到代理的 409 且没有上游请求，旧客户端的无键写入仍可正常保存。保留 `/with-receipt` 后缀，禁止把待确认请求改发普通路径。切回 3.0 时同步移除旧端拦截，再次确认进程排空。已过期的回执必须先按原记录核对，勿重放。

合成演练 `package325host1` 已核实 `.81 → 12 → .81 → 12`。只在全新空库上运行 `migrate init`。对旧库使用 `migrate up`。若 .81 有在途导出，停机前确认新归档编号已生效且申请人能下载新文件，详见[旧版导出排空](STOP-EXPORT.md)。连接、任务或持有计数只是一次观察，仍需核对应用内队列、旧导出、文件和外发的真实结果。详见[一致性备份](ISOLATED-RECOVERY.md)、[停机排空](SHUTDOWN.md)、[活动盘点](ACTIVITY.md)、[保留新写入的回退](ROLLBACK.md)。

## 6. 只读排错

在相关的隔离配置下运行。只记录版本、退出码、结构和健康状态、汇总计数与时间。

| 现象 | 安全可查的依据 |
| --- | --- |
| 启动前状态不明 | 查看 `astering version`、`astering migrate status`。预期为空库时必须是 `empty`；格式不符、版本不齐或权限异常时先确认连接目标、`public` 模式和角色。 |
| 有进程但页面无法使用 | 对回环地址读取 `/ready` 和 `/web-version.json`。CLI `healthcheck` 只探测数据库连通性；就绪结果和静态版本还要与真实登录和读回一起核对。 |
| 交接状态不明 | `astering migrate activity` 可在 .81 与候选库取只读汇总。其他连接、预备事务或保存中的工作须先核实。探针也会形成连接。 |
| 角色或提醒入口缺失 | 核对实际账户、授权 ID 和启用模块；查看站内提醒选项、任务是否另设提醒、时区及对应服务端开关。账号邮件和任务通知队列分别核对。 |

需要检查文件目录真实可读写时，在实验专用目录使用普通 `doctor`。`doctor --probe-services` 会主动探测所配置的服务，`testmail` 会发送邮件，两者属于独立的受控测试。分享诊断只提供必要摘要，保留原日志和配置在本机受控位置。
