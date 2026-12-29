# OpenID 和 LDAP 头像停机验收

隔离测试使用真实 Rust 进程、独立 PostgreSQL 副本和本轮创建的内网目录。各组通过实际登录取得会话，再用同一会话核对重启后公开的头像来源和图片。OpenID 使用固定测试域、临时证书和签名令牌。LDAP 使用运行在隔离网的临时 OpenLDAP、明确指定的信任根和合成图片属性。夹具无公开端口，保留的日志只有状态、时序、文件号和摘要。

| 用例 | 发出 SIGTERM 时的同步点 | 重启后断言 |
| --- | --- | --- |
| `openid` | 首个已登录账户的头像 GET 已到达 TLS 夹具，回执尚未发送。第二个账户已登录，头像仍在同一队列等待。 | 两个账户各有一份已提交的个人头像。原会话能读取 PNG，无缺少元数据的原件、重复下载或重启重放。 |
| `ldap` | 登录已成功并可读取账户。本地 PNG 已暂存，独立连接在 PostgreSQL 证实写入文件元数据的事务正停在测试触发器上。 | 头像记录、网盘归属与停机前暂存的同一文件号吻合。没有仍阻塞的发布事务或孤立原件，原会话能读取 PNG。 |
| `openid-initials` | 在替换头像的 TLS 下载实际挂起时，账户通过设置 API 选择了首字母。释放图片后等同队列的第二个账户完成，然后停机。 | 原账户返回同一份首字母 SVG，原个人头像文件保留，不生成迟到的替换文件。第二个账户正常得到图片。 |

前两组等到监听端口拒绝新连接，再保留约 450 毫秒，观测进程是否仍在等待，之后才释放 TLS 响应或数据库锁。第三组使用独立账户作为队列屏障，可以区分「迟到更新被挡住」与「由于进程过早停止，迟到更新未被执行」。验证过程没有重新登录来补发头像。OpenID 下载、相同账户和版本检查、LDAP 登录提交后排队及头像元数据事务可查看相应实现。[OpenID 下载](../../server/crates/app/src/openid/images.rs) · [LDAP 受理](../../server/crates/identity/src/ldap/account.rs) · [头像发布](../../server/crates/app/src/drive/directory_avatar.rs)

## 实测

| 用例 | `gate286` 基线 | `gate287` 有序停机 |
| --- | --- | --- |
| OpenID | 回执释放前已退出。第一个账户的下载与第二个账户已受理的排队头像均丢失。重启后两个账户头像来源仍为首字母。 | 进程在 TLS 回执释放前一直存活，随后完成当前下载和已排队的第二次下载。重启后两个原会话分别读出各自已提交的 PNG。 |
| LDAP | 数据库锁释放前已退出。未提交的发布事务回滚，暂存 PNG 被清理，重启时首字母头像仍在。 | 数据库锁释放后完成发布，再正常退出。重启后读取到 LDAP 头像，暂存文件号和摘要与发布时一致。 |
| OpenID 首字母保护 | 通过。 | 通过。迟到图片到达后，原头像记录和用户选择的首字母 SVG 均保留。同队列另一账户取得头像。 |

两个停机用例中，SIGTERM 后约 30–31 毫秒拒绝新连接。候选最终复测中，OpenID 在 481 毫秒释放回执、595 毫秒观测到进程退出，LDAP 在 482 毫秒释放数据库锁、514 毫秒观测到进程退出。两进程均以 0 退出。该时间用于记录事件顺序。所有测试仅验证有序的 SIGTERM，主动首字母保护专门覆盖 OpenID。

完整证据位于隔离工作日志目录。基线 `stop-directory-avatar-gate286-b` 外层退出码为 `1`，包含两个预期失败。候选 `stop-directory-avatar-gate287-a` 和最终复测 `stop-directory-avatar-gate287-b` 均三组通过，外层退出码为 `0`。首次启动探针 `stop-directory-avatar-gate286-a` 的试验副本缺少显式迁移，三组停在 readiness 阶段，记录保留以区分夹具故障与停机结果。

## 复跑

```bash
source /opt/astering/tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
export ASTERING_TEST_LDAP_ROOT="$L/ldap-bin" ASTERING_TEST_PROFILE=gate287
. "$L/pw-env"
run="$L/stop-directory-avatar-gate287-rerun"
status=0
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu \
  tools/rewrite/stop_directory_avatar.py "$run" >"$run.log" 2>&1 || status=$?
printf '%s\n' "$status" >"$run.exit"
```

使用 `--case openid`、`--case ldap` 或 `--case openid-initials` 可单跑。换用 `ASTERING_TEST_PROFILE=gate286` 可检查停机补强前的行为，输出目录需另取名字。探针保留逐组 JSON、退出状态和 Rust 二进制摘要，外层命令保留完整日志和真实退出状态。
