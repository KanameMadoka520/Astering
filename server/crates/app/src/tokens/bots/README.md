# 机器人账户与资源

机器人属于创建者，用自己的凭据和项目授权工作。创建者可以从个人设置列出、创建、修改、停用或删除自己的机器人。系统管理员没有代管其他人机器人的额外访问权，访客、机器人和普通 API 令牌不能签发子机器人。机器人没有登录密码、邮箱或浏览器会话。状态 0 表示启用，2 表示停用。停用不销毁令牌，重新启用时未过期且未撤销的令牌可以继续使用。

所有权和状态在写入时加锁核验。PUT 必须提供状态，PATCH 按已有值局部更新。两种写入都不能篡改账号归属、角色或凭据。先按所有权过滤，再做 ETag 校验。单个查询、分页、搜索都只返回当前用户自己的机器人。

删除仅在所有检查通过时提交。旧版机器人仍有项目、私人空间、其他独立资料或唯一团队管理权时保留整个账户，返回 409，暂未接入旧版完整的项目移交与删除流程。可先停用和撤销令牌。在正常删除中解除令牌、成员关系、直接授权、指派、收藏、订阅和通知等个人状态。已有任务、评论、打卡和历史中的作者标识保留。任务仍在引用的文件继续按原任务权限读取。仅在删除事务提交后清理无人使用的原件。

## 复跑与合成数据

```bash
(cd server && CARGO_BUILD_JOBS=2 nice -n 10 cargo build --locked -p astering)
(cd server && CARGO_BUILD_JOBS=2 nice -n 10 cargo test --locked -p astering --lib tokens::bots)
tools/rewrite/lab run python3 -Bu server/crates/app/src/tokens/bots/interop.py
tools/rewrite/lab run python3 -Bu server/crates/app/src/drive/interop.py
tools/rewrite/lab run python3 -Bu server/crates/app/src/tokens/interop.py
```

脚本只在隔离实验网络的 identity 库和临时文件夹运行，核对 .81 双向读写、状态变更、越权与请求体注入、令牌、并发重名、删除失败回滚和引用保留。尚需接入审计事件和旧版复杂资产的全量移交或安全删除，验证跨进程清理中断的恢复。

机器人账号详情返回的 ETag 也可用于 PUT、PATCH 和 DELETE 的 If-Match。服务器先校验所有者并锁定当前行，版本不符时返回 412，不修改机器人或其资源。旧版无条件请求仍可用。
