# 导航、输入法与设备回退

## 双版复验

`tools/rewrite/browser_apps.py shell pw156 dual-shell156e-<engine> <engine> --version both` 在 `tools/rewrite/lab run` 内对照 .81 和 gate138。每套应用都从隔离参考库临时克隆，通过真登录、建项目与八个任务后再打开工作台。三份退出记录为 `dual-shell156e-{chromium,webkit,firefox}.exit`。各引擎都核对文档导航数、页面异常、外部 HTTP 请求和业务写入。证据只使用合成任务。

- E044。在 1366 宽度用键盘切换两次侧栏，按客户端平台发送 Control 或 Meta 与 E。旧版默认展开，3.0 保持默认图标栏，展开后重新进入仍显示项目。项目索引 GET 遇到 500 时列出明确错误，候选点击重试会读回原项目，网关正文不会直接显示。375 × 667 打开导航，键盘进入近期，焦点落在页面正文。同文档切换一次，任务和项目均无写入。候选另测 Escape 收起和 aria-expanded。WebKit 初次脚本点到工作台中间的真实任务，后改为先聚焦侧栏按钮，避免把任务页面当成工作台。
- E051。在 Chromium 412 × 915 触摸视口用 CDP 逐字发 229 键事件和 `imeSetComposition`，候选在组合期间再按 Enter 不能进入任务。四项匹配结果仍可点触第二项。按实际结果标题与建单 ID 绑定核对打开的详情，未假设两端默认排序一样。不包含真机输入法和键盘遮挡。
- E043。三个引擎均测试浏览器返回 zh-Hans-CN、账号使用英文。候选再测试浏览器首选语言缺失、两种语言属性均抛出异常。登录后的导航正常显示英文。新版首屏中英文本直接随组件提供，旧版动态翻译包故障在当前架构中没有相同请求。设备回退的顺序与无法访问偏好的分支另见 `web/src/shell/prefs.test.ts`。

故障复现留在 `dual-shell156a` 至 `dual-shell156d` 的独立目录。核对截图时在引擎目录下按 legacy 或 candidate 区分，文件 `navigation.png`、`ime.png` 和 `catalog-error.png` 分别对应上述操作。

## 登录到主导航的品牌一致性

`dual-brand164b-chromium` 以 1440 和 320 宽、中英文分别从匿名页面输入隔离库的测试账号并登录。核对安装清单名称、仓库地址、移动菜单停稳位置、标记与副标题未裁切，检查表单及登录后入口。两版各四组均通过。新版还验证仓库链接会另开标签页、不访问 opener。未连接 GitHub。

旧版在首轮连续启动四个全新浏览器资料时，第四次登录遇到正式的每分钟限流，HTTP 429。复测时在两组之间保留 61 秒的完整窗口。测试没有修改后端的访问限制。旧版无账号列表凭据时的 403 和新版无刷新凭据时的 401 在日志中单列，不代表表单登录结果。旧候选 pw163 还复现了登录页缺少仓库链接，修复后复用关于页的来源标记，移动端在导航抽屉中显示副标题。

```sh
tools/rewrite/lab run python3 -Bu tools/rewrite/browser_apps.py brand pw164 dual-brand164b-chromium chromium --version both
```
