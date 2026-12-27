# 项目目录与首屏切换

工作台和完整项目目录按当前路由加载。只预备需要显示的静态模块，私有数据仍由当前会话在认证后按需读取。直接进入看板时不请求工作台或项目目录的页面模块。用户通过工作台的项目索引进入完整目录时，两个页面共享同一份项目目录组件。

## 查找、跳转和返回

- 工作台保留最近项目或前六个项目。完整目录按是否归档、是否收藏、项目名和项目编号过滤，输入 `#数字` 精确匹配项目 ID。
- 一次筛选结果超过 36 项时出现固定的范围选择栏，每组 18 项。可以连续滚动、切换前后组、直接跳至相应范围。小目录不出现这条导航。
- 所有项目始终保留原生链接和按钮。对屏幕外的条目采用 CSS `content-visibility: auto`，浏览器可以跳过不必要的绘制。支持浏览器查找、Tab、原生链接打开新标签和无脚本控制的文本选择。预览和编辑使用独立原生按钮，项目编号补充到按钮的无障碍说明中以区分重名项目。
- 返回目录时恢复原来筛选条件，并将焦点放回打开的项目。浏览器回退可能晚于组件挂载重置滚动位置，屏幕外条目初次显示时行高也可能改变。最多再校正两帧，新输入、切页或焦点移动时立即放弃校正。
- 目录恢复记录仅在当前标签的登录会话内存中保存，最多 12 条。历史状态仅增加不含业务信息的随机标志，复用原有导航编号。退出、换号、访问链接身份、重新加载文档、项目不可见、无浏览器历史权限时不恢复。不能从目录偏好获得额外权限。

## 复测方式

只使用隔离候选库的合成账号。先按重构实验室说明配置 `L`、本机浏览器和独立构建 `BUILD`。以下命令从 `web/` 执行。浏览器测试和性能测量均与其他繁重工作串行。

```bash
export ASTERING_LAB_DIR="$L"
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py --web-variant "$BUILD" \
    env ENGINE=chromium ASTERING_LAB_DIR="$L/board/catalog-run" node tests/catalog.mjs
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py --web-variant "$BUILD" \
    env ENGINE=chromium WIDTHS=390,1366 node tests/entries.mjs
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py --web-variant "$BUILD" \
    env ENGINE=chromium WIDTHS=390,1366 CATALOG_LOOPS=10 node tests/entries.mjs
```

[目录交互](../../web/tests/catalog.mjs) 可切换为 Firefox 或 WebKit。在本机启动 WebKit 时传入实验室封装路径。远端图片、第三方站点和实际业务写入均不在测量范围内。[首屏与切换](../../web/tests/entries.mjs) 仅在 Chromium 的本机 CDP 会话运行，网络 768 kbit/s、往返 180 ms，桌面 1366 × 720，触控模拟 390 × 844 且 CPU 放慢四倍。两种视口都启用减少动画。首屏和刷新记录有效数据进入页面后的第一个动画帧及其后续定时器。进入完整目录使用真实浏览器鼠标或触摸操作，记录可信 `pointerup` 时间到第一条项目名的 Element Timing 文本显示时间，并核对实际可访问项目条目数。多次切换时每次通过浏览器返回工作台，首轮也纳入计算。

## 2026-12-27 目录结果

Chromium 153.0.8010.12，合成目录包含 174 项。按上述条件交错运行旧、新、新、旧四组，每组每个视口 10 次切换，包含首轮。表中每列 20 次，P95 取升序第 19 次，单位毫秒。用 `python3 -B tools/rewrite/board/catalog.py 旧1.log 新1.log 旧2.log 新2.log` 可在仓库根目录汇总。各原始日志只含本地性能计数。

| 视口 | 旧中位数 | 新中位数 | 旧 P95 | 新 P95 |
| --- | ---: | ---: | ---: | ---: |
| 1366，正常 CPU | 90 | 50 | 136 | 61 |
| 390，CPU 放慢四倍 | 398.5 | 157 | 566 | 252 |

桌面目录已达到 150 ms 目标。触控模拟仍有 252 ms 延迟，需要继续降低大量行的首次构建成本。曾改试每 18 行合用一个绘制区，移动端没有得到足够收益，保留逐条绘制。该对照是整页改造前后结果，包含工作台和目录同时改动，不能单独归因于某一项 CSS。第二轮新版还包括返回焦点及窄栏总数排版修正。两轮以文件锁隔离主要测试进程，系统 CPU PSI `some avg10` 边界值约 5.76 至 13.32，不能完全排除其他负载影响。触控为浏览器模拟，仍待真机核验。

记录位于隔离实验室 `board/perfcycle1_{97,107}` 与 `board/perfcycle3_{97,110}`。Chromium、WebKit、Firefox 均通过 1366、768、390 与 320 四种宽度的跳转、预览、返回焦点、编号检索和编辑取消。320 另用了 150% 文字缩放。浏览器查找只在实际暴露 `window.find` 时验收。最终窄栏总数修正在 Chromium 四种宽度复测通过。另在 Chromium 和 WebKit 验证万卡看板键盘定位、关闭详情和移动后焦点，Chromium 通过四种触控布局的 45 次可信手势。该轮类型检查 0 错误、0 警告，前端 1,049 项单元测试通过。
