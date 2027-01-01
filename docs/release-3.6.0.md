# Astering 3.6.0 · 项目文件与网盘

服务端与网页为 3.6.0，Android 为 3.6.0-aster.85。安装包和校验值见 [GitHub Release](https://github.com/KanameMadoka520/Astering/releases/tag/v3.6.0)。

## 交付一份资料

1. 打开网盘，在「暂存」上传准备交接的资料，或直接把几份文件拖进阿罗娜。
2. 确认聊天里的文件，让阿罗娜附加到指定任务并安排负责人。普通附件默认只向模型提供元信息。可逐项选择本轮是否预览文本。阿罗娜可以按姓名或 `@用户名` 查找通过团队、父项目加入的可指派成员。开启审核后，可以分别核对文件与负责人。
3. 在看板打开「项目文件」。可查看任务的成员可以从这里下载，有写权限的成员还可以在本项目的其他任务复用同一原件。
4. 网盘详情将最初上传位置和现有用途分开显示。任一引用仍存在时，原件都受保护。需要清理时先查「未引用」，再按文件类型缩小范围。暂存区没有到期删除。

顶部导航支持返回、前进和直接打开详情后的上一级。语音控制可直达项目文件、指定文件、按类型筛选的网盘目录、共享笔记及休养生息各栏目。安卓客户端可用系统文件选择器保存附件，首次安装仍由用户填写服务器。

[网盘与项目文件](drive-library.md) · [附件归属](attachment-retention.md) · [语音控制](voice-navigation.md) · [Android](android-client.md)

## 已有站点升级

数据库增加 0018。3.5.x 应先核对 17/17。其他来源参见[升级与恢复](upgrade-3.md)。

1. 保全配置、密钥、数据库、文件树和原版本。在隔离副本验证恢复、迁移及回退。正式切换时排空业务并停止写入，重新取得同一时点的完整备份并验证。
2. 使用新程序检查 `migrate status`、`migrate activity`、`migrate audit`。执行 `migrate up`，确认 18/18 和 `0018_drive_library`，再核对 `migrate audit`、`doctor` 和旧文件下载。任务附件和网盘原件沿用原编号，旧上传的首次来源为未知，不自动暂存。
3. 同步切换新服务和网页。检查就绪状态、登录、权限、附件及后台任务。更新客户端前保存未提交内容。Android 安装包单独在 GitHub 发布。
4. 只在保持停写、未发生新写入且验证可还原时回退。新来源记录或暂存标记会阻止直接降级。已经产生写入时先完整保全新状态，优先使用兼容修复，禁止用旧备份覆盖。

## English

Find a project's task attachments in **Project files**. Readers can download them and writers can reuse the same original in another task within the project. Drive separates the first upload location from active references. Filter by type, mark files as **Temporary** or browse **Unused**. References protect the original from trash and permanent deletion.

Drop files in Arona or select them from Drive. Ask her to attach the files and assign a task. Assignees can be found by name or `@username`, including team and inherited access. Ordinary files share metadata only by default. A text preview requires an explicit selection. Navigate with the new back and forward controls or speak the name of a file, project, shared notebook or Wellness tab. Android build 85 saves through the system picker.

**Upgrade from 3.5.x.** Rehearse on an isolated copy. Stop writes and verify a fresh backup of PostgreSQL, originals, configuration and keys. Check 17/17 and apply migration 0018 with `migrate up`. Verify 18/18, run `migrate audit` and `doctor`, and switch the server and web client together. Legacy origins stay unknown. New origin records or temporary flags block a downgrade. Never overwrite new writes with an earlier backup.
