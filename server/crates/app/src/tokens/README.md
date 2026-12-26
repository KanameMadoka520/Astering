# API 令牌与访客续期

## 授权边界

凭据管理端点仅接受真人 SID。创建者可管理自己的令牌及自己名下的机器人令牌，不能借用户 ID 管理其他账户或接管其机器人。明文只在创建时返回一次，列表不选取摘要或盐。旧 .81 令牌继续走索引匹配。较早的 PBKDF2 记录由 ring 按既有格式核验，在凭据仍未变更时写入兼容的新索引并重新查询。阻塞核验不持有数据库连接，受并行预算及单次候选上限约束。

`scopes.rs` 的显式表同时服务权限发现、创建校验和授权。请求使用 Axum 匹配后的 v2 路由模板和 HTTP 方法做精确匹配。PUT 的同一路径 PATCH 可沿用 update，两个任务列表共享 read_all。重复及逗号分隔的 expand 会逐项检查。评论和任务中的反应只在另有读取授权时附加。读取项目数据在同一快照核验真实权限，写入时先锁令牌持有人和令牌，锁定项目后再检查过期和 ACL。机器人沿用自身项目授权，不会从所有者继承。停用机器人或所有者都会停止访问。

项目链接、账号会话、API 令牌为独立凭据。访客 POST /user/token 续期前锁定并重新校验分享 ID、哈希、有效期和当前权限，不能获得刷新 Cookie。真人账号走浏览器刷新流程，API 令牌不参与访客续期。

## 复跑与合成数据

```bash
(cd server && CARGO_BUILD_JOBS=2 nice -n 10 cargo build --locked -p astering)
(cd server && CARGO_BUILD_JOBS=2 nice -n 10 cargo test --locked -p astering-identity --lib api_keys)
(cd server && CARGO_BUILD_JOBS=2 nice -n 10 cargo test --locked -p astering --lib tokens::scopes)
tools/rewrite/lab run python3 -Bu server/crates/app/src/tokens/interop.py
tools/rewrite/lab run python3 -Bu server/crates/app/src/tokens/task_interop.py
```

仅在仓库隔离实验网络的 identity 库运行。首个脚本的六组检查使用临时用户、机器人及程序生成的旧格式样本。覆盖两端签发互读、跨用户拒绝、权限与 HTTP 方法匹配、嵌套信息、账号停用、过期与删除、访客续期降权。请勿在日志或仓库记录密钥或分享 URL。

### 任务系列补充检查

第二个脚本在两个临时服务间互发受限令牌，覆盖 `task_scopes.rs` 的 20 项授权、24 条路由。四组检查分别验证权限发现及令牌受限、个人标签和任务标签归属、双端任务关系与任务及评论反应、打卡修订和复制隔离及未读状态。所有者撤销后原令牌立即失效。仅获日常任务查看授权的令牌不能打卡、查看历史或调整安排，评论反应写权限也不自动赋予读取权限。任务标记已读只清除令牌主体的记录。

合成实验使用两个用户、一对同项目任务及一个隔离项目。客户端预期 HTTP 状态会区分没有操作范围的 401 与有范围但缺业务权限的 403。测试输出只打印分组结果。

## 待补范围

当前 /routes 仅返回已通过显式授权接入的 v2 项目、任务、附件、评论、看板、指派、日历、打卡、标签、关系和反应等范围。部分 .81 发现记录仍使用 v1 代表路径，这里返回实际 v2 模板。已有其他授权在表外不会生效，列表保留其原始权限。尚未覆盖所有旧 API、CalDAV、MCP、审计事件及到期邮件，不能据此切换现网。每增加范围须同时验证权限发现、发放、实际请求、关联扩展、跨用户拒绝和撤销。
