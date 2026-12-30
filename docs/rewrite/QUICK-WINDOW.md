# 独立快速新建窗口

桌面快捷键将小窗口打开到 `/?mode=quick-add`。旧版在这里打开独立输入框并自动聚焦，使用账户默认项目。候选修复前同一路径加载完整工作台，`quick-window-baseline1/candidate/missing-quick-window.png` 保留了结果。

候选复用全局快速新建的项目选择、文本解析和预览。星辰主题保留控件配色，窗口外缘透明。普通浏览器可关闭并返回工作台，或在写入后打开确认创建的任务。桌面宿主使用现有调整尺寸、关闭和打开主窗口的接口。登录未核实前只显示账户提示，工作台和任务输入框暂不挂载。

只读与已归档项目不会列为写入目的地。项目权限无法核实时暂缓预览和提交。服务器明确拒绝时可返回原文，写入结果不明时保留原文供核对，已经失去回执的项目不能再次提交。显式关闭使用应用内确认，避免打开系统模态框改变桌面窗口焦点。

原版独立窗的单行 Enter 直接创建，候选使用预览确认，支持已有的批量和多行文本语法。旧版可再打开全局搜索，也可通过原桌面快捷键把已创建任务定位至主窗口。候选这两种路径仍由主窗口承担。

## 浏览器结果

| 操作 | 实测 |
| --- | --- |
| 680 像素桌面小窗口 | 两版从 110 像素高度进入，核对输入焦点、透明根元素和页面、拟态宿主尺寸回调、真实默认项目写入与回读，以及一次关闭回调。`quick-window-legacy4`、`quick-window-final5` 均退出 0。 |
| 320 像素回执丢失 | 候选真实创建任务后失去确认。核对原输入、无创建按钮、取消关闭后仍可查看。再确认关闭，实际请求总数为一，服务器任务可回读，浏览器存储无草稿。 |
| 390 像素权限与返回 | 候选不列出只读项目，直接写入该项目返回 403。进入预览后通过另一个账号撤销编辑权限，实际写入被拒绝，原输入可返回，明确确认关闭后可回主页面。 |
| 登录边界 | 匿名进入没有项目目录请求。候选普通浏览器需主动打开登录，桌面代理通过既有接口打开主窗口。另一标签真实退出后，候选原窗口的项目选项与未提交输入均清除。 |

`quick-window-build5` 产物的 Svelte 检查为零错误、零警告，快速录入解析与计划测试 35 项通过。共享快速录入还在 `quick-window-regression4` 中复验六组默认提醒、重复按键、拒绝及层级补写，退出 0。首次旧版资产失败的回放见 `quick-window-legacy3`，用旧版自己的重载按钮恢复一次，此后真实写入通过；`quick-window-legacy4` 未出现这次中断。

## 复现

隔离脚本从参考库克隆每一版的独立数据库，真实创建和回读任务。丢失确认通过 Chromium 拦截到真实成功响应后主动中断，仅改变浏览器能收到的响应。桌面宿主动作由测试桥接记录，宿主尺寸输入模拟屏幕工作区。测试不会打开桌面安装包或请求公网。使用如下命令，从隔离工作树运行。输出目录需是实验目录下尚未存在的路径。

```bash
source ../tools/env.sh
export ASTERING_LAB_DIR=/opt/astering/worklogs/a3 ASTERING_TEST_PROFILE=gate138
tools/rewrite/lab run flock "$ASTERING_LAB_DIR/interactive.lock" nice -n15 \
  python3 -Bu tools/rewrite/quick_window.py \
  "$ASTERING_LAB_DIR/quick-window-review" "$ASTERING_LAB_DIR/quick-window-web5"
```

[旧版星辰主题断言](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/tests/e2e/user/starlight.spec.ts)和独立窗口使用同一路径。[隔离启动器](../../tools/rewrite/quick_window.py)与[浏览器操作](../../web/tests/quick-window.mjs)记录版本、浏览器、静态产物清单哈希和退出状态。实际操作系统全局快捷键、窗口失焦行为、实体设备和 WebView 不在本组实验范围。
