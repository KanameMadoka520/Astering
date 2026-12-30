# 星图

服务端保持 .81 的五张星图表和网盘原件，迁移 0013 为受限条目新增独立可见名单表。所有路径以 /api/v2 开头。

## 权限和记录

| 资源 | 读取 | 修改 |
| --- | --- | --- |
| 个人空间 | 仅本人 | 仅本人 |
| 团队空间 | 当前成员，创建者离队即失去访问权 | 团队管理员创建和改设置，普通成员可写文章 |
| 文章、回收站和历史 | 按当前空间权限及条目可见范围 | 有访问权限的成员可编辑、归档、置顶、移入回收站或恢复，永久删除仅限个人空间所有者或能访问条目的团队管理员 |
| 空间图片 | 按当前空间权限检查背景、可访问条目及历史的图片，可预览自己网盘的可用草稿 | 可复用整个空间可见或同一条目已引用的图片，或挂载本人网盘可用且实际可解码的原件 |

全局管理员、项目共享、公开团队目录都不能单独授权访问。查询采用同一份可重复读快照，权限检查先于条件请求。编辑前先校验角色，清理文本并检查新增图片，然后重新验证 SID、锁定团队成员、空间和文章、校验版本，按文件编号顺序锁定新挂载的原件。图像解码与客户端上传不占用写事务。保存过程中任何一步失败均回滚元数据、历史和挂载关系。

## 客户端对接

- `/compass/spaces` 支持 GET 和 POST。team_id 省略或为零是个人空间。主题可用 aurora、solar、nebula、ink。`/compass/spaces/{space}` 支持 GET、PUT 和 PATCH。不能通过更新转换归属或团队。设置 background_file_id 为零解除背景。
- `/compass/spaces/{space}/entries` 支持 GET 和 POST。列表只投影元数据，默认查询 active。可传 kind、category、tag、pinned、q、state、sort、page、per_page。state=all 仍排除回收站。`/compass/spaces/{space}/topics` 汇总活动及归档文章的分类与标签。
- `/compass/spaces/{space}/audience-options` 按 kind=members 或 kind=groups 分页返回当前团队可选成员或同属其他团队。可用 q 搜索或用逗号分隔的 ids 回查选择。
- 团队条目的 `audience` 接受 `{member_ids, team_ids}` 或 null。作者或能访问文章的团队管理员可用网页登录后变更。两个数组均为空时仅作者可见，null 恢复整个空间可见，旧客户端更新时省略字段会保留已有设置。非管理者可读取 `restricted` 状态。
- `/compass/entries/{entry}` 支持 GET、PUT、PATCH 和 DELETE。写入带 revision，过期返回 409 和 20101，客户端保留本地草稿。PATCH 支持对象合并和常用 JSON Patch 操作。无实质更改不增加版本。永久删除要求先移到 trashed，再发送 DELETE 并带 ?revision=N。普通成员无权永久删除。
- `/compass/entries/{entry}/revisions` 仅返回版本目录。`/revisions/{revision}` 取完整快照，历史权限始终按当前成员资格和可见范围重算。在历史版本路径后加 /restore 并 POST expected_revision 恢复正文、标题等字段，保留目前的回收站或归档状态、置顶选择和可见范围。
- 署名在响应中只读。条目使用 `created_by_id` 标识原作者，修订用 `updated_by_id` 标识保存账号。账号资料在当前空间可见时返回 `created_by` 或 `updated_by`，其中只有账号编号、显示名和账号名。新版本还保存 `actions`、`source` 和历史恢复的 `restored_from_revision`。这些字段随对应修订提交，旧修订仅返回已有可信记录。
- 富文本图片保存为带 data-compass-image 的 img 标签。只能填正整数文件编号，单篇不超过 100 个不同编号。仅允许 PNG、JPEG、WebP 和 GIF。正文中 src、事件属性和不在白名单的标记会被移除，正文上限为 2 MiB。通过 `/compass/spaces/{space}/images/{file}` 按权限读取。图片使用 private, no-cache，Vary 包含 Authorization 和 Cookie。离开空间后即使提供正确 ETag 也不能读取。
- 从当前正文里移除图片仍保留历史引用。仅永久删除文章或移除空间背景后才检查是否能解除最后一个挂载。原件归上传者网盘所有，其他成员不会因获得图片访问权而获得上传者网盘的权限。

## 复跑与合成数据

在隔离实验室准备好 .81 的 identity 库后，从仓库根执行。

```sh
export CARGO_BUILD_JOBS=2
(cd server && nice -n 10 cargo build --locked -p astering)
(cd server && nice -n 10 cargo test --locked -p astering --lib compass)
(cd server && nice -n 10 cargo clippy --locked -p astering --no-deps --all-targets -- -D warnings)
tools/rewrite/lab run python3 -Bu server/crates/app/src/compass/interop.py
tools/rewrite/lab run python3 -Bu server/crates/app/src/drive/interop.py
tools/rewrite/lab run python3 -Bu tools/rewrite/compass_audience.py
```

3 项单元测试、6 组星图集成场景和 9 组网盘回归测试通过。隔离 .81 和 Rust 服务共用一份合成数据库。检查了新旧双向读写、版本恢复、并发修改、个人和团队隔离、成员撤权后条件请求、图片校验、使用位置脱敏、历史和回收站阻止删除，以及解除最后引用。文件服务各自只使用临时目录，未做真实用户文件迁移或跨进程共享卷压力测试。

待补齐独立 API Token、阿罗娜工具授权、所有 Huma Patch 媒体类型、高压与真实客户端实测。清理富文本使用 Rust 的 HTML5 解析器，旧版特殊嵌套和链接可能产生不同的规范化结果。下载响应使用通用文件名，保护网盘原名。添加新的图片挂载会先完整解码，极端长图和高位深图可能较旧端更早拒绝。
