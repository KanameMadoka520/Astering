# 通知与自动化的用户流程验收

本轮用 `gate270`、独立临时 PostgreSQL 库和浏览器运行。任务评论、提醒运行、站内通知、已读写入及设备通知快照由真实服务生成。测试账号、项目、评论和提醒均为合成数据。

| 操作 | `pw272-web` 基线 | 验收目标 |
| --- | --- | --- |
| 收到同任务第二条评论通知，点击通知 | `notice-journey-comment-base2` 退出 1。打开正确任务，URL 缺少评论定位。 | 只读项目成员定位到对应评论，真实标记这一条，保留其余未读。缺少可核对的评论关联时仍可打开任务。 |
| 权限撤销后立即重开通知 | `notice-journey-comment-base3` 退出 1。服务端列表、设备快照和任务读取均已正确拦截，浮层仍展示两个刚缓存的旧标题。 | 首次读到本次打开或翻页的服务端结果后才显示列表标题。列表重新读到无权通知被滤除后，铃铛计数一起归零。 |
| 通知面板已打开，管理员撤销一个项目的访问 | 初轮候选 `notice-journey270-access-base2` 退出 1。浏览器已收到访问变化信号，等待 10 秒后仍显示被撤权项目的通知。 | 同一个 WebSocket 收到仅含当前用户 ID 的访问变化信号后，面板只重读一个通知页，撤权项目消失，另一项目和无关账号各保持自己的可见性。普通任务变更无需重读通知。 |
| 通过站内提醒打开自动化计划和执行回执 | `notice-journey-automation-base1` 退出 1。正确打开计划，模拟已存入数据库的已读响应丢失后准确回读。打开其运行回执时若网络中断，只有错误提示。 | 打开通知对应的计划，从执行历史选取回执。一次网络故障后直接重试同一条回执读取，随后验证已删除计划的旧提醒仍显示明确的不可访问状态。 |
| 从已删除计划的旧提醒回到计划目录 | 初轮候选 `notice-journey270-automation-webkit` 退出 1。执行回执已能重试，计划详情也正确返回 404，回到目录却仍显示已删除的计划。 | 确认详情为 404 后及时复核目录。用户返回目录可继续操作尚有效的计划。 |

自动化通知的公开投影提供计划 ID。一次性计划在浏览器停留在首页时由调度器执行，另一个计划手动运行，随后按通知里的计划 ID 打开详情，再通过用户选择读取执行历史里的确切回执。测试单独验证其他账号无法读取这个计划，也收不到这个提醒。弱网分支中，浏览器分别在真实已读 PUT 成功后丢弃对应的响应，以及在请求进入服务前中断一次执行回执 GET。测试未调用 SMTP、Bark 或移动分发服务。

重新打开通知的用例只丢弃访问变化信号，保留真实评论通知 WebSocket 帧，并暂扣真实权限过滤后的列表响应。已打开面板的撤权用例使用未修改的 WebSocket。任务评论来源对照 `frontend/tests/e2e/websocket/comment-notification.spec.ts`，后台提醒与执行历史对照 `frontend/tests/e2e/tcy/automations.spec.ts`。

## 候选复验

- `notice-journey270-final-{access,comment,automation}-{chromium,webkit}` 六组均退出 0。Chromium 是 320 像素英文，WebKit 是 390 像素中文。两者均检查托盘、评论焦点与视区、自动化计划和回执，以及无横向溢出。两套引擎都分别从 PostgreSQL 核对 0、1、2 条已读记录。
- `notice-journey270-inbox-chromium` 和 `notice-journey270-accounts-chromium` 均退出 0。复验真分页、标为已读和失败提示、刷新与清空、访客限制，以及双标签同源换号时丢弃旧账号的缓存和正在返回的列表。
- `notice-journey270-final` 构建退出 0。三份定向单测共 26 项通过，Svelte 类型检查无错误和警告，源码散列见同名 `.source`。

浏览器验证设备通知快照 API 的读数与权限。实体手机的推送到达、系统通知入口与不同网络运营环境未在本轮复验。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate270
source "$L/pw-env"
suite=comment  # 或 access、automation
engine=chromium  # 320 px 英文，也可改为 webkit 验证 390 px 中文
tag="notice-journey-$suite-$engine-recheck"
flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/notice_flow.py "$suite" "$L/notice-journey270-final-web" "$L/$tag" "$engine" \
  >"$L/$tag.log" 2>&1
printf '%s\n' "$?" >"$L/$tag.exit"
```
