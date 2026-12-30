# 笔记协作与星图署名

[English](#english) · [实时听写](voice-notes.md) · [星图权限](compass-data.md) · [升级与恢复](upgrade-3.md)

## 让同事加入一篇笔记

1. 在「笔记」中新建或打开一篇笔记。标题下方会显示「仅自己可见」或你在这篇笔记里的角色。
2. 点「共享」，输入对方在本站的完整用户名。显示名可能重复，请按用户名核对。初次授权默认选「查看者」。
3. 如果需要一起写或一起听写，改选「编辑者」，点「授权」。在「有权访问的人」清单中可以随时改级或移除。
4. 对方可以在「笔记 → 共享给我」打开文档。复制链接只方便定位，打开链接仍需登录并已有权限。

**先确认原始转录也适合分享。** 授权覆盖当前正文、所有已经保存的原始分段和之后新增的内容。只想让对方看到整理后的会议纪要时，请把纪要复制到一篇新笔记再共享。

| 这篇笔记里的操作 | 所有者 | 编辑者 | 查看者 |
| --- | :---: | :---: | :---: |
| 阅读正文和已保存分段 | ✓ | ✓ | ✓ |
| 查看成员和协作记录 | 全部 | 本次加入起 | 本次加入起 |
| 修改标题、正文和文档置顶状态 | ✓ | ✓ | — |
| 用自己的语音连接听写或手动录入 | ✓ | ✓ | — |
| 使用自己的阿罗娜整理并写入正文 | ✓ | ✓ | — |
| 添加、改级或移除成员 | ✓ | — | — |
| 自行退出 | — | ✓ | ✓ |
| 永久删除整篇及其转录 | ✓ | — | — |

每篇笔记最多容纳所有者和 49 位协作者。所有者的账号保有文档。管理员身份、同一个项目、同一个团队、同一个星图空间都不会自动授予笔记权限。属于多个人的模型连接需要在模型设置中另行授权。

## 同时写作和断线

- 共享笔记在标题下方显示角色、成员数及在线活动。光标的颜色与协作者标记对应。成员在另一处编辑时，正文会增量更新。撤销针对本地输入。
- 改动有重叠时会暂停自动保存并保留本地内容。点「比较版本」，先把需要保留的部分复制出来。使用服务器版本会放弃本地修改。选择保留草稿时请核对差异，合并后再点「保存」。
- 掉线时请让标签页保持打开。联网后会核对最后一次保存是否已成功，再同步后续改动。离线草稿和未确认字幕都依赖当前标签页。长时间没有恢复时先复制需要保留的文字。
- 「协作记录」按时间倒序展示操作人、来源、改动摘要与授权变化。相邻的连续输入可以展开。为了控制存储，系统只长期保存短摘要，不能用记录恢复任意一次完整正文。
- 升级为编辑者或降为查看者会保留本次加入以来的记录。退出或移除后不能再读取文档。重新加入会建立新的历史起点。撤权不能收回成员先前自行复制或导出的内容。

## 分别使用各自的听写和阿罗娜

在「转录 · 听写」点当前语音连接或「录音选项」。每位编辑者可以选择自己的连接、时区和是否直接追加到正文。已连接的语音服务只接收由你发起的识别请求。使用在线识别时，请先确认参与者同意录音和所选服务的数据处理方式。

已保存分段会显示录入人和录音时间。署名指启动听写或上传转录的账号，不能据此辨别录音中每句话是谁说的。整理进度和未写入正文的预览由各自账号管理。启用「笔记与协作」工具后，阿罗娜仍受发起人在该篇文档的角色限制。工具不能邀请其他人，只有文档所有者可以在允许删除时删除整篇。

## 在星图中查找作者

打开条目，在标题旁可查看原始作者、最后编辑人、时间和可见范围。从「版本历史」查看每次可用修订的保存人、新版记录的动作、调用来源和恢复的修订编号。历史版本不会推断未曾记录的来源。即使作者离开空间，修订归属仍保留，资料展示以当前允许访问的范围为准。

## English

Open a note, choose **Share**, enter the exact username and grant **Viewer** or **Editor**. Recipients can find it under **With me**. A link does not grant access. Sharing includes existing and future text and every saved transcript. To share only a summary, put it in a new note first.

Viewers can read. Editors can also change the text and pin state, dictate with their own speech connection, and add segments. Only the owner can grant or remove access and delete the whole document. Up to 49 collaborators can join the owner. Activity is visible from the current invitation onward. Rejoining starts a new history window. Arona follows the initiating account’s document role. Private model choices and organization drafts stay with that account.

Keep the tab open if offline. The editor merges independent edits and keeps your draft for comparison if changes conflict. Copy any text you need before using the server version. Activity shows concise excerpts and contributors. Full document snapshots are not stored for each keystroke. A transcript byline identifies the submitting account, not the person speaking.

Compass shows the author, last editor and audience near the title. Revision history includes the actor and, when recorded, the action, its source and the revision restored.
