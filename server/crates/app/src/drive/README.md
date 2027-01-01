# 网盘和任务附件

服务需要 PostgreSQL 迁移 0019。测试须在隔离数据库和独立文件目录或对象存储桶执行，旧 .81 基线需先按用例完成结构升级。网页通过当前登录会话访问，项目文件限定本站登录用户。详见[网盘与项目文件](../../../../../docs/drive-library.md)。

## 客户端对接

SDK 路径都相对 `/api/v2`。以 `file_id` 标记网盘原件，以任务和附件两个 ID 标记任务里的使用关系。后两者只能在对应任务的权限范围内读取。普通成员、团队管理员和系统管理员均不能用自己的令牌打开他人网盘。

| 操作 | 请求与响应 |
| --- | --- |
| 浏览和筛选 | `GET /drive/files` 接受 `file_id`、`page`、`search`、`category`、`trash`、`pinned`、`images`、`temporary`、`orphan`、`origin` 和 `file_type`。文件类型可选 image、video、audio、document、archive、other，先筛选再分页。布尔参数用 true 或 false。每页 60 条，置顶在前，再按文件 ID 倒序。total 是筛选结果总数，categories 和 bytes 始终覆盖原件及回收站。 |
| 餐食 | `GET /drive/files?origin=wellness` 查询保存的餐食图片。通过文件使用位置打开 `/wellness?day=YYYY-MM-DD&entry=编号`。打卡接口的 `photo_file_ids` 仅返回给本人，顺序对应 `photo_ids`，不得当作暂存上传标识提交。 |
| 图片选择器 | `images=true` 按实际保存的图片 MIME 类型筛选，兼容旧版选择器。`file_type=image` 用于分类浏览，可依据扩展名找回缺少类型信息的旧文件。预览和使用前仍由相应接口校验内容。 |
| 早期聊天 | 本人请求列表时可加 `include_legacy=true` 获取独立的 `legacy_chat_count`。点开后用 `GET /drive/legacy-chat` 查阅可见的消息和草稿引用。预览与下载通过原会话接口再次授权、解密并核验内容。旧附件不计入普通网盘分页。 |
| 上传 | `POST /drive/files` 以 FormData 单字段 `file` 提交，返回包含 revision 的 DriveFile。浏览器自动生成 multipart boundary。可选请求头 `X-Astering-Drive-Destination` 支持 drive、temporary、compass。首次来源只作说明，不能凭其获得权限。上传进度宜用 XMLHttpRequest.upload，上传结束到确认之间显示正在保存。 |
| 预览和下载 | `GET /drive/files/{file}/preview` 和 `/download` 使用当前账户的凭据。网盘预览可选 ?size=sm、md、lg 或 xl，默认 100 像素，网格可按 400 像素的 lg 请求。登录账户切换或预览卸载时应中断请求并释放对象 URL。422 及 4038 表示没有可用缩略图，503 及 4037 表示繁忙。预览失败可以显示文件类型和下载入口，不能直接把未知 MIME 的文件嵌进页面。 |
| 修改分类和置顶 | `PATCH /drive/files/{file}` 传 `action: "edit"` 和完整的 name、category、pinned、revision。temporary 可选，省略保留旧值。服务端按原件检查 revision，成功后使用返回的新值。 |
| 引用 | `GET /drive/files/{file}/usages` 返回数组。restricted 为 true 时，展示“仍有你无权查看的引用”，无跳转。移除聊天、正文插图或附件并不会删除网盘原件。 |
| 回收站 | PATCH 传 action 为 trash 或 restore，以及当前 revision。移入回收站前要给用户展示引用。有引用时返回 409 drive_in_use，confirm=true 也不能跳过。历史回收站中已有任务附件保持可读，恢复后才能新增引用。 |
| 永久删除 | 回收站内 PATCH 传 action 为 purge、revision、confirm=true 和完全匹配的 confirm_name。purging=true 仅允许再次确认删除。批量操作须按文件使用独立 revision 和名称，限制并发、分别列出失败项。 |
| 复用 | `POST /drive/files/{file}/attach` 传 task_id 和 revision；`POST /drive/files/{file}/cover` 传 project_id 和 revision。两者分别返回任务附件和项目。成功时原件 revision 也会变化，再次使用前按 file_id 刷新。重复附加到同一任务只保留一个关系。 |
| 任务附件 | `GET /tasks/{task}/attachments` 分页返回 items。POST 使用重复字段 `files`，一次至多 256 个字段，总请求限制为单个上限的 16 倍另加 1 MiB。即使收到 201 也要读取 success 和 errors，单件超限为 4012。 |
| 使用任务附件 | `GET /tasks/{task}/attachments/{attachment}` 直接取文件，附加 `/preview?size=sm` 取预览，可选 sm、md、lg 或 xl。DELETE 原路径返回 204，同步清除该任务的封面及正文、评论本地图片。 |

并发冲突返回 409，查看 problem+json 的 detail。drive_changed 应重新拉取关联文件。drive_confirm 需要明确确认。drive_in_use 应查看使用位置。drive_trashed 禁止复用。drive_chat_unreadable 表示暂时无法可靠核对聊天引用，应稍后重试或请求管理员检查存储。500 drive_purge_retry 表示清理未完成，需要重新读取回收站和最新 revision，然后单独确认重试。避免后台自动重放改写请求。

## 项目附件与个人原件

- `GET /drive/project-files` 只接受有项目读取权限的会话。支持 page、search、file_type、project_id。每页 60 条，按项目和原件聚合。传 project_id 和 file_id 可分页列出该项目内的每个任务位置。下载仍使用对应任务附件地址。
- `POST /drive/project-files/attach` 要求 project_id、file_id、attachment_id、source_task_id 和 task_id。服务端在同一项目写事务中确认来源和目标，沿用同一原件并返回任务附件。不能仅凭 ID 跨项目共享。
- 个人目录返回 origin_kind、可选的 origin_title 和 origin_url、temporary、file_type、in_use。旧上传的 current_areas 按现有权限提供用途提示。受限历史、聊天、星图等引用也会阻止回收。列表徽标只作提示，详细引用和删除使用实时核验。
- 在已迁移的隔离数据库上用 `interop.py` 验证成员下载、撤权、归档、复用和保护。`tools/rewrite/drive_flow.py` 的 library 组覆盖浏览器，`tools/rewrite/drive_scale.py` 覆盖密集附件分页。`tools/rewrite/arona_live.py` 的 task-files 组覆盖聊天交接。

## SDK-085 目录与分页

每次请求都按当前所有者重新鉴权，并在可重复读事务内读取总量、分类和本页元数据。先按分类聚合可见数和字节，再决定从序列首端还是尾端取数。取尾段时仍按置顶优先、编号倒序交付。请求超出末页仍返回正确总量和分类。

.81 客户端默认收到完整分类。新客户端首次请求可带 `X-Astering-Drive-Index: accept`。超过 96 个分类时，响应头会包含按所有者和有序分类全名生成的版本。后续只在持有同一账户版本对应的完整目录时回传该版本。仅当响应头为 `unchanged` 时，才可用本地目录替代响应中的空分类数组。其余情况以返回的新数组为准。切换账户、站点或清空内存后必须重新取完整目录。此优化不缓存整页或跳过权限检查。

隔离验收使用 `tools/rewrite/drive_scale.py` 核对 .81 和 Rust 的 6,137 条记录、12 组排序和筛选、4,016 个分类的续用、改名、撤销及隔离。在这一组合成数据中，末页复用后 JSON 解码体积从 60,984 字节降至 363 字节。另用 `tools/rewrite/storage_scale.py` 对照当前所有者恰好 100,000 及 100,001 条时的首尾、833、834、1,666、1,668 页、置顶、回收站、跨账户文件编号、分类目录和汇总。前两组测试只证明后端接口和条件复用正确，不代表不同浏览器的帧率或生产网络的延迟。其余清理路径与条件见 [个人存储](personal_storage/README.md)。

## 封面与头像

- `GET /info` 返回 max_file_size、task_attachments_enabled 和 enabled_background_providers。上传上限来自 ASTERING_FILES_MAXSIZE。ASTERING_SERVICE_ENABLETASKATTACHMENTS、ASTERING_BACKGROUNDS_ENABLED 和 ASTERING_BACKGROUNDS_PROVIDERS_UPLOAD_ENABLED 默认为 true。
- `PUT /projects/{project}/backgrounds/upload` 用 multipart 的 background 字段。GET 或 DELETE `/projects/{project}/background` 查看或解除背景，删除关系后网盘原件仍保留。项目接口中 background_information 为空代表未设置。上传背景显示 Type 为 upload，旧 Unsplash 图片保留作者字段。新上传同步计算 4×3 BlurHash。
- `PUT /user/settings/avatar` 用 multipart 的 avatar 字段。上传成功后头像来源切换为 upload。登录用户通过 `GET /avatar/{username}?size=64` 读取独立生成的头像，不能直接获取其他用户的原图和网盘文件名。尺寸按 16、32、48、64、128、256、512 和 1024 向上取整，受 ASTERING_SERVICE_MAXAVATARSIZE 限制。未上传或未知账户使用占位图。
- 两条 PUT 可附 X-Vikunja-Image-Mode，original 和 webp 都验证解码并保留实际原件，后者需由客户端先转换。无此请求头时背景按最长边 3840 的 JPEG 保存，头像居中裁成最长边 1024 的 PNG。支持 PNG、JPEG、GIF、WebP、BMP 和 TIFF。拒绝将上传的 SVG 直接用作头像或背景。
- 服务端会读取现有 LDAP 和 OpenID 存储的头像。本地生成首字、普通和机器人纹理，纹理图案与旧版存在视觉差异。LDAP 与 OpenID 额外同步按相应配置执行。
- Gravatar 只用于已选择该头像服务的活跃普通账户。默认禁止出站请求，设置 `ASTERING_AVATAR_NETWORK=1` 后才允许。开启前应确认站点用户知悉个人邮箱的小写 MD5 标识会发送给头像服务。哈希值仍属于可关联个人的标识。请求来自服务端，浏览器仅访问本站。会话与令牌鉴权后才开始读取，图片返回前还会复核访问者与头像来源。
- `avatar.gravatarbaseurl` 默认 `https://www.gravatar.com`，只接受 HTTPS 域名，不接受凭据、查询参数或片段。解析 IP 后禁止回环和私网，禁重定向。内容上限 2 MiB，获取和解码限时 5 秒，使用有界的图片队列重新编码为静态 PNG。服务不可用时使用本地轮廓。浏览器按私有图片重新验证，ETag 不含邮箱或远端地址。响应头 `X-Astering-Gravatar` 显示此站点是否启用该服务。
- `avatar.gravatarexpiration` 默认 3600 秒，接受 0 到 31536000。0 表示不复用已完成的请求。限额为每进程 128 项、8 MiB，按用户、当前邮箱摘要、尺寸区分，最多同时执行四次获取，失败缓存最多五秒。并发请求共用同一次获取。不会把头像写入个人网盘或公用缓存。用 `tools/rewrite/lab run python3 -Bu tools/rewrite/gravatar_http.py` 复查回落行为，`cargo test --locked -p astering --lib drive::gravatar` 在无外部请求的模拟提供商上检查成功路径。
- [Unsplash](unsplash/README.md) 支持按部署开关检索、预览及设置背景。关闭时已有背景可在本地显示，不触发外部回执。

## 一致性和资源管理

- 文件名仅作元数据，物理文件用数据库正整数序列号。私有目录内用排他创建、无跟随链接和 0600 权限，读时核对类型、单硬链接和长度。先完成写入与同步，再提交元数据。上传中途失败会释放临时原件。提交结果不确定或进程崩溃可能留下孤儿文件，迁移时须通过离线清点比对，不能按文件名自动清除。
- 下载先检查权限、资源所属关系和源文件，再处理 ETag。图片为 private, no-cache，Vary 包含 Authorization 和 Cookie。其他文件强制下载且 no-store。预览解码与网络上传分别限制为 2 和 8 个并发，预览缓存最多 24 MiB、256 条。所有锁在流式返回前释放。
- 删除先在事务外核对本账户的加密会话，无法读取时拒绝。再锁原件和网盘记录，在同一事务内重新检查 revision 与引用，包含聊天固定引用、头像、导出、任务、项目封面、历史版本、星图正文和背景。提交 purging 后才允许移除文件，失败保留可重试标记。后续所有新增引用的代码也必须锁定 drive_files 并拒绝 purging。
- 与 .81 一样，`search` 中百分号和下划线沿用 PostgreSQL LIKE 模式。需要匹配字面字符时使用反斜线转义，再交给 URL 编码器处理。支持本地磁盘和显式启用的 S3 兼容存储。项目版本恢复并发、多实例、大文件高压和真实部署侧的 S3 兼容性仍需联测。图像上限为 5000 万像素、单边 65536、解码后 192 MiB 和原件 50 MiB。极端长图和高位深图可能比旧端更早拒绝。旧版无网盘归属的附件在删除最后引用后若磁盘清理失败会写告警，须纳入迁移前孤儿核对。

### 提交中止与原件保护

[批量提交](blob.rs) 在一个数据库事务中先执行一次 `SET CONSTRAINTS ALL IMMEDIATE`。检查阶段仍持有原件的回滚保护，包括批量附件、复制、个人网盘、头像、背景、账号导出、导入和对话图片。整库恢复在发布目标目录前做同一检查。检查失败时回滚本次创建的文件，已存在的文件不参与清理。对象存储只在已取得本次独占上传的 ETag 时，按条件请求清理相同版本。

检查成功后，在首次等待数据库提交结果前同步把原件标记为保留。连接中断无法证明提交失败，保留原件以避免损坏可能已生效的记录。此时、进程崩溃、对象存储无 ETag 或回收失败时仍可能遗留文件。通过只读盘点与业务引用核验后再处理。不能把一次超时视为可以删除或自动重试的依据。

[提交回归](../../../../../tools/rewrite/task_commits.py) 使用一次性临时数据库、独立文件根和本地内部网络的临时 MinIO。只触发合成数据上的延迟约束错误，不发起对外请求。复跑前准备 .81 基线、待测二进制和本地已有的实验镜像。

```bash
tools/rewrite/lab run python3 -Bu tools/rewrite/task_commits.py
```

初版 `bot-owner1` 能复现延迟约束拒绝后仍有孤立原件。修正后，`task-audit1` 在本地和临时对象桶共通过 10 组，含只读和私有项目、评论、成员分派、关系双向回滚、软删除、两份附件一起上传、项目和任务复制、解除附件失败及未授权时无审计输出。该次使用实验室预置的 `LAB_MINIO_IMAGE=local-release/minio:20261215-b2`。网络中断造成提交结果未知的场景仍按保留原则处理，未在生产系统注入故障。

## 复跑与合成数据

在专用实验室已创建名为 identity 的空 .81 数据库后，从仓库根执行下列本机命令。脚本只允许使用实验室内网，创建随机账户、项目和文件，退出时清理临时服务和文件，不携带用户数据。

```sh
export CARGO_BUILD_JOBS=2
(cd server && nice -n 10 cargo build --locked -p astering)
(cd server && nice -n 10 cargo test --locked -p astering --lib drive)
(cd server && nice -n 10 cargo clippy --locked -p astering --no-deps --all-targets -- -D warnings)
tools/rewrite/lab run python3 -Bu server/crates/app/src/drive/interop.py
tools/rewrite/lab run python3 -Bu tools/rewrite/drive_scale.py
tools/rewrite/lab run python3 -Bu tools/rewrite/storage_scale.py
```

可在已有隔离测试的 Python 会话复用合成图片。base 以 /api 结尾，token 仅来自该实验室的临时账户。

```python
import runpy
module = runpy.run_path("server/crates/app/src/drive/interop.py")
call = module["client"](base, token)
item = call("/drive/files", files={"file": ("sample.png", module["png"]())}).json()
```

通过 4 项单元测试和 9 组跨端及文件集成测试，含 6 种图片编码、头像来源与缩放、原图和转码切换、项目背景撤权及封面复用。覆盖 .81 读取新文件列表和任务附件、相同版本并发、上传超限清理、伪装 MIME、两级授权、撤权后条件请求、手工历史与聊天引用、清理富文本、损坏会话、符号链接，以及删除失败的回收站恢复流程。旧服务使用独立文件目录，仅核对其数据库视图，未用作共享文件卷压力测试。

## 删除任务后的附件回收

任务删除、批量附件移除及相关级联操作应收集实际执行 `DELETE FROM task_attachments ... RETURNING file_id` 的文件编号。只有外层事务成功提交后才调用 `crate::drive::reap_attachments(&app, &file_ids).await`。回滚、预览、软删除和被拒绝的请求一律不调用。传入的是删除行的原件编号，不能接受来自请求的任意编号。

回收在独立事务里复核原件、网盘所有者、项目历史、任务、聊天、头像、导出和星图等引用。存活用户的网盘原件会保留。已删除机器人的共享原件保留网盘引用行直至最后一处使用解除，标记正在清理并提交后才尝试移除磁盘文件。失败时该行留给后续重试。没有网盘行的旧上传或访客附件会先提交无引用元数据的移除，再清理磁盘。该分支在异常断电的情形仍需后续孤儿文件盘点。

## 项目背景的并发编辑

读取单个项目和成功变更背景时，响应头 `X-Astering-Background-ETag` 表示当时该项目的背景，未设置背景也有标签。同一事务读取文件编号和预览摘要，使用实例私钥生成不包含明文文件编号的标签。返回头按跨端读取规则单独暴露，未增加跨域授权。项目改名不改变这项标签。

新客户端将完整带引号的值放进 `If-Match`。上传、自网盘选入和移除背景均在确认写权限并锁定项目后再比对。空、弱、通配、多个或过时值统一返回 412 和 `project_background_changed`，不得自动改成无条件写入。请重新读取项目，让用户看到当前背景再决定是否重试。没有请求头的 .81 客户端按旧流程处理。修改不会改变旧版 JSON 结构。

本机合成复跑见 `interop.py::presentation`。已验证无背景、上传、冲突、清除、自网盘设置、原件版本不误递增和撤权后访问。

### 视口内的成组预览

成功读取私人网盘目录后，响应头 `X-Astering-Drive-Previews: 4` 表示支持 `GET /drive/previews?size=sm&ids=1,3,7`。没有这项声明时继续使用单张预览。每次最多四份不同的正文件编号，支持 sm、md、lg。每个响应部分以文件编号为字段名，编码为标准 `multipart/form-data`，只含重新生成的 JPEG 或 PNG。不要根据返回顺序配对。

服务器在同一授权事务中筛选本人的原件，然后在释放数据库锁后串行处理。回收站图片与现有单图逻辑一致，仍允许所有者预览。其他账户、清理已受理或无法生成的图片不返回对应部分。部分可见时仅供本次查看，完整集合才可按登录身份私有缓存并必须重新验证。全部不可访问返回 404，全部没有缩略图返回 422 和 4038。单张原件下载、任务附件授权路径各自独立。
