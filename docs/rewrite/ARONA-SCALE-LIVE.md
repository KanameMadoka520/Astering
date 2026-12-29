# 接近轮数上限时的实际回复和未发送草稿

[会话规模验收](CONVERSATION-SCALE.md)已有 1,000 轮旧记录的静态阅读、连续滚动、目录翻页和弱网测量。真实长答的[未读验收](ARONA-LONG-UNREAD.md)已有 12 轮历史。本组在同一实际会话中放入 199 轮旧版格式的合成资料，用真实服务和隔离 TLS 模型运行第 200 轮。

浏览器读完第 199 轮后跳到第 99 轮，保留另写的未发文字。另一标签发送第 200 轮请求并在 503 后点击原回合的重试。阅读标签重新连接时由测试切断一次 SSE 请求，随后走真实的详情核对与 SSE 恢复。模型按 80 毫秒间隔发送 49 个分段。回复完成后，浏览器应停留在旧轮，保留未读状态。点「最新一轮」并实际看到回复末尾后，才提交新回复的精确已读编号。

## 问题复现

- `$L/arona-scale-live289-base2.{log,exit}` 退出 1。旧前端 `pw288t-web` 和 gate289 保留第 99 轮锚点，修复前的实测在第 200 轮完成后于草稿断言失败。页面只显示轮数上限和新建按钮，原标签此前另写的未发文字无法查看或复制。
- `$L/arona-scale-live289-base3.{log,exit}` 退出 0。Chromium 390 的这次对照明确检查了旧版候选的草稿入口确实消失，同时完成全部实时回复与已读序列。流式阶段累计 1,000 次虚拟列表键查询、264 帧，P95 16.7 毫秒，未出现超过 50 毫秒的帧间隔或长任务。CDP 使用精确覆盖计数，帧间隔包含观测开销。

## 修正

每次流更新仍替换新答，虚拟布局仅在同一对话的轮次数量或两端编号变化时更新取键函数。继续跟随末轮和旧轮位置保持各自沿用现有判断。

到达轮数上限时，有未发文字的原标签可直接查看和复制草稿。复制使用本机剪贴板，失败时选择草稿全文供手动复制。原对话仍只供查阅，新建仍走用户操作。

## 修正后复验

| 证据与视口 | 虚拟列表取键 | 帧采样 | P95 帧间隔 | 真实详情读取 |
| --- | ---: | ---: | ---: | ---: |
| `arona-scale-live289-fixed2` · Chromium 390 | 0 | 263 | 16.7 ms | 5 |
| `arona-scale-live289-webkit1` · WebKit 320 | — | 268 | 19.0 ms | 5 |

两组退出码均为 0。Chromium 用两个独立浏览器会话登录同一个合成账户，并用浏览器剪贴板取回完全相同的草稿。WebKit 验证草稿仍可查看。两组都经历一次查看端连接拒绝及一次真实重连，没有额外已读请求，第 99 轮锚点误差最多 2 像素。Chromium 优化前后均未出现长任务，改善体现在虚拟键计算次数。浏览器侧的完整请求仍包含进入、回到页面、重连核对和终态同步。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
source "$L/pw-env"
export ASTERING_TEST_PROFILE=gate289 ENGINE=chromium
export A3_WEB="$L/arona-scale-live289-web1" ARONA_EVIDENCE="$L/arona-scale-live289-recheck"
export ARONA_SCALE_EXPECT=stable
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/arona_scale_live.py
```

旧前端为 `pw288t-web`，旧版候选对照设置 `ARONA_SCALE_EXPECT=baseline`。WebKit 使用 320 像素触屏视口，验证业务与界面，键查询计数和精确的长任务采样限 Chromium。测试使用合成旧记录、真实 Rust、受控进程和无外网模型，1,000 轮旧记录的静态读测与正常续写上限各自保留。
