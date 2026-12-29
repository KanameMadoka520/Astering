# 阿罗娜首次打开时的页面恢复

最初两份验收日志在进入 `/ai` 后等登录或输入框超时。其中一次截图显示部分页面文件未加载，日志没有失败请求、状态码或浏览器网络错误。此次用相同冻结产物 `arona-version281-final-web` 和 gate290 复现相同页面表现。原两次事故的原因仍未确定。

## 冻结产物对照

| 操作 | Chromium 实测 |
| --- | --- |
| 首次组件脚本断开连接 | 精确的 `Conversations-CEpKYT2n.js` 被 CDP 记录为 `ERR_CONNECTION_RESET`。现有机制第二次取得 200，保留单次文档导航 |
| 首次组件脚本收到 503 | 同一指纹两次请求，503 后恢复 200 |
| 同入口的静态依赖断开连接 | `receipts-4ryrMw5d.js` 只请求一次，进入同一局部错误页。浏览器可以将该模块图中的失败保留到当前文档关闭 |
| 直达页面期间离线，再恢复网络 | 保留当前文档。用户主动按刷新后进入输入框 |
| 工作台打开阿罗娜时离线 | 旧页与站内导航错误留在原位。重试仍可能遇到同一文档中缓存的依赖失败 |
| 从旧站点副本移除当前文档登记的旧脚本 | 临时 Rust 服务真实返回一次 404。原构建产物未更改 |
| 脚本 401 和 403 | 每个 HTTP 状态一次脚本请求，保留局部恢复提示 |
| 同源真实注销后打开阿罗娜 | 旧访问令牌读用户资料为 401。浏览器进入登录页，零阿罗娜组件请求 |
| CSP 禁止首个脚本 | CDP 观察到两次被策略阻止的模块尝试，零脚本 HTTP 请求 |
| 静态脚本返回跨源 302 | 资源计时把状态与跳转遮蔽。原实现两次发起同源脚本 GET，测试命名空间无外部路由 |

`$L/arona-view290-base2.{log,exit}` 与 `$L/arona-view290-safety1.{log,exit}` 均退出 0。首轮 `base1` 把站内导航故障当作直达错误等候，退出 1。修正后分别验证两条用户路径。WebKit 的 `wkbase1` 在这个只有隔离回环的网络中报告 `navigator.onLine=false`，即使可访问私站。它同时未提供 503、401、403 的资源计时状态，不能用该浏览器信号推断 HTTP 错误。

## 恢复行为

页面仍只重试已登记的同源入口脚本或首轮明确报错的同源哈希样式。已观测到的 502、503、504 保留原来的一次恢复。已知授权拒绝、缺失、跳转和 CSP 拒绝结束本次恢复。浏览器隐藏结果时，仅使用一次不带 Cookie、Authorization 或 Referrer 的同源 HEAD，限时 1.5 秒，不取正文，也不跟随重定向。公开、不可变且媒体类型正确的 200 才允许原来的有界模块重试。现有页面与单脚本额度继续适用。

间接依赖的失败不能可靠地用新入口地址消除。局部提示允许主动刷新，也可在同源新标签重开，保留原页。打开新标签只复用当前地址的路径和查询，不传片段或 Referrer。当前标签若有未发消息、编辑或录音，刷新仍由原有保护拦截。登录过期独立回到登录，其他页面的 Service Worker 和权限缓存策略沿用现有逻辑。

## 候选复验

- `$L/arona-view290-candidate1.{log,exit}` 退出 0。Chromium 首次连接断开后按 `GET → HEAD → GET` 恢复，已知 503 按 `GET → GET` 恢复。两种情况仍是一个文档，业务写入为零。真实 404、注入的 401/403 各只有一个 GET。真实注销后没有请求阿罗娜入口。
- `$L/arona-view290-safe4.{log,exit}` 退出 0。真实 CSP 只有一次被阻止的模块尝试，静态 HTTP 请求为零。模拟另一源的私有回环服务只收到浏览器原始 GET。恢复的新请求是本站 HEAD，未跟随跳转。两个独立用例让 HEAD 返回 200 HTML 或私人缓存头，两次都停在局部提示、没有第二个 GET。
- `$L/arona-view290-controller2.{log,exit}` 退出 0。实际控制器下，首入口和间接依赖分别出现一次 503 后恢复 200，各只打开一个文档。`worker1` 的初轮错误来自 Playwright 请求拦截让请求绕过控制器，后续由私有代理在控制器下游注入故障。
- `$L/arona-view290-manual1.{log,exit}` 退出 0。真实账号会话内填写未发文字后，模型配置脚本返回 404。原页拒绝刷新，新标签成功打开模型配置。回到原标签的阿罗娜，草稿文字完全相同，业务写入为零。
- `$L/arona-view290-types1.{log,exit}` 整站类型 0 错误、0 警告。`unit1` 的 5 个加载器单测全过。`existing1` 的 Chromium 日历、启动页、通知、编辑器和附件既有恢复套件全过。
- `$L/arona-view290-wkonline1.{log,exit}` 保留完整 WebKit 对照和退出 1。仅对于标记在线的场景模拟系统在线指示，使用实际 WebKit 模块加载器和真实服务验证 HTTP。单次断线、503、拒绝及注销均符合对应断言。真正断开再恢复网络的场景仍报告离线，并同时影响多个依赖。此环境中主动刷新和新标签均可能重遇失败，Chromium 通过的离线恢复未外推为 WebKit 已恢复。
- `$L/arona-view290-wkconnected2.{log,exit}` 退出 0。WebKit 的脚本断线、脚本 503、样式断线各按 `GET → HEAD → GET` 完成恢复。间接依赖失败保留局部提示。401、403、实际缺失的旧哈希只发原始 GET 和无凭据 HEAD，真实续期 401 直接进入登录页。所有场景都只有一个文档导航，业务写入为零。
- `$L/arona-view290-wksafe2.{log,exit}` 退出 0。WebKit 的真实 CSP 无脚本 HTTP 请求。另一个私有回环服务只收到原始跨源 GET，未发生后续模块请求。HTML 和私人缓存头两个验证失败也保留局部提示，各只有原 GET 和无凭据 HEAD。
- `$L/arona-view290-safe5.{log,exit}` 退出 0。Chromium 改由真实 HTTP 中继返回 302 后，本站和另一私有源各只有一次原始 GET。`safe4` 已覆盖浏览器隐去跳转时仅验证本站 HEAD 的情况。
- `$L/arona-view290-wkdraft2.{log,exit}` 退出 0。在模拟联网指示的 WebKit 中，模型配置入口失败时，键盘触发刷新仍受未发稿保护。新标签经过公开脚本验证后打开配置，且没有 opener 或 Referrer。原标签保留一次文档导航，返回阿罗娜时草稿完全相同，业务写入为零。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
source "$L/pw-env"
export ASTERING_TEST_PROFILE=gate290 ENGINE=chromium
export A3_WEB="$L/arona-view290-web1" ARONA_VIEW_EXPECT=recover
# 构建目录未保留时可用本机已安装的依赖重建。
# (cd web && flock "$L/heavy.lock" nice -n15 pnpm exec vite build --outDir "$A3_WEB")
for suite in all safety worker manual; do
    ARONA_VIEW_CASE="$suite" flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/arona_view_recovery.py
done
```

执行单组时设置 `ARONA_VIEW_CASE`。`all` 包含直达与站内离线、真实缺文件、服务端撤销、403/401 和浏览器单次网络失败。`safety` 增加真实 CSP 与跨源重定向，`worker` 在真实控制器下观测后端静态请求，`manual` 增加同标签未发草稿保护。Playwright 和 Chromium CDP 只记录公开哈希路径、结果及次数。不记录用户、凭据、页面正文、API 参数或响应正文。所有账户和数据均为本地合成。

在这套无外部路由的 Linux 隔离环境可用 `ENGINE=webkit ARONA_VIEW_WEBKIT_ONLINE=1 ARONA_VIEW_CASE=connected` 复跑已联网子集。该开关仅模拟浏览器报告的联网指示，HTTP 状态和脚本执行仍来自实际浏览器、实际 Rust 服务及指定的受控故障。
