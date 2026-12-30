# E057 个人快捷口令

对照 [voice-recovery.spec.ts](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/misc/voice-recovery.spec.ts) 第 57 行的三种尺寸流程与第 123 行的并发版本冲突。旧服务是隔离的 .81，候选服务是 gate245。用两个合成账号创建真正的私人项目，列表是默认视图，另有看板视图。测试成员最初获只读权限，在完成冷启动验证后由不同账号的所有者撤掉。两标签冲突由测试成员自己在独立页面依次提交产生，别名和项目访问均从实际 API 回读。

| 原用例与补测 | 操作和判定 |
| --- | --- |
| 第 57 行，320 英文、390 与 1360 中文 | 进入真正的看板后选择当前页面。拒绝保留字「停止」和加空格的重名。保存与编辑后可见项目编号，目的地仍是看板。口令行的两个操作与面板不横向裁切。冷开首页输入更名后的口令，应打开原看板。.81 自动关闭控制面板，候选保留打开看板的回执与返回上一页操作，可显式关闭面板。 |
| 第 57 行，删除确认 | 初按删除仍看得见口令，可取消且零 POST。确认后实际删除，服务端列表一致。候选第一次点击将键盘焦点移到取消按钮，确认需另一次显式操作。 |
| 第 123 行，版本竞争 | 同一成员在另一标签保存日历口令。当前标签提交收到真实 HTTP 409，显示另一标签的记录并保留刚输入的草稿。核对后显式提交才能保存。另一标签再次新增时，旧删除确认收到真实 409，两条口令均保留。需重新开始确认。保存后的日历口令可从冷开的首页执行。 |
| 补测，撤回项目访问 | 所有者撤去成员访问。成员的直接项目 GET 返回 403 或 404，重新从首页执行旧口令依旧停在首页，只显示可访问内容无匹配。别名仍可由其所有者移除，项目所有者自己的别名簿为空。 |
| 补测，候选 320 的连接故障 | 真实 409 之后的第一次 GET 被替换为 HTML 503，当前输入保留，写入暂停。显式重新读取仅发一次 GET。另一次 POST 已实际写入，回执被替换为 HTML 503。重新读取显示已保存的口令，重复提交按钮禁用，服务端仅一条记录。两种情况下都没有自动重放。 |
| 补测，1440 中文 | 走同一实际项目、权限与冲突流程，覆盖新版桌面验收宽度。原桌面定义为 1360。 |

测试成员的浏览器拦截并断言麦克风和浏览器语音识别调用为零，语音 WebSocket 和模型请求为零。操作使用文字命令。浏览器测试限定单一隔离来源，全部文字、项目及账号均为合成数据。

## 复验与证据

证据根目录为 `/opt/astering/worklogs/a3`。成功日志有独立的同名 `.exit`。`.81` 单独测各宽度，避免同一实验服务连续四次登录触发旧版 429。

```bash
python3 tools/rewrite/browser_apps.py spoken-aliases voice-aliases-h dual-spoken-aliases-320 chromium --version both --isolated --alias-width 320
```

替换 `--alias-width` 以测 390、1360 或 1440，每次使用新的证据目录。候选可用 `--version candidate` 且省略宽度，连续测 1440、390、320。

| 记录 | 结果与可查看画面 |
| --- | --- |
| `voice-aliases-a.log`，`dual-spoken-aliases-a/candidate/390-zh-aliases-failure.png` | pw254 的候选基线在相同项目只写 `page=project`，行内无编辑按钮。旧版写入 `page=board` 且可更名。旧版在撤权后显示无权访问，但此轮旧测试定位提示的方法不正确，整体退出 1。 |
| `voice-aliases-b.log`，`dual-spoken-aliases-b/legacy/` | 修正提示定位后，.81 390 中文全流程通过并退出 0。 |
| `voice-aliases-c-old.log`，`dual-spoken-aliases-c-old/legacy/` | .81 的 1440 和 390 完整通过，同时留下项目看板口令、撤权和真实 409 三种截图。随后尝试登入第三种尺寸账号触发旧版限流，批次整体退出 1。 |
| `voice-aliases-f-old320.log`，`dual-spoken-aliases-f-old320/legacy/` | .81 320 英文用独立临时库完整通过并退出 0。 |
| `voice-aliases-h-old1360.log`，`dual-spoken-aliases-h-old1360/legacy/` | .81 原桌面宽度 1360 中文完整通过并退出 0，补测保存后从冷开的首页执行日历口令。 |
| `voice-aliases-g-new.log`，`dual-spoken-aliases-f-new/candidate/1440-zh-rich-shortcut-on-board.png` | 前一候选能写入并更名看板口令，但缺少日历选项，编辑与删除按键也各占整行。最终候选恢复日历选项，在口令行显示并排的 44×44 编辑和删除按键。 |
| `voice-aliases-h-new.log`，`dual-spoken-aliases-h-new/candidate/` | 候选 1440 中文、390 中文、320 英文全部通过，退出 0。各宽真实撤权 GET 为 403，有两次真实 409。320 另有两个 HTML 503 变体，实际保存只出现一个口令 `竹林文库320`，全流程共 10 次 POST 尝试。截图 `320-en-shortcut-revision-read-failed.png` 与 `320-en-shortcut-save-receipt-lost.png` 记录了两种状态。 |
| `voice-aliases-h-1360.log`，`dual-spoken-aliases-h-1360/candidate/` | 候选 1360 中文通过原桌面尺寸与补充的日历口令冷开流程，退出 0。 |
| `voice-aliases-h-existing.log`，`voice-journey-i376__uj/aliases-en-320.png` | 原 `voice-journey.mjs aliases` 在最终候选上通过，退出 0。使用独立、无 ASR 服务的 gate245 站点，未配置任何可调用的识别服务。 |
| `voice-aliases-h-build.log`、`voice-aliases-h-type.log` | Vite 构建成功，现有三维静态资产仍触发体积提示。Svelte 类型检查为 0 错误、0 警告。 |

320 和 390 使用 Chromium 的移动视口与触屏输入。快捷口令验证不涉及物理麦克风、系统录音授权或模型识别率。
