# 旧 WebView 的组合取消信号

Android 基线是 `2.7.1-aster.78`，客户端声明 `minSdk 26`。系统 API 版本和 WebView 浏览器内核版本分别报告，应用的 `minSdk` 不能推出网页内核的功能清单。候选网页以 `es2022` 为构建目标。仓库现有的 Android 接线文档记录了 WebView 113 和 124 的软件仿真启动结果，尚无稳定的真机网页内核最低版本实测。[Android 接线与仿真结果](ANDROID.md)

已有基线 `secure235noany` 只从 Chromium 删除 `AbortSignal.any`。登录 POST 返回 200，随后的账号载入失败。修订 `c256629dd` 在应用挂载前安装小型回退，保留原生函数。在没有原生实现的宿主中，回退组合导航、请求和会话的取消信号，传递先发生的取消及其原因，随后移除来源监听。弱引用让仍活跃的会话可以放弃已完成请求的组合器。现有 Node 24 强制回收实验的来源监听计数为 5000 → 1 → 0。兼容代码还依赖 `AbortSignal.abort`、`WeakRef` 和 `FinalizationRegistry`，正常网页请求使用 `AbortSignal.timeout` 和 `throwIfAborted`。[登录与回收原始证据](IDENTITY-CHECKS.md)

## 浏览器复验

隔离跑具用同一候选产物测试两种浏览器上下文。第一组保留原生 `AbortSignal.any`，核对启动后函数引用一致。第二组仅在装载前删除该属性。两组使用同样的 HTTPS 回环入口、独立临时数据库、合成账号，以及与 `.78` 同形的 WebMessage 门面。没有真实模型或设备录音。

`webview-compat-c.log` 在 gate245、pw259 和 390 × 844 Chromium 下两组均通过，`webview-compat-c.exit` 为 0。日志与同名截图目录位于 `/opt/astering/worklogs/a3`。

| 操作 | 两组浏览器实证 |
| --- | --- |
| 深链登录、项目和 `.78` 桥接 | 真实登录 POST 200，通过原地址进入看板并显示实际卡片。模拟桥收到当前会话和能力查询，账户菜单显示客户端设置。 |
| 笔记和阿罗娜 | 同一文档中打开已保存的私人笔记，看到正文，再进入阿罗娜并打开实际已保存的对话。测试未发起助手提交或外部请求。 |
| 离开、退出与换号隔离 | 分别保持服务端已回 200 的笔记和对话读取尚未交给浏览器。跳至阿罗娜或由同登录另一标签退出时，实际请求取消，组合信号原因为 `AbortError`。之后尝试放行旧响应，界面仍处于正确位置。旧账号界面移除，额外发送一次 `clearSession`，同一文档再登录第二账号后只显示其笔记。 |

截图以 `native-` 和 `missing-` 区分，包含项目、笔记、对话、退出和第二账号。早期 `webview-compat-a.log` 记录了取消后 Playwright 已处置请求，跑具仍尝试交付响应。`webview-compat-b.log` 记录了测试把未认证启动时已有的 `clearSession` 算进退出。两项均在跑具修正，现有兼容实现足以通过验证。模拟仅覆盖 API 缺失和桥接消息形状。真实旧版 Android WebView 的页面渲染、软键盘和长会话内存仍需以可用设备验证。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/webview_compat.py pw259 webview-compat-repeat
```

`--mode native` 或 `--mode missing` 可独立定位问题，`--engine` 可选 `chromium`、`firefox` 或 `webkit`。输出目录名每次使用未存在的新值。
