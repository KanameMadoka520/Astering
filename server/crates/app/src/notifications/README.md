# 通知收件箱、订阅与 Atom

收件箱在分页前限定为当前账号及可读项目，撤销项目授权后立刻隐藏对应通知。账户级通知不依赖项目。无法识别归属的历史通知保持隐藏。单项标记已读或未读会返回事件内容，因此需再次核验该项目权限。全部标记和全部删除覆盖本账户所有通知，不返回受限内容。通知级操作和 Android 后台设备令牌分离。

订阅按具体任务、所在项目、上级项目逐层查找，遇到最近一条记录即停止。对继承订阅取消时只记本层静音，重新订阅可解除静音。任务创建与批量指派用集合查询添加适用的隐式订阅，不覆盖已有任务静音。项目列表只需一次批量查询。失去项目权限后允许清理本人的旧订阅行，不能再为该资源写入订阅或静音。

Atom 阅读器使用 HTTP Basic，用户名为令牌所有者，密码位置只接受具备 feeds/access 权限的 API 令牌。浏览器 Cookie、账户密码、分享链接和机器人不可用。订阅地址为 /api/v2/notifications.atom。保留 .81 已发布的条目 ID，最近 50 条中仅输出具备标题的类型。读取不标记已读。提供简体中文和英文标题，其他语言暂回退英文。

## 复跑与合成数据

```bash
(cd server && CARGO_BUILD_JOBS=2 nice -n 10 cargo build --locked -p astering)
(cd server && CARGO_BUILD_JOBS=2 nice -n 10 cargo test --locked -p astering --lib notifications)
tools/rewrite/lab run python3 -Bu server/crates/app/src/notifications/interop.py
tools/rewrite/lab run python3 -Bu server/crates/app/src/tokens/interop.py
tools/rewrite/lab run python3 -Bu server/crates/app/src/client_notifications/interop.py
```

仅在仓库隔离实验网络的 identity 库运行。5 组互操作涵盖 .81 读写、订阅继承和并发、账号限制、失权、按授权分页、已读同步、API 令牌、Atom 旧版条目对照和 XML 转义。令牌与 Android 快照各有 6 组回归检查。

剩余差异包括部分旧通知缺失字段的默认值补齐、Atom 的其他语言与旧挂载点、复杂大负载和终端验证。这里的读取与标记检查未涵盖真实外部投递。
