# 手动运行回执跨版本复验

使用 Chromium 390 × 844、真实 `.81` 和 `opt324`，浏览器原文档保持打开。一次性数据库和两个合成账号专用于该实验。计划暂停，停用调度、邮件、Webhook、提醒和推送，无模型。浏览器只连接隔离回环代理。两次切换之间停止旧进程并对临时库执行实际迁移，哈希文件仍由验证过的资产桥提供。

| 阶段 | 预期 |
|---|---|
| 3.0 首次手动运行 | 服务端真 201，探针只丢浏览器回包。页面提示先查看历史。服务端历史有一条。 |
| 切到 .81 | 展开原行只读。再次点击用同一请求标识和计划版本，真实 422 拒绝版本字段。修复版提示无法确认原执行，并保留「重试同一次运行」。 |
| 切回 3.0 | 修复版同一标识得到原 201 回执，历史仍是一条。旧前端重现新标识和第二条持久运行。 |
| 首次遇到确定的参数错误 | 显式再点「立即运行」，仅把本次请求的版本改为 0 并转发。真实 422 显示参数校验，按钮恢复为「立即运行」，原历史仍只有一条。 |

三阶段都核对另一个账号读取历史和携原标识写入时返回 404。合成计划只产生预期的手动运行记录，无会话和通知。测试正文、退出码、截图存专有证据目录。提示和重试身份保留于同一已登录的文档会话，回退前如需整页重载或退出，应先核对历史。真实中断发生于下游投递之后的业务结果仍应另行核对。

在仓库根执行。加载 `../tools/env.sh` 和 `$L/pw-env`，设 `ASTERING_LAB_DIR="$L"`。打包前的修复版 Vite 目录也可用 `--web-root "$L/…"`。每次取一个 `interactive.lock`，证据名需新建。

```bash
export ASTERING_TEST_PROFILE=opt324
flock "$L/interactive.lock" tools/rewrite/lab run python3 -Bu \
    tools/rewrite/automation_receipt_cutover.py --bundle pw325arelease \
    --expect baseline --evidence automation-run-cutover-repeat-old1
flock "$L/interactive.lock" tools/rewrite/lab run python3 -Bu \
    tools/rewrite/automation_receipt_cutover.py --bundle "${FIXED_BUNDLE:?请设置修复后的冻结前端包名}" \
    --expect fixed --evidence automation-run-cutover-repeat-new1
```

`automation-run-cutover-330-test-old.exit` 与 `automation-run-cutover-330-test-fixed.exit` 均为 0。对照用 `pw325arelease`，修复版由同一发行源码加单一前端改动重新构建。旧对照共两条手动运行记录，修复版只有一条。两个目录均有 `server.json`、`browser.json` 和截图。较早的原回执丢失、计划更新和换号隔离见 [助手流程复核](ASSISTIVE-REVIEW.md#自动化手动回执跨页实测)。
