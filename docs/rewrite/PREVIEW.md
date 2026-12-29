# 本机封闭容器验证

**本次 3.0 验收安排已更新。** 2026 年 12 月 29 日 20:45（北京时间）起，按用户指示取消长时间稳定性测试，不再运行或等候 soak。下方历史负载记录与命令用于追溯，日常验收只做限定输入的功能、兼容、性能与恢复专项。

资源使用独立 Compose 项目 `astering3-preview`。只有内网，未映射端口。数据库和文件各自使用专用卷，与原站、API 参考库和开发库分开。候选容器以 10001 身份运行，仅文件卷和 64 MiB 临时目录可写，无附加能力。脚本使用本地镜像，不尝试发布或连接外部邮件、模型及存储。

## 准备和复验

本机先在 web 目录执行 `pnpm build`，在 server 目录执行 `cargo build --locked --release -p astering`。须预先存在锁定的 Debian 基础镜像与 PostgreSQL 18.7 Alpine 镜像。返回工作区根目录执行以下命令。

```sh
tools/rewrite/preview/image.sh release
tools/rewrite/preview/run up
tools/rewrite/preview/run test
tools/rewrite/preview/run status
```

不传 `PREVIEW_PROFILE` 表示 release。调试时打包参数和环境变量都设为 debug。凭据保存在仓库外的 `$ASTERING_LAB_DIR/preview` 下，默认使用个人状态目录，禁止复制进镜像或日志。首次启动在空卷初始化，后续只运行增量迁移。重跑 test 复用合成普通账号，交叉检查 v1/v2 任务、附件和网盘原始字节。更换构建后检查结尾为 `reused`。`run stop` 仅停止此项目并保留卷。

## 混合负载

`PREVIEW_SOAK_MINUTES=2 tools/rewrite/preview/run soak` 用于短测。省略时长运行 24 小时，允许 1 分钟至 72 小时。先执行 test。锁只允许一个负载进程，容器需维持原进程。使用一组轮换令牌、每五秒三条并发读取、每分钟写入及旧端回读，循环验证项目、笔记、通知、自动化、会话目录和原件。遇到错误就停止，完整运行、终止和失败分别标记。结果保存到私有状态目录下各次独立的 `soak-*/stats.json` 与 `resources.jsonl`。采集 RSS、描述符数和请求延迟，不保存响应体和密钥。仅读服务进程状态，不改变宿主机器带宽。

2026-12-27，调试构建两次独立打包均通过健康检查。第二次重建后复用任务和文件。两分钟短测共计 83 次 HTTP 请求，含 24 轮并发读取、两次修改及旧版回读和一次令牌续期，退出码 0。该数据仅验证运行流程。正式验收还需要冻结候选构建、完成持续负载、客户端和外部依赖联调并复核资源曲线。

## 兼容性预检

`tools/rewrite/preview/run check` 在用新镜像启动服务前核对正在使用的数据库。不会执行迁移。已有数据库时 `up` 自动先做这项检查。`up`、`stop`、`test`、`soak` 互斥。运行期间可以继续读取容器状态和执行只读预检。

2026-12-27 07:24 的优化构建首次连接早期调试卷，因 0005 的开发稿摘要与新镜像不同而中止。独立保存封闭库逻辑备份与原件后，用原调试镜像验证 5/5 并运行其自带的 rollback-additions。此处已核对为无实际业务队列的合成库，无站点数据。用优化构建恢复到 5/5，普通登录、持久任务和文件回读通过。未重写迁移台账。

追加预检后反向复测，旧调试镜像连接新库被拒，优化镜像通过。负载运行期间再次启动 test 以 3 退出，原服务继续运行。每个进入可部署版本的迁移文件应冻结，后续差异用新迁移处理。发布操作必须另备完整回退方案，禁止直接套用开发样本的降级命令。

## 长时验证与出错判定

使用固定快照和构建产物。保存实际运行镜像摘要、脚本退出码和测试生成的整个时间目录。另一个终端内的 test、up、stop 和 soak 必须在工作负载进行中以 3 退出，避免测到另一进程。验证时用运行前保存的镜像摘要。不得从结果文件中取摘要充当预期值。

```bash
export ASTERING_LAB_DIR=/path/to/private-test-directory
PREVIEW_PROFILE=release tools/rewrite/preview/run test
image=$(docker inspect -f '{{.Image}}' astering3-preview-candidate-1)
printf '%s\n' "$image" > "$ASTERING_LAB_DIR/expected-image"
rc=0
PREVIEW_SOAK_MINUTES=1440 tools/rewrite/preview/run soak || rc=$?
printf '%s\n' "$rc" > "$ASTERING_LAB_DIR/run.exit"
python3 -B tools/rewrite/preview/verify_soak.py "$ASTERING_LAB_DIR/preview/soak-$run_timestamp" \
  "$ASTERING_LAB_DIR/run.exit" --minutes 1440 --image "$image"
```

时间目录后缀 `run_timestamp` 以本次实际生成的 UTC 名称为准。验证同时检查时长、进程退出、资源采样是否连贯、更新与跨代回读、请求分类、会话刷新、延迟和注销。每批轮换 3 个读请求，5 秒一批，1 分钟一次写回，5 分钟一次续期。低于计划频次 98% 或相邻样本间隔超过 90 秒也不通过。资源趋势和性能回退仍需人工检查。

2026-12-28，bundle3 在初版优化镜像 9f3cbab92094 上实际运行 86,400.01 秒，17,280 批、55,014 次请求、1,440 次写入回读、288 次续期。写入 P95 28 毫秒，峰值采样 RSS 36,652 KiB，峰值文件描述符 22 个，应用错误为零。运行期间外层脚本被修改，结束后 shell 从旧偏移继续读取，最终返回 127。验收工具据此拒绝这次记录。改为由 Python 直接接管进程，保留独占锁。bundle4 短测 1 分钟、12 批、45 次请求，3 份采样与退出码核对通过。运行中重入被拒绝。以上均不足以替代最终候选版的长期验证。

## 冷启动的连接与就绪状态

`/health`、`/api/v2/health` 与命令行 `healthcheck` 继续按 .81 的约定检查 PostgreSQL 连接。它们在未初始化的空库上可以成功。容器调度改用根路径 `GET /ready`，校验当前应用连接可写、具备核心表的读取权限，且迁移记录及摘要与当前版本相符。可用时返回 200，未就绪返回 503，均无正文，不缓存。并发探针按用途分别合并，包含失败结果的缓存最长一秒，查询超时两秒。不会在 HTTP 请求中执行迁移或修复。

- 此入口只作低开销的就绪信号。它无法替代 `migrate status` 对列、索引、触发器等的严格核对，也不测第三方依赖和所有业务写入。新部署先显式确认数据库状态，再按空库或升级路径执行相应命令。
- `tools/rewrite/lab run python3 -B tools/rewrite/ready_http.py` 仅在内部网络的新临时库运行。gate177 的 `ready177a` 验证 GET、HEAD、POST 拒绝、老接口留存、初始化前无业务表、16 次并发就绪调用、会话表暂不可用、迁移记录多一条、只读库及各自恢复。结束时核对表数量与迁移记录并删除本轮临时库。
- 正在连续观测的第六份镜像已冻结，仍使用它自身的连接探针。新探针随下一个构建独立验证，不通过重启替换在测镜像。
