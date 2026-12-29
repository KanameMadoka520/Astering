# 通知、邮件与 Bark 联测

对照用例为 `.81` 的 `notification-inbox`、`notifications`、`mail-settings`、`bark` 与 `comment-notification`。测试通过普通 Rust 服务和预构建 Svelte，使用短期 PostgreSQL 库和互相独立的合成账户。浏览器仅访问回环站点。网络竞态使用真实响应的延迟交付，指定的失败和受理分支另用合成回执。

## E047 · E048 收件箱与重复通知

`notice-inbox-before.log` 记录旧构建在真实 WebSocket 的鉴权消息延迟 300 ms 时读取了两次收件箱。通知铃改为连接就绪时读取，同时保留延后启动的 HTTP 回退。手动打开仍可立即读取。脚本核对正常首读、连接失败后继续轮询、20 条分页、恢复前台保持页码、写入已读失败后重试、全部已读、取消清空、清空失败保留数据、再次确认后清空。跨账户写入他人通知返回 403。只读访客页面没有账号通知入口，收件箱与移动端快照接口均拒绝访客。

`.81` 的 E048 调用 Vue 临时提示插件，将重复文字折叠。当前通知收件箱按数据库记录编号区分业务通知，两个真实任务或评论可以有完全相同的标题及正文。重复到达的同一通知事件只刷新一次。浏览器回放一条真实提交的事件帧，REST 查询和独立记录均由正常服务返回。

同设备换号使用真实 HTTPS 的安全会话。在旧账号页面读取收件箱时切换到另一个账号。旧响应迟到后，背景页面保持锁定，当前页面仅显示新账号的通知。两个标签页均通过原文档完成切换。

## E176 评论与移动端快照

浏览器的任务评论编辑器查询真实项目成员。只有有权查看的项目成员可被选中。另一个 320 像素宽度的账户从实际 WebSocket 收到两个有独立编号和有效创建时间的评论通知。打开通知会写入真实已读回执，Android 专用通知快照随后只显示剩余未读。项目撤权同步隐藏收件箱及移动端快照中旧内容。设备令牌只能读快照，读取普通收件箱会被拒绝。

## E070 SMTP 管理

真实邮件设置管理员可编辑。普通用户和仅拥有超级管理员身份的账户均读取不到配置。配置保存采用真实版本号，改动 SMTP 服务器时原凭据不能静默转移。独立标签页的过时提交被拒绝并保留待提交字段。回环 SMTP 收件人使用保留的 `example.test` 地址，只记录是否收到真实邮件，正文和找回凭证不写入证据。

## W019 · E154 Bark

手机表单验证真实的版本、写入设备密钥、管理权限和账号隔离。密钥不会从响应返回到密码框。保存不会触发试发；未保存修改会禁用试发。Bark 测试使用服务端在发包前拒绝的合成回环目的地，核对真实失败记录、错误提示、冷却与耗时请求不重复。另有一次合成受理回执检验界面文案与显示。实际服务受理和实体设备弹出均未包含在本次验收。

按旧版 E154 的设备密钥和服务地址分字段录入。候选基线 `notice-bark-key-base1.exit` 为 1，修改服务地址后依然保留未保存的旧密钥。修复后，等价尾斜杠保留输入，换服务地址会清除待保存密钥并提示重新填写。把当前密钥粘贴到 URL 路径会拒绝该地址；先填写地址、后输入路径中同样的密钥会禁止保存并隐藏请求地址预览。两种次序都覆盖百分号编码。Chromium 320 的 `notice-bark-key-live2.exit` 为 0，连同真实 gate138 保存、发包前拒绝、重复试发限制、另一个 390 像素账号和单条合成受理回执一并通过。构建和类型检查分别记录于 `notice-bark-key-ui1-bundle.exit`、`notice-bark-key-ui1-type.exit`，均为 0。

`notice-bark-verify-a.log` 复现另一标签保存新地址后，320 窄屏仍显示旧地址却已提交一次测试。两个地址是合成回环目的地，服务端在发包前拒绝。候选现在点测试时先重读实际设置，发现版本已更新便显示新地址，等待用户重新确认。预读 503 同样不提交。结合 gate193，预读与测试之间再次换地址时，带已核对版本的 `If-Match` 请求由服务端返回 412，测试记录仍为空。页面自动重读并显示新地址，提示此次未发送。用户再点一次才产生一条发包前拒绝记录。设备密钥不返回页面，也不出现在证据中。

`notice-bark-atomic-c-chromium/bark-version-conflict-320.png` 保留自动重读后的地址与提示，`bark-stale-connection-reviewed-320.png` 保留预读发现变更的画面。`notice-bark-atomic-c-{chromium,bundle,type}.exit` 均为 0。拟真受理只验证页面回执，仍未向外部服务或实体设备发包。

按旧版 `bark.spec.ts` 的三个宽度补查。1440 像素中两版向各自实际服务保存一次合成密钥，响应和后续 GET 只确认存在密钥，刷新后输入框保持空白。改成另一个未保存的回环地址后，两版在 1440、390、320 像素都禁用试发并显示保存提示。复验零测试发送请求，窄屏文档无横向溢出。3.0 截图在 `account-flow-bark-form-a/candidate/`，.81 截图在 `account-flow-bark-form-b/legacy/`，分别对应 `account-bark-legacy-a.log` 的候选通过与 `account-bark-legacy-b.log` 的旧版通过。旧版内层设置容器在桌面缩窄到 390 时仍多出 40 像素，最终按原断言核对文档宽度，候选同时核对内层容器。

`account-views-a-bark-form.log/.exit` 在 .81 和 gate245 各以三个独立合成账户实际保存，分别使用原 1440、390、320 × 950 视口。每个账户起初没有密钥，只发送一次保存 POST。独立读取精确匹配该账户的回环地址，响应不回显密钥。新页重载后输入框为空、试发可用；修改为未保存的目标，试发重新禁用并显示保存提示。全程零试发请求，三宽文档无横向溢出。双版退出 0。截图在 `account-flow-views-a-bark-form/{legacy,candidate}/{1440,390,320}-bark-{key-saved,key-reloaded,pending-server}.png`。复验用 `tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow.py calendar-tap-d account-flow-bark-widths-repeat chromium bark-form`。

`settings-receipts-bark-reread-final.log` 双版验证 320 初次保存实际成功、浏览器仅收到 HTML 408。新版清除输入中的密钥并锁住保存和试发。第一次重新读取遇到 503 时只保留一个设置重试入口，再点后读回当前目标，旧版刷新读回。之后 1440 的另一会话保存改址，仍持旧版本的 320 再提交，两个服务都返回真实 409。读回最新值后，密钥框保持空白。两版全过程零试发请求、零投递记录。候选改前 `settings-receipts-bark-base.log` 证实有失回执提示但页面没有重新读取入口，保存仍可再点。只配置了合成回环地址，没有联系第三方或设备。

`settings-receipts-bark-gateway-final.log` 将实际成功的初次 POST 回执替换为 HTML 503。两版仍只发出原已提交的那一次保存，候选读回后才能继续。后续的两端真实 409、零试发、零投递和密钥不回显一并通过。

两个回执用例共用 `tools/rewrite/settings_receipts.py` 驱动，可按 `general` 或 `bark` 单独运行。以下使用已有隔离 gate224 和候选生产构建，证据路径须尚不存在。

```bash
export ASTERING_TEST_PROFILE=gate224
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 python3 -Bu \
  tools/rewrite/settings_receipts.py pw238-settings settings-receipts-bark-new bark
```

## 已通过的 Chromium 实测

| 流程 | gate127 证据前缀 |
| --- | --- |
| 实际分页、加载、单条回执失败恢复、清空和访客拒绝 | `notice-inbox-ui2-verified` |
| 真实 WebSocket 重传同一事件且不同业务 ID 保留 | `notice-replay-ui2` |
| 评论提及、实时通知、移动端快照与撤权 | `notice-comment-ui2-final` |
| HTTPS 同设备双标签换号，旧的通知响应被隔离 | `notice-accounts-ui2-final` |
| 真实邮件管理员范围、SMTP 配置版本和回环收信 | `notice-mail-ui2` |
| Bark 密钥隔离、真实拒绝与合成受理显示 | `notice-bark-ui2-final` |

证据保存在 `/opt/astering/worklogs/a3`，每个前缀对应 `.log`、记录真实退出状态的 `.exit` 和用例生成的截图目录。

## 复跑

```bash
source ../tools/env.sh
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate127
source "$ASTERING_LAB_DIR/pw-env"
flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 tools/rewrite/lab run \
  python3 -Bu tools/rewrite/notice_flow.py comment \
  "$ASTERING_LAB_DIR/notice-ui2-web" "$ASTERING_LAB_DIR/notice-comment-repeat" chromium
```

将 `comment` 换为 `inbox`、`replay`、`accounts`、`mail` 或 `bark`。每次指定新的证据目录。`accounts` 通过回环 HTTPS 验证真实安全会话及账号切换。脚本使用的缓存、用户、链接及凭据均来自本次临时环境。

## E048 临时完成提示

同文的两条站内通知仍然独立保留。工作台的临时完成回执按浏览器会话归并，保持一条短提示并显示本轮次数，重复任务单独计数。仅在回传任务标识及结果相符时通知，不在提示中带出任务名。空闲 4.5 秒后关闭，关闭按钮持有焦点或鼠标指针时暂停。换账号、退出和隐藏页面内容会清除临时提示，不写磁盘。

`tools/rewrite/lab run python3 -B tools/rewrite/browser_apps.py feedback pw142 dual-feedback-repeat chromium --version both`。引擎还可指定 `firefox` 或 `webkit`，每次换用全新的证据目录。旧版测试等待工作台装载完毕后，重放原 Vue 用例的两次同文通知，验证只有一条并计数两次。新版使用全新合成项目，实际点击两个任务的完成按钮并从数据库接口读回，校验同一提示计数两次、手动关闭、第三次重新计数、超时关闭和第四次故障。最后一次仅在浏览器拦下该 PATCH 并返回 503，确认没有成功提示、没有重发且任务未完成。

`dual-feed142b` 三组均退出 0。Chromium 1366 中文、WebKit 390 中文、Firefox 320 英文。桌面还持续聚焦关闭按钮超过 4.5 秒，移开后正常关闭。首次 `dual-feed142a-chromium` 的旧版仅等插件注册，组件尚未就绪，记录为失败。新增 2 项单测覆盖会话隔离、错误回执与重复任务计数。通知、会话和工作台共 21 项单测通过。
