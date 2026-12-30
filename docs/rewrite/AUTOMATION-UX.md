# 自动化计划的核对与操作

对照 .81 的[计划列表](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/views/Automations.vue)、[编辑器](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/components/ai/AutomationEditor.vue)和[执行规则](../automations.md)复核 3.0 页面。沿用现有生成客户端、个人调度器和审核策略。后端的迁移、并发及重启验收见 [AUTOMATIONS](AUTOMATIONS.md)。

## 查看排期

- 在[编辑器](../../web/src/automations/Editor.svelte)里设置时区和七种规则之一。输入错误时区、未选择每周执行日、选择夏令时跳过的时间或选择已经过去的一次性时间，页面会提示原因。重复出现的当地时间可选择第一或第二次，并核对 UTC 偏移量。
- 编辑时按浏览器时钟与计划时区预估保存后的下一次执行。间隔计划按实际经过的分钟计算。日历计划跳过不存在的日期与时刻，重复小时只取第一次。改变时区会重新估算。保存后的[清单与详情](../../web/src/automations/Automations.svelte)使用服务端返回的 `next_run`。设备时钟或时区数据库有差异时，应以服务端为准。
- 暂停不改写计划选项，不中止当前执行。恢复时不补跑暂停期间的次数。已结束的一次性计划和暂停计划分别提示。手动运行不改变定时排期。

## 核对权限

保留 3.0 的空白计划默认站内提醒，早间概览和每周回顾模板默认只读。模型计划可在场景模板中调整审核策略、可写项目、任务、笔记和星图模块。编辑器与详情共用[工具范围摘要](../../web/src/automations/Scope.svelte)。只读模式下，各模块最多显示只读。写入模式说明审核方式、删除工具和项目边界。限定可写项目也会禁止外部 MCP 写入。选中外部服务后显示调用参数会发往所选服务的提示。

未配置模型或所选共享连接没有自动化授权时，编辑器允许先暂停保存。每次执行仍由服务端核对授权。运行详情用双语固定文案解释模型缺失、授权拒绝、会话数量上限和中断等情况。遇到版本冲突，当前草稿仍留在编辑器中。

## 本机复验

在已准备好的隔离实验室内运行，`L` 指向实验室根目录。[启动器](../../tools/rewrite/automation_ux.py)核对实验室网络与独立构建位置。每个引擎单独建立并回收 PostgreSQL 临时库、空文件目录和回环服务。测试仅使用合成账户。[浏览器脚本](../../web/src/automations/journey.mjs)拒绝跨站请求，不连接真实模型、MCP 或推送服务。

```bash
set -euo pipefail
export ASTERING_LAB_DIR="$L" ASTERING_TEST_PROFILE=gate74
export A3_WEB="$L/automation-ux-web"
(
  cd web
  flock "$L/heavy.lock" nice -n15 pnpm typecheck
  flock "$L/heavy.lock" nice -n15 pnpm test --maxWorkers=1
  flock "$L/heavy.lock" nice -n15 node_modules/.bin/vite build --outDir "$A3_WEB"
)
for engine in chromium firefox webkit; do
  (
    if [[ "$engine" != chromium && -f "$L/pw-env" ]]; then source "$L/pw-env"; fi
    export GIO_USE_PROXY_RESOLVER=dummy GSETTINGS_BACKEND=memory
    tools/rewrite/lab run flock "$L/heavy.lock" nice -n15 \
      python3 -Bu tools/rewrite/automation_ux.py "$engine"
  ) 2>&1 | tee "$L/automation-ux-$(date +%s)-$engine.log"
done
```

### 浏览器核对项

- 视口为中文 1440 × 900、英文星辰主题 320 × 640 和中文 390 × 844。桌面验证进入通知设置并回到计划列表。三档视口均检查主要区域横向溢出、意外错误响应和页面异常。
- 浏览器时区设为伦敦。纽约春季不存在的时刻不能提交，秋季重复的时刻可选择后一次。切换为上海时区，每周一、四 16:30 提醒，比较编辑预估时间和服务端保存后的下次时间。用键盘暂停，核对焦点和空排期，改成 16:45 后恢复。
- 手动运行提醒，在服务端受理后丢弃首次响应。再次点击后核对两次使用相同请求编号、只有一条收据、下次时间未变。重载后查历史。用另一请求更新版本，确认旧版本保存返回 409，编辑器保留本地草稿。先取消删除，再确认删除并验证计划已不存在。
- 第二个合成账户尝试读取或运行第一个账户的计划，服务端返回 404。模型模板从只读切到无人值守、允许删除和笔记读写，验证限定项目时必须选择项目。缺少模型连接时以暂停状态保存，手动运行返回 `MODEL_NOT_CONFIGURED` 记录，没有创建会话。

本轮未配置真实模型、外部服务或设备推送。未触发会话数量上限后的存储入口，也未在实体手机或辅助阅读设备上操作。定时唤醒、进程重启和已授权模型的后台执行属于独立调度器验收。

## 2026-12-27 本机结果

在 `gate74` 隔离库中，修改前的 Chromium 用例确认暂停后仍显示“下次执行 —”，`automation-ux-base-chromium.exit` 为 1。修改后检查暂停文案及不存在下次时间。最终功能复验使用独立的 `automation-ux.lock` 串行运行，原先两个等待共享锁的命令已撤回，退出码 143，未执行测试。

以下证据位于实验室根目录，表内名称均以 `automation-ux-` 开头，分别保存 `.log` 和 `.exit` 文件。浏览器日志首行给出截图目录。

| 证据 | 结果 | 退出码 |
| --- | --- | --- |
| `delivery-format`、`final-check` | 自动化目录格式通过，前端类型检查 0 错误、0 警告 | 0 |
| `trial-unit`、`final-unit` | 自动化 10 项通过。完整前端 99 个测试文件、1,135 项全部通过 | 0 |
| `final-build` | 独立 Vite 构建成功，现有 Three.js 文件 541.79 kB 触发体积提示 | 0 |
| `final-webkit`、`final-firefox`、`final-chromium` | 各自通过三档视口全部操作 | 0 |
| `evidence` | 核对 72 张 PNG 的名称和尺寸，每个引擎 24 张 | 0 |
