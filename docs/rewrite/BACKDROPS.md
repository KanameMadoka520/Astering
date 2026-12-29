# 项目背景与默认项目

[背景编辑器](../../web/src/backdrops/Background.svelte) 沿用 `/projects/:id/settings/background`。展示方式与用户偏好各自独立，改项目背景会影响该项目其他成员，个人亮度和默认项目只影响自己的界面。

## 使用

- 在项目的列表、看板、甘特或表格中打开项目操作。未归档且有可写权限时可更换背景或设为默认项目。只读、访客和已归档项目隐藏写入入口。取消默认项目仍保留个人的显示偏好。日历创建日程优先采用已选项目，其次采用自己的默认项目。指定项目或默认项目不可写时需手动选择目标，以免误写到其他团队。
- [预设图库](../../web/src/backdrops/presets.ts) 沿用旧版六组配色，使用浏览器生成带工程标尺和等高线的独立图样。预览不写入。应用时生成 1600 像素宽的 PNG。设备图片可使用原件或在本地转为 WebP。网盘选择器使用已有文件和版本号，无需重新上传。
- 删除背景需要确认，仅解除项目的使用关系，网盘原件仍保留。项目目录按需展开单个项目预览，没有背景的项目不请求图片。截图脱敏时卸载背景，打印及强制色彩模式也不绘制。日历、星图、时间线、对话等非项目视图不会因同名参数加载背景或出现背景菜单。
- 只有服务端列出 Unsplash 时才提供搜索。提交关键词之前不发起搜索。图片、缩略图与应用全用站内 SDK。作者链接由经校验的署名构造，用户主动点击才在新标签打开。

## 数据和冲突处理

[请求层](../../web/src/backdrops/service.ts) 按身份、项目和背景预览摘要隔离图像查询，卸载时中止请求并释放对象 URL。预览不保存到本地存储。打开背景设置后从后台返回或恢复联网，编辑器合并重叠事件为一次项目读取。核对时暂停显示项目图片、草稿、标识和写入入口。短暂读取错误提供明确的再次核对操作，保留本机选择；确认失权时清除选择并释放预览对象 URL。上传进度沿用网盘传输组件。带凭据的上传仅允许同源固定路径和方法。新增路径仅匹配正整数项目 ID 的 `PUT /api/v2/projects/{id}/backgrounds/upload`，不得带查询串。允许的模式值和条件头分别受格式约束。

上传、选择网盘文件、应用图库图片、移除背景均使用当前项目返回的 `X-Astering-Background-ETag` 原值作为 `If-Match`。发生 412 时保留本地选择，须重新读取并核对后才能提交。网盘版本冲突时需要重选文件。旧端点没有条件头时只能在提交前重新读取、比较项目更新时间和预览摘要，不能消除旧服务端的竞态。写入完成局部更新项目目录并失效背景、网盘、用量和编辑器查询。服务端语义见[网盘与背景](../../server/crates/app/src/drive/README.md)。

## 复核

在隔离环境设好 `L` 和浏览器路径，使用实际构建的 web/dist 与本机候选服务。

```bash
cd web
flock "$L/heavy.lock" nice -n15 pnpm exec vitest run src/backdrops src/settings src/drive --maxWorkers=2
ASTERING_LAB_DIR="$L" BACKDROPS_EVIDENCE="$L/board/backdrops" \
  flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py \
  node --input-type=module < ../tools/rewrite/backdrops/test.mjs
```

[浏览器脚本](../../tools/rewrite/backdrops/test.mjs) 仅接受候选数据库、回环服务和合成账户。Unsplash 部分在浏览器侧模拟已启用站点、搜索、缩略图、预览和冲突响应，未调用真实外部服务。其他写入使用候选 API。

2026-12-27 本机 Chromium `$L/board/backdrops-6-replay.log` 通过，`$L/board/backdrops6/` 含 42 张截图，覆盖 1366、320、390、768、900、2048 六种宽度。桌面和窄屏测试覆盖原图上传、WebP 转换、四类项目视图、亮度调节、截图脱敏及还原、网盘文件复用、移除背景、无关路由不加载与只读用户拒绝。另在桌面验证默认项目切换、If-Match 冲突与图源署名。手机看板从“显示设置”进入脱敏。未进行外部图床实测。

## 翻页与应用的浏览器验证

旧版图库把单页返回条数写入响应的统计字段。只用 `total_pages` 判断会把有下一页的搜索锁在第一页。Rust 保持原字段语义，另返回 `X-Astering-Has-Next`。搜索结果优先用来源给出的总页数，未提供时按来源满页 25 项判断。旧服务没有该头时网页兼容总页数或满页条件。没有总数时，最后一页正好满页可能多显示一次“下一页”。

`tools/rewrite/lab run python3 -Bu tools/rewrite/photo_browser.py` 在一次性 PG 18.7 上用测试专用的 Rust 监听器运行应用，只有图源调用被替换。photo44、photo44-webkit、photo44-firefox 分别用 Chromium、WebKit、Firefox 走通 1366 中文、390 英文、320 中文的搜索、前后翻页、缩略图、预览与实际应用。隔离图片为全黑 48×24 JPEG。另经回环 HTTP 检查匿名 401、无项目权限 403、过期写入 412、两张图的条件请求 304 以及旧版响应体。浏览器未向图源发送请求，作者链接保留新标签页属性。没有使用外部服务密钥。不会把此组计入普通生产形态二进制的响应统计。

## W059 旧入口与访问边界

| 对照入口 | 已有或新增的证据 |
| --- | --- |
| `project.spec.ts:175` 的上传、关闭设置、重开项目、目录、删除和两入口清除 | `project-views-background-final5` 双版 1440、390 从真实菜单操作，上传与预览比对原字节，移除后项目、目录和刷新均已清除。新版从目录展开项目预览 |
| `flow-media.spec.ts:28` 的原图、WebP 与窄屏回执 | 两种格式经过浏览器真实上传和字节回读，见 [媒体流程](MEDIA-FLOWS.md)。`drive-referencechain-c` 双版补实际从网盘选入同一原件及移除背景保留其它引用，见 [网盘三处引用](DRIVE-FLOWS.md#一原件同时成为背景附件和聊天材料) |
| `project-context.spec.ts:14`、`starlight.spec.ts` 的局部背景和隐私 | 无关路由、星辰主题的自定义图片与截图脱敏见 [外观流程](APPEARANCE-FLOWS.md) 及 [项目视图](PROJECT-VIEWS.md)。候选图库的 HTTP 检索和图片读写用本地 HTTPS 替身验证。商业服务账号、配额和真实外网未测 |
| 双人修改和出入权限变化 | `background-writes-c` 候选重验写入丢回执后读回竞争者的新图、过期删除 412，及带草稿失权后的真实写入 403。`background-resume-a` 证实旧候选失权后回到前台没有 GET，草稿与项目标题仍在画面。`background-resume-c` 证实先遇 503 后仅主动读回，恢复原草稿；随后真实撤权，两个前台事件只触发一次 403，清除标题、预览及之前可读的 Blob URL，保持同一文档、零写入。候选权限撤回用真实隔离账号和 ACL，前台事件和 503 由浏览器测试脚本模拟 |
| 等待网盘预览期间返回前台 | `background-pending-baseline-b` 在 390 英文触屏让网盘预览实际返回 200，先留住给浏览器的响应。这时管理员真实撤权，独立请求读项目和背景均为 403。改前，模拟前台和联网事件没有触发权限读取，旧项目标题、选图及应用按钮仍可见。`background-pending-final-c` 的候选将权限核验和预览分开。在预览响应放行前发出一次真实 GET 并收到 403，清除原对象 URL、项目标题和写入入口。放行迟到的预览后仍无法查看，原项目背景字节不变。同一文档完成，全程零写入。 |
| .81 已打开的背景设置权限变化 | `background-pending-legacy-c` 用独立 .81 合成库实测 390 像素。在设置页查看已保存的背景，真实撤权后模拟回前台，.81 继续显示预览。重载后收到 403 并移除预览，全程无写入。旧版在选网盘文件时直接应用，旧版对照只核查已打开设置的预览。 |

`background-resume-c/` 有 `candidate-recheck-after-interruption-390.png` 与 `candidate-revoked-on-resume-390.png`。`background-writes-c/` 保存 1440 与 390 的错误核对、读回、过期删除与撤权证据。复验使用已安装的 Chromium 与 `drive-backdrop-c` 构建。

候选与 .81 的新增试验退出码均为 0。前后可见画面分别是 `background-pending-baseline-b/candidate-revoked-while-preview-pending-before-390.png` 和 `background-pending-final-c/candidate-revoked-while-preview-pending-after-390.png`。.81 证据在 `background-pending-legacy-c/legacy-revoked-{still-displays-background,after-reload}-390.png`。旧版 A 曾在权限回包前读取计数，B 遇到启动连接错误，C 等待回包并沿用页面的重新打开入口。现有空闲恢复和 503 重试用 `background-pending-resume-b` 回归通过。候选长项目名称会截断，编号在窄屏上保持完整一行。

```sh
export ASTERING_TEST_PROFILE=gate224
flock "$L/heavy.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
  tools/rewrite/project_background.py "$L/background-resume-local" \
  "$L/board/bundles/drive-backdrop-c" --case revocation
for version in legacy candidate; do
  flock "$L/interactive.lock" nice -n15 tools/rewrite/lab run python3 -Bu \
    tools/rewrite/project_background.py "$L/background-pending-local-$version" \
    "$L/board/bundles/backdrop-replay-safe-b" --case pending-revocation --version "$version"
done
```
