# Astering 工作台美术来源

品牌是仓库的 [Astering 斜切 A 与四芒星](../brand-identity.md)。工作台和任务仍使用自己的名称、编号及项目内容。引用 [YHMX · Field Terminal (2026)](https://github.com/KanameMadoka520/YHMX/tree/bf356537acc4a16eaa1f3c57a5946316db4f0755) 的内容以该次提交为基准，保留其[原始署名及来源链接](../../web/public/credits/YHMX.txt)。

| 文件 | 用途 | 权利标记 |
|---|---|---|
| media/visual/scene-01.webp | 雪线观测站登录页，CSS 裁切与叠字 | YHMX，CC BY-NC 4.0 |
| src/miniature.js | [工作台地形](TERRAIN.md) 的程序几何，原文件随构建使用 | YHMX，MIT |
| web/src/workspace/relief/*.webp | [工作台三种场景、两档像素和导出校验](DASHBOARD-CHECKS.md)，仅渲染无标注的地形，不含账号或项目数据 | Astering 工程地形和 YHMX 的 MIT 微缩建筑几何，致谢随构建分发 |
| three 0.187.0 | 地形渲染引擎，使用时按需加载 | [MIT](../../web/public/credits/three-LICENSE.txt) |
| media/fonts/anybody.woff2 | 英文标题与日期 | [OFL](../../web/public/credits/anybody-LICENSE.txt) |
| media/fonts/martian-mono.woff2 | 工程编号 | [OFL](../../web/public/credits/martian-mono-LICENSE.txt) |

应用内使用有用户提供的作者许可。上述视觉材料单独适用 [CC BY-NC 4.0](../../web/public/credits/CC-BY-NC-4.0.txt)。未把它们重新授权为 AGPL。涉及商业分发时单独确认许可或替换。YHMX 软件代码保留 [MIT 许可](../../web/public/credits/YHMX-MIT.txt)。浏览器内从登录页或「账户与显示」查看署名。

## 文件校验值

```text
041c675622919a7a380210851ecb00be81458a886441dab13269e1339b492354  src/art/anybody.woff2
434a1839c45b1a337143249badc4da6c11a7d726ae739a212ae790e2b9a6712f  src/art/astering.svg
d0be3a78a854bcea53a9dc26b6620ba322eaa515ccbd92bb4b6ec20a3c91b291  src/art/martian-mono.woff2
2a436638553204967b193dd827cca7b2e41db71cd7ba20e19c9ad0f8729b2e3d  src/art/scene-01.webp
d984bc9124e174ebc5440cc311db9797408ff2ba2edec5c15a9bcf9834f003cb  src/terrain/miniature.js
```

### 页首字标

`web/src/shell/Brand.svelte` 的 Astering 字样使用原字体 Anybody 的八个字形轮廓。Copyright 2020 The Anybody Project Authors，详见 [SIL OFL 1.1](../../web/public/credits/anybody-LICENSE.txt)。字重 820、字宽 100、字距 −0.055 em，颜色跟随主题，尺寸随字号缩放。保留真实文字供读屏，图形设置为装饰。可配置的管理员图标与内置 fallback 沿用原逻辑。

日期和大标题仍按需使用原有 WOFF2。单打开看板时，页头无需为这八个字母下载 56,888 B 的完整字体。在 `web/` 按 [生成器](../../tools/rewrite/appearance/wordmark.c) 顶部命令可离线检查轮廓。FreeType 生成的路径连同结尾换行共 2,452 B，SHA-256 为 `a32d4d8160b67f39ab9ccb1d5411d818cb75c37d5c2041819e325262a27f56aa`。不编译或分发改版字体，生产构建无需安装 FreeType。

`web/tests/board-wordmark.mjs` 先测 1366、390、320 视口和 150% 文字缩放，断言冷启动请求数为 0、图标尺寸和名称可用、页头不溢出。再主动载入原字体，在同一页以 160 px 字号上下排列两种字标，逐像素累加墨色交并比，要求超过 90%，字宽相差小于 2 px。

### 工作区转盘

[工作区转盘](WORKSPACE-DIAL.md)参考同一版本的 YHMX 终端构图。切角压板、环形游标、等高线与八种工作区的等轴剖面为 Astering 新绘制的 SVG 和 CSS。操作符号复用项目已有的 Lucide，字形使用已有 Anybody 和 Martian Mono，见站点字体声明。

## 3.0 公开发行版的助手头像

[Orbit 轨道助手](../../frontend/src/assets/arona/assistant-orbit.svg) 最初创作于 `f96b9a4d0`。Svelte 和旧版 Vue 共用此文件。公开源码快照和运行包均不包含自用部署曾采用的游戏头像。历史来源见[原署名说明](../../frontend/src/assets/arona/README.md)。
