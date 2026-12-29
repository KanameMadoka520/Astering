# 笔记跨标签与跨设备同步

独立会话新建笔记后，已经打开的 390 像素目录曾在一次聚焦恢复后继续显示空笔记库。同一登录的另一标签通过表单成功新建时，原目录也保持旧状态。基线跑具核对了真实 POST 和服务端回读，并保留两个旧状态截图。

笔记写入确认后，同一来源和登录会话下的其他页面收到一个无内容通知。频道按当前认证会话派生，消息仅表示需要复读。接收页仅刷新实际挂载的目录、当前笔记和正在浏览的转录查询。离开前台或断网时暂缓，返回可见窗口或恢复网络时合并复读。若先前已有读取，等待它完成并仅复查重叠查询。目录离开后再次进入会重新验证当页，仍可使用内存数据先显示。跨设备依靠聚焦、恢复可见、重连和重新进入页面，独立会话没有实时推送保证。

手工写入、确认后的录音批次及已核验的阿罗娜操作使用同一通知途径。接收页直接读自己的服务端权限范围，复读不会发送新的通知。先进入冲突比较时保留本机未保存的正文。活动录音的连接、采集轨道及本地草稿仍由原组件维护。

## 浏览器证据

日志与截图位于 `/opt/astering/worklogs/a3`。浏览器使用 Chromium 和独立临时库，所有文字与账号均为合成数据。

| 场景 | 实测 |
| --- | --- |
| 开着的 390 笔记目录 | `notebook-sync-a.log` 记录两种真实旧行为，退出 0 表示基线复现成功。`notebook-sync-a/390-device-created-directory-still-empty.png` 与 `390-same-login-second-tab-not-visible.png` 分别记录独立写入和同一登录的表单写入。 |
| 390 聚焦恢复与同登录双标签 | `notebook-sync-b.log` 退出 0。独立授权的 POST 提交后，本页保持原样直到测试分派聚焦事件，随后只读一次目录。同一登录的另一页通过真实表单得到 201，本页直接看到新笔记，也只有一次目录 GET。两组都保持同一个文档实例。截图 `notebook-sync-b/390-device-note-visible-after-focus.png` 和 `390-same-login-second-tab-visible.png`。 |
| 390 路由返回与首次读取竞争 | `notebook-sync-e.log` 退出 0。从工作台返回同一个文档实例时看见期间已保存的笔记。另一个观察页的首次真实 GET 响应保持在途，另一页提交真实 201 和收到通知时，首次 GET 没有被取消。释放后只补一次 GET，目录出现新笔记。截图 `notebook-sync-e/390-return-to-library-revalidates.png` 和 `390-notification-during-initial-read.png`。 |
| 390 断网后恢复目录 | `notebook-sync-f.log` 退出 0。观察浏览器断网后，另一个独立登录实际新建。离线聚焦时目录零 GET，恢复浏览器网络后原页恰好发送一次目录 GET 并显示新笔记。截图 `notebook-sync-f/390-network-recovered-directory.png`。该轮同时复验上列路由和在途请求、并发草稿及下列活动录音。 |
| 390 正文并发草稿 | `notebook-sync-d.log` 退出 0。两页填写不同正文，第二页真实提交后第一张保留草稿，明确暂停自动保存和提供比较。原标签零 PUT，服务端正文只增加一个版本。截图 `notebook-sync-d/390-other-tab-saved-first-draft-retained.png`。第一次复验 `notebook-sync-c.log` 的失败来自提示定位只匹配了半句，记录中仍能看到完整提示和原草稿。 |
| 1440 录音与另一路追加 | `notebook-sync-d.log` 退出 0。独立登录给同一笔记录入一段，录音页聚焦复读后看到该段，原音轨仍处于 live 并持续发送 PCM。随后同一录音连接接收另一段真实保存的回执；结束时释放轨道，服务端精确两段，正文未修改。截图 `notebook-sync-d/1440-recording-continues-during-resync.png`。声音由浏览器合成，语音 WebSocket 回执由夹具发送。 |
| 阿罗娜真实审批 | `notebook-sync-arona-a.log` 退出 0。隔离 TLS 模型提交创建提案，拒绝零读取。通过后两个同会话页面分别只读取一次当前目录，在最终回答前可见已保存笔记，最终回答未增加读取。截图 `notebook-sync-arona-a/first-note-in-another-tab-before-final.png`。 |

候选 Vite 构建 `notebook-sync-b-build.log` 成功，Svelte 检查 `notebook-sync-b-type.log` 为 0 错误、0 警告。移动端用 Chromium 视口模拟，未操作实体手机、麦克风或外部模型。

在已配置的隔离实验终端复验，使用尚未存在的证据目录。跑具只给新临时库应用笔记创建收据迁移。

```bash
python3 tools/rewrite/notebook_sync.py notebook-sync-b notebook-sync-repeat
```
