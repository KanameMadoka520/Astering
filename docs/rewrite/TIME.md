# 工时追踪

.81 中 `pkg/routes/api/v2/time_entries.go` 每次按授权核验，`pkg/license/license.go` 对未授权站点返回关闭。Web 层的 `/time-tracking` 在 `/info.enabled_pro_features` 明确列出 `time_tracking` 并且本人登录时才挂载。默认隐藏侧栏计时、任务入口、个人设置的默认起点。未授权深链只展示未开放，不读取工时。不能依靠本地配置、URL 或任务字段启用服务端授权。当前候选实例未授权。

- 依据服务器当前账户和成员权限列出工时，任务和项目互斥。支持编辑自己记录、搜索备注、按项目、任务、成员和起止日期筛选。URL 兼容 from、to、task、project 和 user。日期范围按开始时刻匹配，首日含、末日不含。时区和夏令时校验复用日程控件。
- “补上到现在的工时”取本页本人最近一次结束的时间，再退回当天个人默认起点。活动计时开始时提示是否停止已有的计时器。结束、删除要求确认，编辑与删除前复读记录并比较。请求失败不自动重发写入。非当前账号的记录不开放写操作。
- 页面合计明确只汇总本页。活动计时按系统时间差显示，隐藏页面不更新秒数。计时、筛选、日期输入和编辑分别按需加载。

## 验收

```bash
cd web
flock "$L/web.lock" nice -n15 pnpm exec vitest run src/time --maxWorkers=1
ASTERING_LAB_DIR="$L" TIME_EVIDENCE="$L/board/time" \
  flock "$L/heavy.lock" nice -n15 ../tools/rewrite/lab run python3 -B ../tools/rewrite/preview.py \
  node --input-type=module < ../tools/rewrite/time/test.mjs
```

2026-12-27 本机 Chromium 桌面 1366 与窄屏 320 通过，`$L/board/time-10-replay.log` 和 `$L/board/time10/` 共 10 张截图。真实候选环境验证了未授权时没有计时请求。另一个隔离浏览器上下文使用**纯前端合成契约**，所有工时请求均由测试脚本拦截并在内存回应，未向服务器上传工时。核对新建、修改、删除、只读他人记录、筛选和开始停止。九项单测涵盖授权变化、跨时区与重复时刻、用户隔离、默认值、格式、筛选和计时。未测试已授权 Rust 真实数据库操作和多设备竞争。停止接口仅按当前用户定位计时器，提交前复读与执行间存在短暂并发窗口，需要服务端支持条件停止才能关闭。
