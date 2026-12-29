# 网盘图库的多选与原图查看

2026-12-27 在 gate70、独立临时库和对应文件目录中验证。每个引擎各自上传 12 张合成 WebP，包括 1440 × 880 横图、720 × 1280 竖图、长中文文件名、分类和置顶项。浏览器测试直接访问本机候选服务提供的生产构建。

## 交互变化

- [图库](../../web/src/drive/Browser.svelte)在小屏把全选和计数放在一行，下面等宽排列置顶、取消置顶、设置分类和移入回收站。桌面保持一行。选中项在网格、列表中显示同样的实色对勾，读屏软件能获知计数变化。单页选择时省去重复页脚，翻页入口、加载提示和提交提示仍然保留。
- [长按选择](../../web/src/drive/hold.ts)仅用于独立网盘。在文件上停留 460 毫秒进入多选并选中这一项。移动超过 9 个 CSS 像素、提前松开或收到取消事件会停止计时。长按松开时抑制同一次触摸生成的点击。普通点击、键盘和附件选择器仍按各自的原有方式操作。
- [文件详情](../../web/src/drive/Inspector.svelte)展示缩略图和“查看原图”入口。点开后才通过生成 SDK 的授权下载接口读取原件。弹窗展示完整画面、文件名、实际像素和文件大小。点图片可按落点切到原始尺寸，再次点击适应窗口。可滚动查看放大后的区域。下载按钮复用这次读取的字节。关闭按钮或 Escape 返回详情。
- [原图查看器](../../web/src/drive/Original.svelte)使用临时对象 URL。关闭或会话停止时中止读取并释放 URL，不把原件放入缩略图缓存、公共缓存或浏览器持久存储。请求失败后由用户决定是否重试，解码失败仍可返回详情下载。下载响应可能为通用二进制类型，展示前[核对](../../web/src/drive/original.ts)文件大小、记录的 MIME 与二进制签名。仅对 PNG、JPEG、WebP、GIF、BMP 提供此入口。其余格式沿用原有下载流程。

## 实测

下表列出 Chromium 单页选择两项时的文件区可见高度。单位为 CSS 像素，工具栏按钮测量值四舍五入。改动前 320 和 390 宽的第一行挤入两个操作，另外两个换到下一行。改动后四个操作在同一行，触控目标高度均为 46。

| 视口 | 改动前 | 改动后 | 批量操作 |
| --- | ---: | ---: | --- |
| 320 × 640 | 298 | 336 | 每项 75 × 46 |
| 390 × 844 | 502 | 540 | 每项约 93 × 46 |
| 1366 × 800 | 515 | 553 | 与全选和计数在同一行 |

[浏览器脚本](../../web/src/drive/gallery-journey.mjs)在 Chromium、WebKit、Firefox 中逐一验证上述中文视口以及 320 × 640 的英文星辰主题。每组核对网格、多选、列表、详情、横图、原始尺寸和竖图。另在 Chromium 390 宽时记录一次失败状态。85 张截图对应的文档、工具栏、按钮卡片、弹窗外框和结果区均未出现横向溢出。原始尺寸下的图片区域允许滚动。

- 三个引擎都核对选择计数从 2 变为 12、清空后为 0、重新选择后切换视图仍保留两项，英文与中文详情底部按钮处在同一行。打开详情未请求原件。查看横图后只有一次下载接口请求，切换尺寸没有新增请求。关闭后先前的对象 URL 无法再次读取。
- Chromium 另发触摸事件，滑动后停留不会误选，长按后松开仅选中一项。通过浏览器实际下载并逐字节比对 4 次。模拟一次 503 后手动重试成功。延迟原图请求时关闭窗口，回执到达后仍停留在详情。
- [单测](../../web/src/drive/gallery.test.ts)覆盖图片类型、签名不符和残缺数据、缩放落点、短按、滚动、键盘和第二触点。网盘共 29 项通过。前端类型检查为 0 错误、0 警告。

本次测量针对单页图库和模拟触摸环境。没有涵盖实体 Android、超大图片解码峰值、所有动图或长时间连续查看。多页、附件复用和回收站约束见[网盘专项说明](DRIVE.md)。后续在多页网盘复现了长按末行时操作栏遮挡和误触，修复细节与前后实测见[大目录触摸与传输实测](DRIVE-DENSE.md)。

## 本机复验

在[隔离实验环境](IDENTITY.md#本机复跑)内，从仓库根执行。准备本机 Playwright 运行库和候选程序，设置 `ASTERING_LAB_DIR` 和 `ASTERING_TEST_PROFILE`。如需使用本机 WebKit 启动器，可设置 `BROWSER_PATH`。合成图片由 Chromium 统一编码，其他两个引擎也需能启动 Chromium。每轮新建库、文件目录及证据目录。

```bash
export ASTERING_TEST_PROFILE=gate70
mkdir -p "$ASTERING_LAB_DIR/drive-ux"
export UX="$(basename "$(mktemp -d "$ASTERING_LAB_DIR/drive-ux/build-XXXXXXXX")")"
(
    cd web
    pnpm typecheck
    pnpm exec vitest run src/drive
    pnpm exec vite build --outDir "$ASTERING_LAB_DIR/drive-ux/$UX"
)
for ENGINE in chromium webkit firefox; do
    export ENGINE
    PYTHONPATH=tools/rewrite tools/rewrite/lab run python3 -Bu - <<'PY'
import os, json, tempfile, subprocess
from pathlib import Path
from restore import verify_lab, ROOT, database, restore, dump, new
verify_lab()
os.umask(0o077)
out=Path(os.environ['ASTERING_LAB_DIR'])/'drive-ux'
web=out/os.environ["UX"]
engine=os.environ['ENGINE']
with tempfile.TemporaryDirectory() as work, database("a") as db:
    root=Path(work)
    files=root/'files'
    files.mkdir()
    d=root/'dump'
    restore(db,d,dump('reference',d))
    with new(db,files,web_root=web) as api:
        folder=Path(tempfile.mkdtemp(dir=out,prefix=web.name+'-'+engine+'-'))
        print('Evidence',folder.name,flush=True)
        args=dict(base=api.removesuffix('/api'),password=os.environ['LAB_LOGIN'],
                  folder=str(folder),engine=engine)
        env={k:v for k,v in os.environ.items() if not k.startswith(('LAB_','ASTERING_', 'DATABASE_'))}
        subprocess.run(['node','src/drive/gallery-journey.mjs'],cwd=ROOT/'web',env=env,
                       input=json.dumps(args),text=True,check=True,timeout=185)
PY
done
```

## English summary

The mobile toolbar separates selection counts from four equal-width actions. A long touch selects one eligible item. Scrolling cancels it. The original viewer loads an authorized raster file on demand, toggles between fit and actual pixels, reuses the bytes for download and releases the temporary URL on close.

The three browser engines covered Chinese layouts at 320, 390 and 1366 pixels plus English at 320 pixels. The single-page selection area gained 38 CSS pixels in Chromium. Tests also checked a failed request, manual retry, closing during a delayed response and downloaded bytes. Device testing and peak memory use for very large images remain open.

## 批量审阅与取消

用键盘打开批量移入回收站时，确认按钮初始不可用。取消和 Esc 都应恢复到发起审阅的原按钮，同时保留勾选。如果列表正在刷新，等按钮重新可用后再恢复。用户已转向搜索框、打开详情、切换账号或另开文件选择器时不接管焦点。

WPE WebKit 320 像素原版可复现焦点掉到正文，下一次 Tab 跳到全站首项。相同操作修复后回到原按钮。Chromium 三标签换号验证了旧账号待确认操作关闭，切回后无勾选和永久删除确认值。隔离材料保存在 `sol-web344/RESULTS.md`。主线在 `drive_flow.py pw344b <目录> <浏览器> batchfields --version candidate` 补测了两种取消路径、操作后文件内容和并发版本冲突，Chromium 及 WebKit 1440、390 像素均通过，记录见 `drive-344b-{ch,wk}.log`。
