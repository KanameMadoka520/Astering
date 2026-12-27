# 知识与记录页面核阅

知识页提供单独的离线画册，原有 [全站核阅手册](VISUAL.md) 和看板触控对照保持独立。画册中的截图来自本机合成账户与回环测试服务。没有生产用户界面、真实音频或服务商凭据。

## 原图选择

- [笔记与转录](NOTES.md) 取自 `session112-notes`。桌面记录仪用本地授权的 YHMX 程序模型重新渲染，窄屏仅加载较小图片。
- [星图与书库](COMPASS.md) 取自 `shelf114-compass`。书库图案、图册和列表为相同条目的不同浏览方式。星图仪的截图呈现某一时刻，不能据此判断设备帧率。
- [个人公开日程](SHOWCASE.md) 取自 `cal113-showcase`。匿名访客仅看到公开投影。预览和发布页里的表格、时间区间使用实际 Rust 响应。

每张图经人工检查后，由 [清单](../../tools/rewrite/appearance/knowledge.json) 锁定相对路径与 SHA-256。编译器沿用 [全站画册](../../tools/rewrite/appearance/album.py) 的来源目录检查、PNG 数据块白名单、校验和与 CSP。HTML 内嵌完整 PNG，不会写入磁盘原始路径或远程地址。重跑页面会生成新的时间戳和合成用户名。重新选片需再次检查截图和文案，并显式更新清单，生成程序不会自动采用未确认的图片。

## 从已审材料生成

从仓库根目录执行，`L` 为本机实验室目录，`REVIEW` 为独立输出目录。请使用本机已准备的 Playwright 浏览器。

```bash
export ALBUM_REVIEW="$REVIEW/knowledge-review.html"
export ALBUM_EVIDENCE="$L/board/offline-knowledge"
python3 -B tools/rewrite/appearance/knowledge.py --board "$L/board" --output "$ALBUM_REVIEW"
cd web
flock "$L/heavy.lock" nice -n15 node --input-type=module < ../tools/rewrite/appearance/knowledge.test.mjs
```

[离线验证](../../tools/rewrite/appearance/knowledge.test.mjs) 在打开 HTML 前让 Chromium 断网，检查 1366、390、320 三个视口下的所有图像摘要、章节跳转、原尺寸、左右方向键、Esc 和关闭按钮，并监听额外请求、浏览器异常与 CSP 错误。

## 英文、大字号和访客边界

[交互验收](../../tools/rewrite/appearance/knowledge.mjs) 在隔离库创建临时合成账户、5 类星图条目、一篇 500 段同主题记录、3 篇短笔记和一个不披露真实标题的项目。浏览器时区设为纽约，账户语言为英文，使用星辰主题，注入 `saveData` 以复现省流量模式。截图中的日期随运行日期变化。

| 视口 | 根字号 |
| --- | ---: |
| 1366 × 720 | 150% |
| 320 × 640 | 150% |
| 390 × 844 | 100% |
| 844 × 390 | 125% |
| 940 × 720 | 100% |

- 首次直接进笔记正文不取封面资源。查看目录只取小图。长文进入下一段可到末句。
- 320 × 640 的旧工具栏宽出 33 CSS px，导致“更多操作”按钮超出屏幕。调整后，在按钮中心点命中测试之外，还要实际打开“笔记信息”并核对完整标题；Esc 关闭后检查整理和保存按钮的可访问名称。标题过长时只在未聚焦时显示省略号，聚焦仍能编辑原文。
- 展示图册时共用五种分类图案。切到列表会移除图案。四组页面分别检查横向溢出。
- 日程展示的起止时间为 23:59 至次日 00:12。项目忙闲模式下，两个日期均仅出现这 1 件事，匿名访问请求不得携带 Cookie 或 Authorization，也不得出现真实项目名或任务名。展示期 31 天，末页只有 3 天，不能重用上周的日程。
- 测试结束撤下该合成发布。测试用候选数据库保留隔离夹具。测试域外的网络请求一律拒绝。

运行时需要本机候选环境和独立静态构建。下面示例从 `web` 目录启动，`L` 为本机实验室目录，`VARIANT` 为已生成并校验的前端构建名。WebKit 需要指定本机浏览器路径。

```bash
export ASTERING_LAB_DIR="$L"
export ALBUM_EVIDENCE="$L/board/knowledge-new"
export ENGINE=chromium
flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run \
  python3 -B ../tools/rewrite/preview.py --web-variant "$VARIANT" \
  node --input-type=module < ../tools/rewrite/appearance/knowledge.mjs
```

## 复核结果

本机 `en115-appearance` 和 `wk2116-appearance` 均通过，Chromium、WebKit 各 20 张截图，静态构建和回环 Rust 候选服务，非真机。旧的 WebKit 探针在服务工作线程接管后未观测到图片请求，无法依据空列表判断图片请求。复核时禁用服务工作线程，并合并资源时序与网络拦截结果，确认只请求了小图。省流量模式和普通模式的桌面资源选择器也改为互斥。

第四章英文字号图取自 `en115-knowledge`。离线成品共四章、24 张原图，5,676,366 字节。SHA-256 为 `b3232d8d20e77c972f5ae5288888701829d2633cbf63dc2e566a36184b433bc6`。三个视口各自遍历四章，所有检查通过。文章和帐号均为实验室合成数据。
