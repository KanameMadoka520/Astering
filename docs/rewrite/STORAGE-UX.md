# 个人存储清单的选择与阅读

本页记录 [个人存储空间](STORAGE.md) 的界面回归。清理预览、引用保护、确认凭证和释放字节仍由[现有服务端契约](../../server/crates/app/src/drive/personal_storage/README.md)约束。

## 两个可复现的问题

1. 在文件清单勾选一项，再切换到会话。旧界面仍显示“预览清理”，而切换分类时也可能把看不见的文件带入下一批。原因是分类入口和普通翻页都传递页码。现在只有翻页能保留选择，切换清单、从占用明细跳转、重置筛选都会清空选择。测试还会实际上传 26 个合成文件，在两页各选一项，返回第一页复核第一项，再重置筛选。
2. 在 320 × 640 视口勾选靠近底部的会话。操作栏出现后，Chromium 量到复选框只剩约 50% 可见。现在选中后等待页面排版完成，必要时将该行滚进可见区域。测试核对复选框完全可见，也核对按 Escape 后焦点回到“预览清理”，关闭完成页后回到当前清单入口。

## 信息与触控

- 小屏保留总量、清点时间、回收站占用、安全说明和搜索。展开“占用明细”可看各类占比，点击可清理分类会切到对应清单。文件类型与范围在小屏默认收起，有范围限制时保持可见。桌面和普通字号的平板并排显示仪表与明细。
- 占比沿用仪表的计算及显示规则，分母为已清点用量。没有已测用量时显示“—”。清点不完整时清单数量显示下限，单项尚未核实会在行内提醒。读取失败不显示为零条。
- 进度分母保留确认时的可执行数量，预览阶段排除的数量另列。提前停止会显示未执行项数。释放量只统计服务端已确认的字节。

## 2026-12-27 验证记录

使用 gate74 和同一份独立 Web 构建。以下文件均在本机实验目录，截图仅含合成数据。

- `storage-ux-base-regression-chromium.log` 和 `storage-ux-trial-viewport-chromium.log` 分别记录了跨清单残留选择和勾选框可见比例 0.5008。320 × 640 中文截图里，改动前搜索框从约 617 像素处开始，改动后从约 452 像素处开始。首屏能看到搜索框、页内选择和第一项的文件名与勾选框。
- `storage-ux-final-check.log` 记录 0 个错误、0 个警告。`storage-ux-final-unit.log` 中 99 个文件、1,131 项测试通过。独立生产构建与改动文件的 Prettier 检查均通过。Vite 对三维模块给出大于 500 kB 的提示。
- WebKit 首次加载回环页面时出现内部错误，见 `storage-ux-final-webkit.log`。去掉额外的 GIO 模块目录，使用本机 `pw-env` 默认配置后继续验证，验证用构建和断言均未调整。
- `storage-ux-final-chromium.log`、`storage-ux-final-firefox.log`、`storage-ux-final-native-webkit.log` 均通过。每个引擎检验 320 × 640、390 × 844、768 × 915、900 × 845、1366 × 720、2048 × 1070 六种尺寸，另在 320 × 640 检查英文星辰主题、减少动态效果和 200% 根字号。每个引擎各 59 次截图检查，所检测的仪表、清单、按钮、对话框和操作栏未见横向溢出。三项混合清理显示预览时保留一项，执行时因新增引用再保留一项，一项成功移入回收站，释放 0 字节。再次确认永久删除后释放 5 字节，重新查询仍有两个引用中的文件。

手机触控由 Playwright 模拟，放大字号通过修改根字号实现。未在实体手机或读屏软件中复测，未另外制造批次提前停止、磁盘故障和跨账户竞争。

## 在隔离实验室复跑

使用已准备好的内部实验室和 Playwright 依赖。每个引擎由 [storage_browser.py](../../tools/rewrite/storage_browser.py) 单独创建临时数据库、文件目录和回环服务。[浏览器脚本](../../tools/rewrite/storage/test.mjs) 只允许预览本轮指定的合成对象。指定构建时启动器读取 `board/bundles` 下面的名称，须将独立构建复制到新的目录再传参。

```bash
set -euo pipefail
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate74
export A3_WEB="$L/storage-ux-web"
(
  cd web
  nice -n15 pnpm typecheck
  nice -n15 pnpm test --maxWorkers=1
  nice -n15 node_modules/.bin/vite build --outDir "$A3_WEB"
)
variant="storage-ux-$(date +%s)"
test ! -e "$L/board/bundles/$variant"
cp -a "$A3_WEB" "$L/board/bundles/$variant"
for engine in chromium firefox webkit; do
  (
    if [[ "$engine" != chromium && -f "$L/pw-env" ]]; then source "$L/pw-env"; fi
    tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 \
      python3 -Bu tools/rewrite/storage_browser.py "$engine" "$variant"
  ) 2>&1 | tee "$L/$variant-$engine.log"
done
```
