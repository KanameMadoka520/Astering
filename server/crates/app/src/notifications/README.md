# 通知收件箱、订阅与 Atom

收件箱在分页前限定为当前账号及可读项目，撤销项目授权后立刻隐藏对应通知。账户级通知不依赖项目。无法识别归属的历史通知保持隐藏。单项标记已读或未读会返回事件内容，因此需再次核验该项目权限。全部标记和全部删除覆盖本账户所有通知，不返回受限内容。通知级操作和 Android 后台设备令牌分离。

GET /notifications 的 X-Astering-Unread 响应头表示本账号当前可读的全部未读通知数，适用于任意页码。它与 total 使用同一条 SQL 和同一授权范围，兼容旧版空时间和未填时间。旧服务没有该头时，客户端只展示本页可见的未读数。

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

## 事件、去重与调度

新增任务、描述中的结构化提及、负责人变化、评论和任务软删除在业务事务内持久化事件。接收者来自有效项目权限、最近订阅、任务静音和当前账号状态。评论引用只识别同任务的原作者，明确提及比普通订阅优先。编辑时用事件主题去重。创建评论还会向其他可读成员写入任务未读状态。单次 SQL 按接收者集合写入，不为每位订阅者单独查库。

`audience.sql` 提供授权、订阅和任务快照投影，`persist.sql` 处理用户操作，`due.sql` 处理已到达触发时刻的显式提醒。邮件提醒偏好不会关闭站内收件箱。普通截止日期没有配置显式提醒时，Android 仍根据自己的快照设置显示本地提醒。任务描述全文不随收件箱重复保存。客户端应通过任务 ID 在当前授权下读取详情。

定时扫描默认关闭。启用和撤回方式见 `server/migrations/README.md`。聚合收据与业务通知在同一事务提交，活动调度进程每隔约 10 秒检查新触发的提醒。一个任务在同一分钟只产生一轮收件箱投递。例行提醒按实际日历周期重新投影，排除暂停及已完成的周期。补偿窗口最长 15 分钟，每个事务推进至多一分钟。收据独立于已清空的个人收件箱，按小时清理超过七天的旧收据。

```bash
tools/rewrite/lab run python3 -Bu server/crates/app/src/notifications/events.py
tools/rewrite/lab run python3 -Bu server/crates/app/src/notifications/jobs.py
```

两组脚本各验证 5 项情景，覆盖 .81 读取任务与删除事件、被提及者和普通订阅的去重、评论引用、任务未读、撤权、缺表启动保护、收据故障回滚、并发进程、重启和迁移撤回。这两组仅测试站内投递。

## 邮件和每日汇总

子项目创建、团队新增成员现已在原事务中写入站内事件。邮件渠道在同一事务内捕获编号，消费者重新核验权限、账户、订阅与偏好后再提交给 SMTP。每日逾期汇总独立调度，沿用旧版行为，不再生成一份站内通知。Webhook 投递及 Bark 的开关相互独立。配置与隔离联调见[协作邮件与每日逾期提醒](mail/README.md)。

待继续验收大量同秒提醒压力、长期运行、旧版第三方扩展事件、跨部署时钟漂移、复杂私有项目迁移后的订阅校准及真实接收端。
