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
