# 已打开的千轮会话遇真实回退

`opt324 + pw330b`（对应前端提交 `fe6e710a4`）的 Chromium 390 × 844 一次性验收。一个文档连接同一个私有回环地址，实际切换 Rust、冻结的 `.81` 和 Rust。使用两个合成账户与互不影响的两个千轮记录，旧版期间只有只读操作。浏览器禁用 Worker，本项聚焦已打开文档的请求与定位。单独的 [草稿和 Worker 验收](CUTOVER-DRAFT.md)覆盖真实 Worker 改版。

| 阶段 | 页面、请求与鉴权 |
|---|---|
| Rust 初次打开 | 只收到 16 轮，从第 1000 轮跳到 501，计数仍是 1000。 |
| 真实 .81 回退 | 原文档仍显示第 501 轮。跳到 150 时窗口路径的 `start=144` 真 404，接着原详情仅一次、真 200 且 `no-store`。读取同一个真实端点核对 1000 条及没有私有上下文。页面依次看到第 150、1、1000 轮。 |
| 切回 Rust | 同一文档原会话还能直接定位第 150 轮。换第二段长会话才发新的窗口请求，重新按窗口读取。 |

另一账号在三个阶段读这些会话均为 404。测试范围为本机私有环境。 Android 真机和实际服务另验。`cutover-history-330b.exit=0`，目录内 `checks.json`、`build.json` 和合成截图可复核。早期 `330a` 中浏览器 DevTools 未保留旧完整响应的大正文，留下真实状态序列但未完成导航断言；正式脚本由独立合法观察者核对正文，原页面仍断言实际渲染和定位。

在仓库根加载 `../tools/env.sh`、`$L/pw-env`，导出 `ASTERING_LAB_DIR="$L"` 后执行。证据使用新名字。桌面可另传 `--width 1366`。

```bash
ASTERING_TEST_PROFILE=opt324 flock "$L/interactive.lock" \
    tools/rewrite/lab run python3 -Bu tools/rewrite/browser_cutover_history.py \
    --bundle pw330b --evidence cutover-history-repeat1
```
