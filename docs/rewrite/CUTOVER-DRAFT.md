# 跨版本切换中的阿罗娜未发送草稿

| 已有双向验证 | 本次增补 |
|---|---|
| [桌面切换](../../web/tests/cutover.mjs)保留 `.81` 和 3.0 的原文档，分别在对方的后端写入任务并懒加载日历，核对同源登录和退出。 | 实际打开同一私有会话的多个标签页，分别输入未发送文字。观察更新前后的精确 Service Worker、原文档状态和文字归属。 |
| [手机切换](CUTOVER-MOBILE.md)核对两版任务描述草稿冲突、上传、会话到期与撤销，以及运行中录音。描述、身份和录音专项使用禁用 Service Worker 的浏览器。 | 运行一个真实 Worker 场景，以及同流程禁用 Worker 的手动刷新对照。独立检查明确恢复的服务器鉴权和退出后另一账号读不到原会话。 |

专项使用仓库中已知的 `.81` 本地镜像、指定的 Rust 可执行文件和冻结 Vite 包。由空白实验库启动专属 `.81` 容器，实际注册两名合成账号并创建一份空会话。两次更替复用这一库和暂存文件。不读取共享基线服务，静态资源桥只从本次 `.81` 实例和指定包构建。浏览器位于独立网络命名空间，只能连接测试来源。真实 Worker 和浏览器缓存未被请求拦截修改。

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_PROFILE=gate324
source "$L/pw-env"
worker=allow
run="cutover-draft-replay-${worker}-$(date +%s)"
result=0
flock "$L/heavy.lock" flock -n "$L/port13456.lock" tools/rewrite/lab run \
  nice -n15 python3 -Bu tools/rewrite/browser_cutover_draft.py \
  --bundle pw326a --evidence "$run" --worker "$worker" --early-candidate >"$L/$run.log" 2>&1 || result=$?
printf '%s\n' "$result" >"$L/$run.exit"
```

切换 `worker=block` 运行对照。发行版对照使用对应发布二进制的 `opt` 配置和该版冻结前端的包名，操作口径一致。两种模式使用新证据目录。`build.json` 记录二进制、Vite 清单、Worker 和测试源码摘要。`checks.json` 记录已核对的步骤，退出文件记录真实进程结果。

## 固定构建结果

Chromium 1366 × 900，`gate324` 和 `pw326a`（`ae4c1b329` 前端），Vite 清单 SHA-256 为 `86a1e9103fd8dcfb0303596cd663633e86ad2bb3a193a0f9870dc1b50fea8456`。

| 证据 | 操作和结果 |
|---|---|
| `$L/cutover-draft-326e.exit`，0 | 旧 Worker 控制两个打开的 `.81` 文档，3.0 Worker 进入等待。先打开第三个标签的 3.0 并输入独立草稿，再点第一个旧标签的更新按钮。`worker-events.json` 记录真实 `skipWaiting` 和控制器变化。只更新点击的旧标签，另一个 `.81` 文档和先开的 3.0 文档均保留原稿。 |
| `$L/cutover-draft-326g.exit`，0 | 相同 Worker 顺序独立复跑，通过全部五个切换阶段，没有再次出现点更新后仍停在旧文档的现象。 |
| `$L/cutover-draft-326f.exit`，0 | 禁用 Worker 对照中，第一个旧标签手动重载进入 3.0。恢复前无自动填入，显式取回通过真实 200，另一标签仍没有恢复入口。两次真实 503、回退时取消重载、换号和零消息写入均通过。Cache Storage 始终为 0。 |

启用 Worker 时，第一次维护 503 经 `.81` Worker 返回，第二次直接经网络取得同样的 `no-store` 503。两个版本的标签都保留未发送文字。升级的 `.81` 标签在 3.0 中先显示恢复入口，点“取回草稿”且服务器返回 200 后才填入该标签的旧文字。第三个标签没有取回入口。启用的 Worker 仅缓存公开资产，抽查时没有私有 API 或 `/ai` 文档。

回退时，`.81` Worker 已进入等待，3.0 Worker 仍控制打开的文档。第三个标签取消浏览器原生重载确认后保留原稿。再次明确允许重载，旧 HTML 正常打开、保留原登录，输入框为空；旧版无法读取 3.0 的短期保护草稿。其余两份未重载文档仍保留各自的原稿。在原 3.0 标签退出后三个标签均清除聊天界面。另一个账号登录后，原对话真实返回 404。两版后端的原会话均没有消息或草稿附件。此结果覆盖同一台 Linux Chromium 的文档和 Worker 行为，实体设备、系统关闭网页和超过短期保护时限的草稿另验。

保留早期异常。`326a`、`326c` 在打开第三标签后点击旧更新，旧控制器仍在，点击标签未加载新文档。早期探针没有记录 `skipWaiting`，无法断定原因。`326b` 是端口仍在回收期的启动失败。`326d` 去掉提前打开第三标签后，正常更新且已通过显式草稿恢复；后续发现测试错误地要求 3.0 Worker 转发普通 API 的 503，已按实际行为纠正。

发行版原标签对照沿用同一命令，设置 `ASTERING_TEST_PROFILE=opt324`、`--bundle pw325arelease`，并加 `--rollback original`。这次让最初在 `.81` 编辑、在 3.0 取回并继续修改的同一个标签回退，保留另一个 3.0 文档作为继续编辑和跨版退出的对照。

`$L/cutover-draft-opt324-allow1.exit` 为 0。前后端取自同一发行版 `ae4c1b32992ed7bab3125c8074d1cfd8357e6a08`，Vite 清单来自同次编译。取消重载后，修改过的 3.0 草稿留在原文档。确认重载后，同一标签改用 `.81` HTML，准确显示原 `.81` 草稿；此时活跃和控制页面的 Worker 仍是 3.0，`.81` Worker 仍在等待。其余两个文档各自保留原稿。在继续打开的 3.0 标签退出后三个界面一起清除，另一账号请求原会话真实返回 404。两次真实 503、显式恢复只读鉴权和零消息写再次通过。切换记录和摘要分别见 `checks.json`、`worker-events.json` 与 `build.json`。

回退前如仍有 3.0 未发文字，先保留原标签页。浏览器询问是否重载时，可选择取消，回到编辑框核对并复制正文。确定保留了需要的文字后，再重载进入旧版。`.81` 无法读取 3.0 的短期保护稿；同一标签如曾有 `.81` 旧稿，应先核对是否已是需要的版本。更新时优先使用页面内的明确更新入口。同页更新没有切过去时，先保留和核对草稿，再手动重载该标签；其他标签可以继续打开。

## 自用包 358 的原标签与新标签回退

2026 年 12 月 30 日，在 Linux Chromium 本地隔离来源，`opt357` 和 `pw358arelease` 的文件摘要与 `3fbcffdfa973` 安装归档一致。以下两项的真实退出码均为 0。使用上方命令环境切换构建名和新证据目录。每项在合成账号下运行 .81 → 维护 → 3.0 → 维护 → .81。

- `cutover-draft-358original` 采用 `--worker allow --rollback original`。升级前两个旧标签各有草稿。刷新升级的原标签显式取回原稿，读取返回 200。选择回退时，先取消浏览器离开确认仍可编辑，再允许重载，旧版可见自己的旧稿。
- `cutover-draft-358early` 采用 `--worker allow --early-candidate --rollback fresh`。提前打开第三个标签。回退时强制重载新标签后，旧版无法直接接收它的新文字，原来两份未重载文档中的草稿各自仍在。遇到离开确认应先另存未发文字。

两项验证均记录两次维护 503、接任 Worker 的实际等待顺序、主动取回后的权限检查和退出后的其他账户访问 404。抽查的 Cache Storage 记录没有私有 API 或会话文档，没有对话消息写入。各自 8 个阶段及控制器事件的摘要见验收目录 `checks.json` 和 `worker-events.json`。没有连接生产服务。
