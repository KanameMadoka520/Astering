# 个人设置和认证浏览器对照

测试对象为 .81 的生产构建与 3.0 候选。每次恢复同一个合成快照到独立临时库，再启动本机回环服务和隔离的浏览器上下文。找回密码与邮箱变更通过本地 SMTP 接收实际发送的邮件。截图使用合成图片和地址，凭证、动态码和二维码只留在当前测试进程中。

## 浏览器差异

- 头像上传默认保留所选原件，其中可能包含 EXIF 和拍摄位置等元数据。裁剪与转换为 WebP 可独立选择。文件选择器显示当前动作与所选文件，保留原生文件控件和键盘焦点。顶栏在保存后更新当前会话头像，请求 64 像素档。默认头像与加载失败显示首字母，访客沿用独立的共享顶栏，截图脱敏显示匿名符号。脱敏或切换账号会释放先前头像的对象地址。
- 新地址确认前继续显示当前邮箱。确认邮件在另一个标签页处理后，返回设置会重新读取当前账号，保留正在编辑的地址草稿并移除过时的待确认提示。重发到达冷却限制时，页面提示等待一分钟。
- 直接打开不带凭证的 `/password-reset` 会回到 `/login`。显式提供的畸形凭证显示无效链接状态，有效凭证仍由原有流程消费并从可见地址移除。
- 两步验证的原生输入格式改为正确的六位数字。此前 Svelte 将输入的量词 `{6}` 当作模板表达式，浏览器据此阻断启用和关闭动作。五位输入由表单阻止，错误六位码提交后被服务拒绝，正确动态码可完成启用与关闭。

## 复验方式

`tools/rewrite/account_flow.py` 支持 `avatar`、`email`、`password`、`recovery`、`general` 和 `factor`，每个场景均可指定一个版本。浏览器测试代码位于 [account-flow.mjs](../../web/tests/account-flow.mjs)。

```bash
ASTERING_TEST_PROFILE=gate116 tools/rewrite/lab run python3 -Bu tools/rewrite/account_flow.py account-flow-i account-flow-local chromium avatar
```

日志与按版本归档的合成截图在 `$ASTERING_LAB_DIR`。同名 `.exit` 记录退出码。实验主机创建旧版容器时偶发 `ERR_NETWORK_CHANGED`。只有没有凭证的只读页面导航会因此重试。

| 对照项 | 浏览器场景与证据 | 范围 |
| --- | --- | --- |
| W010、W011 / E149 | `account-flow-recovery-a` 记录修复前 3.0 的空路径差异。`account-flow-recovery-e` 双版验证真实邮件链接重置、拒绝重复凭证及旧会话撤销。3.0 另验证清除地址中的凭证和畸形链接状态 | 本机 SMTP 只接收合成域名 |
| W021 / E152 | `account-flow-avatar-before-b` 复现候选默认裁剪。`account-flow-avatar-j` 双版验证原件字节、显式裁剪生成的 WebP、同页顶栏更新。候选另验证访客、截图脱敏、头像读取 503 和切换账号。`account-flow-avatar-firefox-j` 与 `account-flow-avatar-webkit-j` 通过原件、WebP 与顶栏显示复验 | 503 由浏览器测试注入。WebKit 的原件字节通过下载网盘原件核实。外部头像服务与实体 Android WebView 未接入 |
| W027 / E159 | `account-flow-email-b` 复现候选确认成功后原设置页仍显示旧地址。`account-flow-email-e` 双版验证错误密码、待确认旧地址、重发冷却、取消和新地址确认 | 候选通过真实服务重新读取，Chromium 由测试触发前台事件。旧版刷新页面后核对当前地址 |
| W028 / E043、E152、E174 | `account-flow-general-d` 双版验证名称、周首日、星辰主题、语言以及保留另一会话并发写入的偏好 | 项目背景与实体手机未包含在本场景 |
| W029 / E161 | `account-flow-password-b` 双版实测错误当前密码、两台会话凭证失效、旧密码拒绝及新密码登录，另一账号仍可访问 | 两个独立浏览器会话和合成口令 |
| W030 / E170 | `account-flow-factor-before-pattern` 记录候选 DOM 中的错误输入格式。`account-flow-factor-f` 双版走完真实表单绑定、错误六位码、正确动态码、重新登录与关闭，候选还验证五位码不能提交、离开页后重新进入不显示密钥或二维码 | 用现有 TOTP 库模拟独立认证器，实体扫码未实测 |

`account-flow-build-i.exit` 与 `account-flow-types-i.exit` 均为 0。Svelte 类型检查为 0 错误、0 警告，入口、路由和个人设置的 53 项单测通过。
