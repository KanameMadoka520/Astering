# 独立站点模块的接口验收

2026-12-28，隔离实验 `witness116` 全部 154 个脚本通过。按 [验收规则](../../tools/rewrite/acceptance_groups.py) 复核 92 个脚本的 4,082 条必需观察，覆盖 357 个 SDK 方法。新增 24 个方法的验收要求共 143 条。关闭模块的对照和启用模块的实际操作分别保留。验收对应开发构建 gate116，程序 SHA-256 为 `4799fd44ab928326249c1144ecd4aeb47690be9ae4af42278352be379579bab6`。采集时版本标记为 e3502fc09，工作区有并行开发中的未提交内容。发布前需要在冻结的候选上重跑。

| 方法 | 核验内容 | 证据 |
| --- | --- | --- |
| 001–014 | 授予、撤销、角色保护、用户停用、会话失效、口令与本地邮件、项目交接、邀请管理及失败回滚 | [管理](MANAGEMENT.md) · [实际请求](../../tools/rewrite/management_contract.py) |
| 100 | 端点有效性、使用上限、撤销、竞争领取和注册事务 | [管理](MANAGEMENT.md) · [模块关闭对照](FEATURE-GATES-CHECKS.md) |
| 160、243、290–296 | 项目和任务可见范围、时间查询、计时器互斥、旧版本以及写失败后的数据 | [工时](TIME-CHECKS.md) · [实际请求](../../tools/rewrite/time_contract.py) |

`ASTERING_MODULES=none` 的独立实例对照 .81 的关闭响应。开启后使用 Astering 自身站点角色、用户数据和模块开关。正向测试要求真实的授权、持久化或读取效果。无权限、错误输入和过期条件的断言单列。测试邮件仅到隔离替身。个人站点的实际管理员名单要在切换前另行核对，开发脚本不得提升生产账户。

## 复验

按 [兼容性实验](COMPATIBILITY.md) 配置仅含合成记录的隔离服务和语音语料。新一轮使用独立输出名并指定对应构建。以下命令使用本轮名称。

```sh
tools/rewrite/lab run python3 -B tools/rewrite/observe.py --out witness116
python3 -B tools/rewrite/verify_records.py witness116 --extended --identity --records --access --profiles --lifecycle --retirement --files --notifications --handshake --filters --compass --public --group content --group workspace --group assistant --group work-items --group imports --group modules
python3 -B tools/rewrite/inventory.py
python3 -B tools/rewrite/witness_report.py witness116 --reviewed
```

生成报告时，默认保留采集当时的冻结表。加 `--reviewed` 另写 `reviewed.html`，核对冻结表与当前表每项的编号、方法名、请求方式、路径和原始源码位置，并拒绝本轮没有成功调用的“已验证”条目。报告附两项摘要，用来追溯程序和注释表。该报告已在断网 Chromium 的 1366、390、320 像素视口检查筛选、搜索、展开和页面宽度。

尚余 [12 项服务商调用](PROVIDER-NATIVE.md) 需要正式构建成功路径的独立证据。此表不替代界面逐流程验证、Android 真机验证、性能、备份、迁移或回滚验收。
