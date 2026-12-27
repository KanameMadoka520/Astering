# 已安装网页与缓存升级

生产构建在根目录发布可直接安装的网页清单、经典服务工作线程、主屏幕和通知图标。Android 原生程序和普通浏览器仍可以在没有服务工作线程时操作在线网页。部署时保持 `/sw.js`、`/manifest.webmanifest`、`/web-version.json` 和入口 HTML 可重新确认版本。站点根路径是当前支持的安装范围。

- [构建](../../web/worker/build.ts)根据 Vite 实际产物生成静态资源白名单，结合版本、工作线程代码、含内容指纹的文件名生成缓存分组。同版本重新编译但资产改变时也能区分。安装过程中不批量下载。图标来自当前 Astering 源码。主屏提供工作台、项目、未来 7 天、未来 30 天和团队入口。原版快捷地址 `/tasks/by/week` 与 `/tasks/by/month` 仍然可用。
- [注册](../../web/src/instruments/worker.ts)在生产页面加载后启用 [updateViaCache](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register) 的 none 模式。常规后台检查不强制刷新标签页。用户确认更新且当前没有未保存操作时才请求 [skipWaiting](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/skipWaiting) 并重载当前页。保留 .81 消息查询和控制器交接。版本提示仍只采用网络上的公开网页版本文件。
- [静态缓存](../../web/worker/sw.ts)只接受名单内、无查询参数、格式正确的同源公开不可变文件，不处理导航、API、携带授权头或 Range 的请求。服务端必须返回正确媒体类型、200 且未重定向。写入失败继续使用网络响应。激活时仅清除相同应用作用域的旧缓存和原 Workbox 缓存。服务端限制一年有效期的资源在 `/assets/` 下，图标及工作线程每次重新验证。无网络时不能靠本缓存打开私人数据。
- 旧标签页仍可能按旧文件名加载延迟模块。切换时须提供对应资产的只读保留期，直到旧页面退出。不得将旧入口、配置、接口响应、源码映射或用户文件放入该目录。旧版回滚后需要同样处理新标签页尚未加载的资源。实际 CDN 与反代头、真机添加至主屏、系统通知点击仍需验证。

## 可复跑检查

在独立实验室中指定 `A3_WEB` 为构建目录，`ASTERING_TEST_PROFILE` 为已编译候选目录，`ASTERING_LAB_DIR` 为实验室路径。浏览器测试禁止拦截请求，旧脚本来自内部隔离的 .81 镜像，旧和新服务工作线程运行在同一临时本机源。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/installation_http.py
ENGINE=webkit tools/rewrite/lab run python3 -Bu tools/rewrite/installation_http.py
```

2026-12-27 pwa4 的 worker 类型检查、Svelte 检查和构建通过。路由单测 5 项通过。首次实际 HTTP 检查 pwr1 和 pwr2 发现 `icon-maskable.png` 恰好满足八字符后缀条件，错误获得一年缓存。限制目录并补充回归后，observed39 的 pwr3-chromium、pwr3-webkit 两组通过。

1. 真实 Rust 路由验证图标尺寸和文件内容、媒体类型、五个快捷地址、条件请求 304、API 和网页版本不缓存。
2. Chromium、WebKit 在旧版已控制的页面中升级，显式确认前不替换，无预取、无自动重载、不同作用域的缓存仍在，回退到原脚本成功。授权、查询、重定向、错误 MIME、私人响应、局部内容均没有进入 Cache Storage。Chromium 还在清空普通 HTTP 缓存后断网验证公开资源命中、私人请求失败。
3. 登录合成账户，在 Chromium 1366 和触屏 390，WebKit 触屏 320 访问两条旧快捷地址。核对地址、实际选中的时间段、任务 API、横向溢出和后续看板内容。每次会话观测到一个当前静态缓存，含 30 项已访问构建资源。

## 保留正在使用的旧页面

`tools/rewrite/lab run python3 -Bu tools/rewrite/bridge_assets.py` 只接受内部实验室的 .81 镜像、锁定的工作线程摘要和 Vite 构建目录。在实验室私有随机目录输出文件清单及两代公开资源，并逐一核对 SHA-256。只取 .81 清单里的 437 个脚本和样式及它们引用的 7 个字体和图像，再从原目录纳入旧版 PDF 字体与品牌头像。其他文件仅取新构建的内容指纹资源。重复路径必须字节完全相同。同名冲突、符号链接、类型不匹配和缺失文件使构建失败。禁止对不完整目录部署静态服务。bridge3 有 644 份文件、32,798,294 字节，其中阿罗娜头像两套应用共用一份。字体按需读取，浏览器不会在启动时下载这份目录。

切换前只读挂载本次验收核实过的静态目录。将 [bridge_locations.conf](../../tools/rewrite/bridge_locations.conf) 纳入独立站点的 server 上下文，修改对应挂载路径。只服务 `/assets/` 和两个指定的公开文件。校验表置于资源目录外，不由网站提供。主入口、版本文件、API 和服务工作线程仍由当前应用提供。实际反代若已有同路径、缓存或安全响应头规则需要先合并审查，避免重复 location 或覆盖上级安全头。切换期间保持反代可用。应用反代位置的 [bridge_unavailable.conf](../../tools/rewrite/bridge_unavailable.conf) 关闭自动重试并通过命名位置在上游离线时返回不可缓存的 503。页面可以延后重试读取。写入发生在断开之前时，必须先根据业务记录核查结果。不要重放未确认的写入。窗口结束后依据旧版请求及回退需要清理过期文件，保留回滚包与授权说明。

`tools/rewrite/lab run python3 -Bu tools/rewrite/browser_cutover.py` 绑定固定回环端口 13456，需独占。cut8 WebKit 与 cut9 Chromium 使用同一合成库、同一文件目录和两个先后打开的浏览器标签。等待数据读取结束，停止 .81 后启动 Rust，在旧看板添加任务再进入日历，7 个按需脚本请求成功。打开新版看板读回，停止 Rust，再启动 .81，在仍打开的 Svelte 看板新建另一张卡，再进入日历，3 个脚本请求成功。旧页面重新打开后两个标题均可见，SQL 核查每个标题和栏目各有一条。两次空窗都复核 GET 和 POST 返回预期 503、Retry-After 与 no-store，避免浏览器把 HTML 当成数据。每次只有一个写入服务。

首次 WebKit 重现了停止整个代理时旧工作线程接收网络错误，随后改为保持边缘代理常驻。后续测试还发现仅等待 networkidle 有可能在登录或建卡后的延迟读取完成前提前导航，造成取消。调整为逐个等待请求完成并设置有界静默窗口。最终用例仍对任何断开的请求、资源非成功或页面未处理错误判失败。真实在途长连接、上传、外部 API 与后台调度仍需独立排空验收。

## 同时打开旧版与新版

- `web/src/core/accountChanges.ts` 仅在登录、换号或退出时发布随机标记，授权仍由后端负责。新网页不保存旧令牌，不广播用户 ID，也不写入可登录凭据。登录操作、刷新和设备列表变更与 .81 共用浏览器的登录锁。在排队期间换号会取消旧请求，回到被冻结的网页会核对标记和 .81 登录状态。跨标签退出先销毁旧会话与查询缓存，编辑器的离开确认不会阻止退出。用户在当前页主动退出仍先确认未保存内容。
- cut12-chromium、cut12-webkit、cut13-chromium、cut13-webkit 使用 observed40 与 pwa7，分别从旧版和新版真实菜单退出。四次在退回 Go 服务后验证两个工作区均回到登录、旧任务与日历不可见、旧版登录令牌已移除、两次先前写入均能回读。复跑 browser_cutover.py 时设 `SIGN_OUT=legacy` 选择旧版菜单，未设置时选新版。
- tabs14–16 在 Firefox 390、WebKit 320、Chromium 1366 主设备禁用 BroadcastChannel，HTTPS 两标签页使用存储事件同步。浏览器内忘记账号、再次切回、全退出后刷新及第二设备继续访问均通过。tabs10 与 tabs12 有第二设备最后看板等待 10.5 秒超时，tabs12 刷新和用户请求均返回 200。保留失败记录，未据此认定原因。增加去除参数、正文、凭据的诊断后，tabs17–20 同条件 Chromium 连续四次通过。scope7 对 core 55 个用例及 Svelte 类型检查通过。
