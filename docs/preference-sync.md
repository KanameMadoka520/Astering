# 偏好云同步

同一台 Astering 服务器上的同一账号，自动在网页、手机浏览器和 Android 客户端之间同步已保存的偏好。数据保存在所连接的站点。系统不会把设置另存到第三方云盘。

## 换设备后怎么用

1. 点击 **模型与共享**，在 **模型与语音** 页面分别保存文字模型和语音连接，选好默认连接。使用他人的共享连接时，选择自己收到的授权即可。
2. 打开阿罗娜，点击输入框附近的场景按钮，进入 **场景与偏好**。保存常用场景，选择 **设为默认**。模板明确指定的模型优先，选择「跟随阿罗娜默认连接」时则使用账号默认连接。
3. 在另一台设备登录同一站点、同一账号。打开新对话，检查场景名和模型名。要保留当前输入或只在本轮尝试其他模型，可以继续使用临时选择。
4. 在 **个人设置 → 常规与偏好 → 偏好云同步** 查看上次检查时间。点击 **立即同步** 可以重新读取已保存的设置。正在编辑的表单仍需点击保存。

已撤销的共享连接不会自动替换为另一个可用服务。账号的默认模板只决定新对话如何开始。重新打开历史对话时，若无法确认原有写入范围，页面会先限制工具。核对提示，再选择需要的场景即可。切换模板不会改变项目本身的访问权限。

## 同步范围

| 类别 | 跟随账号的设置 | 保持在当前设备或当前会话 |
| --- | --- | --- |
| 账号和界面 | 语言、主题、时区、侧栏、工作台视图、引导进度 | 系统浅深色、屏幕尺寸、悬浮窗位置与大小 |
| 任务和项目 | 项目视图选择、看板布局与密度、卡片显示项、列表分组、表格列、排序、甘特图缩放、日历和近期任务显示选项 | 明确打开的页面地址、临时搜索和筛选文字、未提交的编辑 |
| 阿罗娜 | 已保存的连接、默认角色与模板、工具范围、执行记录的显示偏好 | 未发送的消息、当前对话临时授权、当前设备的自动播报 |
| 语音控制、听写和笔记 | 识别方式、语音控制的核对与停顿选项、记住的识别连接、指令理解模板选择、笔记录音的偏好 | 系统授权、自动打开麦克风、将未说完的语音内容发给模型的许可、离线模型文件 |
| 网盘和星图 | 网格与列表、书库布局、阅读字体和字号 | 当前选择的文件、未保存的文章草稿 |

在另一台设备使用语音控制时，已选的外部意图模型作为建议显示。确认后，该设备才能向它发送指令。模型或请求目标已变更时需重新选择。正在录制的音频不会因另一台设备修改偏好而自动转发给其他服务。使用某个设备的离线模型时，仍需在那台设备上安装模型。

## 更新、冲突和断网

- 账号自己的不同设备可以分别修改不同选项。展示类偏好只提交有变动的字段。两次直接设置同一项时，以服务器最后收到的有效更改为准。双端同时编辑个人设置时，页面保留本机未保存的字段。遇到冲突，可选择重置到云端值或核对后保存。
- 模型连接和模板使用各自的版本检查。编辑期间收到新版本时，根据提示核对草稿。其他设备收到的是更新提醒，具体内容由登录后的设备重新读取。
- 断网时，本页尚未发出的展示偏好会暂存在当前页面。请保持页面打开，恢复网络后再离开。若提交后未收到结果，使用「重试同步」确认重新提交。切换账号或关闭页面不会把待提交内容转交给另一个账号。
- 首次访问相关模块时，会尝试导入旧浏览器中归属明确的偏好。服务器在同一账号的写入锁下只补空缺，既有设置优先。看板等按视图记忆的偏好限制保留数量。浏览器内的旧搜索历史、临时授权和原始草稿不会随迁移上传。

## 开发和验证

- [浏览器同步层](../web/src/core/cloudPreferences.ts) 按已登录会话管理队列，合并常规设置的局部修改。展示偏好使用 `frontend_settings.astering_cloud_v1`。账号语言、主题和原有业务配置保留原字段及授权边界。
- [常规设置](../server/crates/identity/src/profile/preferences.rs) 的 `PATCH /api/v2/user/settings/general` 支持合并补丁。仅初次导入使用 `X-Astering-Preferences-Seed: 1`。导入允许填入空缺的语言、配色与本版偏好，不允许修改其他账号字段。
- [WebSocket 协议](../server/crates/app/src/realtime/README.md) 在原连接上按账号发送更新提示。页面重新可见、重连或手动刷新时重新读取。连接不可用时，活跃页面定期复查。通用偏好不承载模型密钥、令牌、录音或聊天内容。
- 在隔离实验环境准备 `ASTERING_LAB_DIR`、`A3_WEB`（含 Vite manifest 的网页构建目录），分别指定两个新的证据目录。使用 `tools/rewrite/lab run python3 -B tools/rewrite/user_preferences.py` 与 `tools/rewrite/lab run python3 -B tools/rewrite/arona_cloud.py`。前者读取 `PREFS_EVIDENCE`，后者读取 `ARONA_EVIDENCE`。两者都支持 `--binary` 和 `ENGINE`。测试使用临时数据库、独立浏览器和隔离模型。

## English

Sign in to the same Astering instance and account on each device. Open **Models & sharing** and save your connections on the **Models & speech** page, then choose **Set as default** in Arona’s **Scenarios and preferences**. A new chat uses the selected model and the permissions of that account. Reopening an older conversation may require selecting the scenario again before allowing changes. Revoked connections require a new selection.

Use **Settings → General → Preference sync** to check for changes. Save editable forms first. Your appearance, board, calendar, reading, model and voice preferences follow the account. Device permissions, local model downloads, automatic listening and playback, temporary tool grants and drafts remain local. Confirm an external voice interpretation model on each device.

Keep the tab open while offline changes are pending. If a save was not confirmed, inspect the latest settings before retrying. Another device’s edits do not replace an unsaved form.
