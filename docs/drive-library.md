# 网盘与项目文件

第一次使用时，可以先把一份资料放进「暂存」。等任务确定后，在网盘里选中它，点「交给阿罗娜」，确认文件并交代任务。收到成功回执后，到项目文件检查团队能看到的内容。

## 找到原件

| 我要做什么 | 入口和结果 |
| --- | --- |
| 找出最初从哪儿上传 | 在「全部文件」看来源，点开文件看详情。如果最初从任务或项目背景上传，当前仍有权限时可以回到对应位置。 |
| 找出谁在使用它 | 详情列出现有使用位置。点任务链接会定位具体附件。已失去访问权的位置只提示仍受保护。 |
| 找一餐的图片 | 在「上传来源」选「休养生息」，也可从打卡点击「在网盘查看」。文件使用位置能定位原打卡。 |
| 找早期的聊天图片 | 有旧加密附件的账号可以在「全部文件」或筛选阿罗娜对话来源时打开「早期聊天图片」。可预览、下载和返回原会话。 |
| 找出可以清理的文件 | 在「未引用」按图片、视频、音频、文档、压缩包或其他文件筛选。服务器在分页前检查引用。 |
| 留待稍后处理 | 上传时勾选「加入暂存区」，也可以单选或批量整理。暂存是自己的标记，可与置顶、分类并用。文件不会过期，取消暂存仍保留原件。 |
| 找出某项目中的全部文件 | 点击看板的文件夹图标，或在网盘的「项目文件」选择项目。点开使用位置可查看同一文件在哪些任务中出现。 |

最初来源只记录一次。原任务的名称和链接按当前权限读取。旧版本没有记录首次来源时，界面会标为未知，有权限的现有用途会单独显示。分类依据文件类型和后缀，只供浏览筛选。

餐食图片进入网盘后，好友的打卡权限只允许在打卡中看图。删除打卡或换图会解除对应的引用。普通附件、头像、项目和餐食文件都要解除全部使用关系后才能回收。未提交的餐食草稿在独立暂存区，过期后自动清理。

早期加密图片保留原会话的存储方式。文件列表只在你打开窗口时加载。聊天草稿和可见消息可以提供预览或下载入口。只在内部上下文出现的图片不会公开。删除原会话或移除唯一草稿之前，请先下载需要长期保留的旧图。这些附件的空间在「存储空间」单独统计。

## 和同事共享

1. 把资料作为任务附件上传，或从个人网盘选取原件。同一任务重复附加同一个原件只保留一条关系。
2. 能读这个任务的成员可以在任务或项目文件中下载。读取权限随项目授权变化，下载时重新检查。项目文件不会公开个人分类、置顶、原会话、其他项目和个人网盘入口。
3. 有写权限的成员可点「附加到任务」，在同一项目里搜索任务名称或 `#编号`。从目标任务的附件区也能选择「复用项目文件」。项目归档后停止新增复用。
4. 同一原件在一个项目内合并展示，多个任务共享同一份字节。若要让另一个项目也得到文件，请由原件所有者明确附加到新项目的任务。重新从设备上传一份同名文件可能产生另一份原件。

## 让阿罗娜转交资料

- 从网盘选取一至十六个文件交给阿罗娜，或直接把本地文件拖入聊天。确认后进入草稿，发送前仍可检查、移除或补充说明。
- 例如「将这两个压缩包附加到‘春季交付’项目的‘打包验收’任务，指派给周老师。」可用工具按会话的读写范围、成员资格和审核设置运行。阿罗娜可以按姓名或用户名查找这项任务可指派的成员，包括通过团队或上级项目加入的成员。重名时可以直接给出 `@用户名`。指派不会改变项目权限。只读成员可以领取指派、查看和下载资料，若需要勾选完成，请另行授予编辑权限。
- 附加文件和指派负责人各有一份回执。启用操作审核时，可以分别核对文件清单与负责人。仅第一项成功时，文件已经可供任务成员下载，再单独指派即可。
- 压缩包、PDF、Office 文档等普通文件只向模型提供名称、类型、大小和会话内的标识。阿罗娜能转交这些文件，不会解压或推断里面的内容。图片沿用视觉模型能力。UTF-8 文本和 JSON 可按文件主动选择本轮预览，最多 64,000 字节。文件名也可能含敏感信息，发送前请核对。
- 删除会话只解除聊天引用。已附加到任务的文件继续按任务权限提供。操作与审批细节见[对话工具](external-mcp-and-chat-images.md)。

## 清理和解除引用

文件正在使用时，详情会列出可前往的位置。先在对应任务解除附件，或者从头像、背景、星图等位置更换原件。只移除正文里的插图会保留任务附件。项目历史、会话或受限位置仍需原件时，回收和永久删除都会被阻止。文件所有者也不能绕过其他人的权限。

「未引用」表示未发现现有使用位置，暂存和置顶仍可能有用，请自行核对。移入回收站后仍然占用空间，可恢复。真的要清除时，需再次确认文件名。无法可靠核对引用时，服务器会保留文件。详见[附件归属与保留](attachment-retention.md)。

## 语音与返回

试试「打开暂存区」「查看未引用的文件」「打开我的网盘未被引用的压缩包」「打开当前项目的文件」。从项目跳到文件再打开任务后，可以通过顶部的返回和前进按钮快速切换。语音导航不会自动发出聊天消息或修改文件。更多示例见[语音控制](voice-navigation.md)。

## English

Choose **Upload source → Wellness** to find every saved meal photo. Images stay in your personal Drive when you remove them from an entry. Delete unused files through Trash. Journal access never grants access to the owner's Drive. **Earlier chat images** opens a separate private list of attachments still stored in encrypted messages or drafts. Download any you want to keep before removing their last conversation or draft.

**Drive** records where a new original was uploaded and lists its current uses separately. Older uploads have an unknown origin. **Temporary** is a private label with no expiration. Use **Unused** with a file type to locate originals with no references. A protected reference blocks trash and purge even when its title is private.

**Project files** groups task attachments by project and original. Readers download through the task. Writers can attach an existing file to another task in that same project without copying the bytes. A separate local upload can create a new original. Access to an attachment never grants access to the owner's Drive or chat.

Select files in Drive and choose **Send to Arona**, or drop them into a chat. Review the draft, then ask Arona to attach the files and assign the task. Arona can look up eligible assignees by username or name, including members with access through teams and parent projects. Assignments preserve current permissions. Check the attachment and assignment results separately. Ordinary files share metadata only. An explicit selection can include up to 64,000 bytes of UTF-8 text or JSON for that turn. Images use existing vision support. Deleting the conversation leaves task attachments in place.

## 设计参考

项目文件沿用 [Jira 的项目附件汇总方式](https://support.atlassian.com/jira-software-cloud/docs/view-all-attachments-in-a-business-project/)，将不同任务中的文件放在一个入口。权限设计参考 [Confluence 的文件管理](https://support.atlassian.com/confluence-cloud/docs/manage-uploaded-files/)，将阅读、下载和管理权分开。Astering 的个人原件、同项目复用和历史引用保护遵循上文规则。
