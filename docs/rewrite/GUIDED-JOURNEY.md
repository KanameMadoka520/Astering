# 引导的逐步核对

2026-12-28 在独立 PostgreSQL 副本中对照 .81 和 gate127。基线为 [E069](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/onboarding/guided-tour.spec.ts)，使用两个不同语言的合成账户、真实认证和隔离站点。前端构建 pw137 的 worker、Vite、Svelte 检查均退出 0，无类型错误或警告。8 项搜索单测通过。

| 比较范围 | 证据目录 | 结果 |
| --- | --- | --- |
| Chromium 1366 × 844 | `dual-guide137b-chromium` | 双版通过，另验丢失目标、延迟出现的控件与切页中关闭 |
| Firefox 320 × 568 | `dual-guide137a-firefox` | 双版通过，使用浏览器触控输入 |
| WebKit 390 × 844 | `dual-guide137a-webkit` | 双版通过，使用移动视口及触控 |

每组检查三个主题、9 + 7 + 6 步、目录重播、刷新记忆、左右键跨页返回、Tab 和 Shift+Tab、全局搜索快捷键隔离、退出后菜单与焦点。只读演示全程检查无业务写入、无跨域请求。第二个账号仍显示自己的中文欢迎提示。重写界面再逐步比较控件实际矩形和高亮范围，并检查浮层不会遮住目标。在缺少配置的账号上使用真实空白状态，末步说明如何取得模型。对话、录音和发布操作都需使用者主动执行。

## 修正与失败记录

- pw135 的阿罗娜第 5 步曾圈中整排选项，末步也选中同一排按钮。通过单独定位模板、听写麦克风和输入栏修复。手机导航在收起后不再保留原按钮，旧测试复现关闭引导后丢失焦点。现在返回可见的导航控件。pw136 三个引擎验证了修正。
- 旧逻辑每 100 毫秒查找一次控件。新逻辑只在缺少目标时监听 DOM 增加内容。等待 2.5 秒后显示可跳过提示，之后到达仍能恢复高亮。切步、退出或已定位后停止监听。pw137 桌面用临时移除、恢复入口的方式验证。
- `dual-guide137a-chromium` 的 .81 初次加载出现连接失败页，新版段通过。完整重跑 `dual-guide137b-chromium` 通过。保留首次截图。窄屏测试不代替系统级屏幕阅读器与 Android 真机。

## 复验

使用 [双版本驱动](../../tools/rewrite/browser_apps.py) 与 [浏览器脚本](../../web/tests/guided-journey.mjs)，选择全新证据目录。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/browser_apps.py guide pw137 dual-guide-review-chromium chromium --version both
```
