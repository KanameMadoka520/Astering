# 独立 CalDAV 客户端复验

使用 Debian 13 的 python-caldav 1.3.9、icalendar 6.0.1、requests 2.32.3 和 python-dateutil 2.9.0。客户端自己发现 principal、获取日历集合、生成和解析 VTODO、执行查询、批量读取、完成、撤销、删除与增量同步。[验收程序](../../tools/rewrite/dav_client.py)在临时合成账号上执行 .81 → Rust → .81 → Rust，再用同一库和单独设置为柏林时区的两个进程对照时间。每一阶段均退出上一个服务，重新连接新地址。

## 本机复跑

按[隔离环境说明](IDENTITY.md#本机复跑)准备独立合成环境，在仓库根执行。下列两种入口选其一，默认使用 `server/target/debug/astering`。指定其他本机已编译产物时，先设置 `ASTERING_TEST_PROFILE` 为目标目录名。

- 已有上述依赖的独立 Python 3.13 环境时，运行 `tools/rewrite/lab run "$VIRTUAL_ENV/bin/python" -Bu tools/rewrite/dav_client.py`。
- Debian 13 amd64 可用[离线入口](../../tools/rewrite/dav_client_env)。准备系统 Python 3.13 及其 requests、dateutil，将入口中列出的十个 Debian 归档文件放入 `$ASTERING_LAB_DIR/dav-client-139/pkg/`，执行 `tools/rewrite/lab run tools/rewrite/dav_client_env`。文件名、版本及 SHA-256 来自本机 Debian 软件包索引。每次运行校验全部归档，在实验室的随机临时目录解包并创建不含 pip 的虚拟环境，退出后移除。无系统安装、自动下载或真实账号参数。

脚本先检查实验库所属的 Compose 项目、内网隔离状态、数据库地址与合成数据基线，复制 `reference` 至随机库。旧端仅运行本机固定镜像，候选服务仅监听回环。客户端禁用系统代理，拒绝重定向，逐次检查请求只发往本阶段实例的 DAV 路径。日志记录检查项，不输出凭据、任务正文或完整响应。退出后删除合成副本。

## 核验边界

| 操作 | 实测与断言 |
| --- | --- |
| 发现、授权与撤权 | 应用密码触发 Basic 挑战和 207 发现。相同客户端从只读升为可写，再降为只读并撤销。只读写入及删除均 403。撤权后直接读取 404、列表移除，.81 写入和删除 404、Rust 403。Rust 撤销旧端颁发的日历密码后，原连接读取返回 401 |
| 正文与时间 | 原生 `save_todo` 写入折行中文、粗体、标点及 Asia/Shanghai 时刻。客户端修改标题后，任务 REST 返回的原 HTML 逐字一致。全天 DATE 起止转成同长度的 DURATION，截止日为不包含的上界 |
| 条件请求 | 两端都允许 If-Match 命中的 PUT，并拒绝旧 ETag 的 PUT、DELETE 与重复的 If-None-Match 星号创建，均返回 412。匹配当前 ETag 的条件 GET 在 .81 为 200、Rust 为 304 |
| 增量同步 | 两端分别用 `objects_by_sync_token` 后调用 `sync()`，核对恰好一条编辑与一条删除。升级和回退均复用对端产生的令牌，重新核对变更地址及删除后的 404。删除的任务重启后仍不可见 |
| 查询 | .81 和修复前的 Rust 都会将项目内全部任务作为不命中标题查询的结果。修复后验证 UID 子串、标题、转义后的正文、缺少正文、组合条件、待办状态、批量读取、UTC 区间、跨日全天任务和重复周期。python-caldav 默认指定 `i;octet`，标题区分大小写 |
| 重复 | .81 创建时会接受两周一次的 RRULE，但写入的重复间隔为 0。Rust 按 1,209,600 秒保存，完成一次后推进两周，原样再次写回不会二次推进。旧端能读回并重存已有间隔。普通任务完成与撤销后，待办列表同步变化 |

python-caldav 的高层保存接口不主动附带 If-Match，失败时还可能转换格式后重试。冲突及拒绝用例改用同一客户端的 `request`，显式设置条件并逐次检查 HTTP 状态。拒绝后对比临时库任务编号、行版本、更新时间和删除时间。两端沿用秒级 ETag，测试在成功编辑前跨过一秒，准确生成过期条件。同步令牌包含边界秒，编辑与删除前也跨过一秒。不能用这两次等待推断同秒修改已具备冲突检测。

## 日期与重复的具体处理

- 按月的全天任务使用起始民用日。1 月 31 日至 2 月 2 日的两日任务，完成后按原生任务规则推进到闰年的 2 月 29 日至 3 月 2 日。检查 BYMONTHDAY 时使用完成前的日期，部分写入先按当前锁定记录补足未提供的时间。只提供 DATE 型 DUE、未提供 DATE 型 DTSTART 的请求，.81 返回 500，Rust 返回 400，均不创建任务。
- 定时任务以 UTC 截止日为准，缺少截止时用 UTC 开始日。开始于 30 日而截止于 31 日，两端都能导出每月 31 日。全天任务的独立截止时间通过 `X-VIKUNJA-DUE` 保持，起始民用日独立决定每月几日。
- .81 对没有截止的定时任务从空日期取出每月 1 日，对 1 月 31 日 23:15Z 的截止时间在柏林也会导出每月 1 日。Rust 的两条样本都导出 31 日。仅对已有的定时月度任务，在开始及截止时间完整回传且值不变时，接受旧端按服务时区导出的日期。若更改起始时刻并继续携带不相符的旧规则，返回 501。新建任务指定与实际每月日期不一致的规则，同样返回 501。
- 旧版的固定 31,536,000 秒在两端都导出为每日间隔 365 天。真正的 `FREQ=YEARLY` 不在存储模型中，Rust 返回 400。无法表达的 COUNT、EXDATE、RDATE、例外实例等返回 501。遇到同一字段出现两次或重复属性，按具体语法拒绝。已有的按完成时间重新计算模式在相同间隔回写时保留，实测完成后的截止时刻比完成时刻晚两小时，原任务时长一小时。
- 两端将不带 TZID 和 Z 的浮动 DATE-TIME 按服务时区解释。柏林 08:15 在六月为 06:15Z，在一月为 07:15Z。显式 Asia/Shanghai 08:15 为 00:15Z，08:15Z 保持原值。高层 `save_todo` 会把 Python 无时区时间按客户端本机时区处理，因此这部分用 icalendar 构造未指定时区的原始日期属性，再由同一 DAVClient 发送。
- 夏令时切换存在差异。柏林 2028-03-26 02:15 不存在，.81 写成 01:15Z，Rust 拒绝整个请求并返回 400。2028-10-29 02:15 有两个对应时刻，.81 取后一个 01:15Z，Rust 取前一个 00:15Z。客户端需要精确选择时，应传入带 Z 的时刻。

## 文本、XML 和命令行读取

旧版 [XML 请求样本](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/caldavtests/propfind_bodies.go)与[客户端流程测试](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/pkg/caldavtests/client_compat_test.go)用于核对字段及顺序。此次由 python-caldav 直接发出请求，未运行 DAVx⁵、Thunderbird 或 Tasks.org 本体。对照使用同一个已授权项目，集合中只有一个 VTODO。

| 场景 | .81 | Rust |
| --- | --- | --- |
| GET 单任务文件 | 200，`text/calendar; component=vcalendar` | 200，`text/calendar; charset=utf-8` |
| PUT 有效 VTODO，以 `text/calendar; charset=utf-8` 或 `text/plain` 发送 | 201 | 201 |
| REPORT 有效 XML，以 `text/xml`、`application/xml` 或 `text/plain` 发送 | 207，`text/xml; charset=utf-8` | 207，`application/xml; charset=utf-8` |
| VEVENT 查询，不指定日期或指定包含任务的区间 | 均返回任务，与请求的事件类型不符 | 均为 207 空结果 |

客户端应以 `text/calendar` 发送日历内容，以 `application/xml` 发送 XML。测试中的 `text/plain` 只变更声明的媒体类型，正文仍是有效的 iCalendar 或 XML，不能将任意文本当作任务导入。协议对照不依赖公网 DNS，未检验 SRV 或 TXT 记录的服务发现。

两份单任务文件经 `python -B -m icalendar.cli 文件名.ics` 读取均退出 0 且没有输出。该版本的命令行浏览器只遍历 VEVENT，无法用来判断任务是否保存。脚本同时调用 `icalendar.Calendar.from_ical(...).walk("VTODO")`，对每个文件确认恰好一项任务。此处测试的是本地文件浏览命令。服务端的应用密码仍通过用户设置或对应的 HTTP 接口管理。

## 查询范围

[筛选实现](../../server/crates/app/src/dav/calendar/filter.rs)只处理已授权的集合成员。UID 先在当前成员内筛选。其他属性与 GET 共用转换后的 VTODO 文本，正文仅取任务级 DESCRIPTION，排除提醒正文。支持最多八个属性谓词、单个长度不超过 1024 字节的匹配文本和一个 VTODO UTC 时间窗口。按固定间隔直接求可能出现的周期编号，按月只核对邻近月份，不展开无界序列。范围为含起点、不含终点，全天按民用标签的 UTC 零点比对。没有日程的普通任务按创建至完成的时间处理。

本次覆盖单个 VTODO 的常见查询，未覆盖全部 RFC 4791 组合表达式、嵌套提醒查询、完整 Unicode 规范化、按客户端私有时区定义展开实例，也没有进行手机或桌面应用的弱网测试。范围查询依据当前导出的规则，缺少指定月日的月份跳过匹配。真正完成任务时，原生月度推进会将日期限制到目标月最后一天，后续查询以新保存的日期为准。

## 本机证据

2026-12-28，修复前的 gate108 会把 6 日任务指定的每月 16 日改成 6 日，也会忽略标题和时间筛选。gate109 已能拒绝不兼容的月度写入，但完成 1 月 31 日的任务会因下一次日期发生变化被拒绝。gate110 修复了这个顺序，同时解决了非 UTC 服务的浮动时间偏移。独立客户端的 17 组断言、[原有正文脚本](../../tools/rewrite/dav_markdown.py)的 30 篇正文及七次错误回滚均通过。另在随机库中复用了[协议检查函数](../../server/crates/app/src/dav/interop.py)，只将该次进程的 SQL 校验连接指向相同临时副本，七组都通过。

gate110 的带范围 VEVENT 查询曾返回 501。gate111 改为与不带范围的 VEVENT 查询一致，返回空集合。新增两端的媒体类型和命令行检查后，独立客户端 19 组、DAV 单元测试 9 项及严格 Clippy 均通过。实验室目录中的复核记录分别为 `gate111-davclient-1.log`、`gate111-test.log`、`gate111-clippy.log`。原有正文和协议检查记录为 `gate110-davmarkdown-1.log`、`gate110-davclient-interop.log`。

## English summary

The isolated check uses python-caldav 1.3.9 and icalendar 6.0.1 to discover calendars, create and edit VTODOs, search by time and properties, consume sync tokens across upgrades and rollback, and verify write preconditions and revoked access. The optional Debian runner verifies ten local package hashes and creates a disposable Python environment. No live calendar, external account, proxy or download is required during the run.

Floating times follow the configured service zone. Nonexistent local times fail atomically, and ambiguous times use the earlier instant. Unchanged legacy monthly dates remain writable. Unsupported recurrence exceptions and incompatible monthly days cannot overwrite a task. A fixed 365-day interval stays distinct from a calendar year. Both versions use second-resolution ETags. The icalendar 6.0.1 command only prints VEVENT components, so the script independently parses each exported file for VTODOs. Full RFC query coverage and native mobile or desktop applications remain outside this check.
