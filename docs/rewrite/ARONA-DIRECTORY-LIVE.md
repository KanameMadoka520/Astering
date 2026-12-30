# 已打开的万项会话目录与后台状态

[旧版目录查询](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/frontend/src/client/queries/tcyConversations.ts#L110) 在当前页已有运行中的会话时，每三秒刷新这一页。切回页面时再读取近期状态。[万项静态验收](CONVERSATION-SCALE.md)已有目录总数、真搜索、分页和人工重试的证据。本组用真实服务检查同一用户在另一个浏览器会话中启动任务后，已经打开的目录如何反映后台完成。

独立测试库有 10,000 条 .81 加密格式的合成会话。访客浏览器进入其中一条短会话，用「全部」确认目录总数，再搜索目标标题。另一个独立登录环境用实际会话接口启动目标中的新回合。目标条目显示「工作中」以后，隔离模型开始输出并完成回复。观察浏览器保持原搜索词、焦点和当前会话。实际未读标记应在后台变动后出现，点击目标且读到最新回复才确认已读。

旧候选 `pw288t-web` 的 `$L/arona-scale-directory289-base2.{log,exit}` 退出 0。该组按故障预期执行。实际服务已经保存完成结果并标记未读，1440 像素 Chromium 在保持原页的六秒中仍显示 Working。浏览器记录到一项初始检索 GET，与后台目标之间的 SSE 请求为零。

3.0 仅在目录实际打开、已有工作中条目且标签可见时读取当前分页，页内最后一个回合结束后暂停定时查询。一次瞬时刷新失败保留当前同页搜索结果，提示可重试。账户会话失效或访问被禁止时，页面移除该缓存视图并停止定时查询。空闲时打开或重新聚焦页面仍会检查当前结果。

## 候选复验

`$L/arona-scale-directory289-live2.{log,exit}` 退出 0。Chromium 1440 复验的当前检索页收到 200、一次受控 503、200 和 200。503 期间保留了原条目、检索词与输入焦点。服务器完成后，前台目录刷新到同一条目的未读状态；停留超过一个轮询周期仍只有这四次请求。目录对后台目标发出的 SSE 数为零。打开结果并查看回复末尾后，实际服务读回仍是同一个回复编号，未读已清除。

`$L/arona-scale-directory289-webkit1.{log,exit}` 退出 0。WebKit 390 的移动目录也保留检索焦点，从一次 503 恢复并更新未读。当前查询同样记录到 200、503、200 和 200。关闭提示后打开原目标并读到末尾，实际未读标记清除。

## 复跑

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
source "$L/pw-env"
export ASTERING_TEST_PROFILE=gate289 ENGINE=chromium
export A3_WEB="$L/arona-scale-directory289-web2" ARONA_EVIDENCE="$L/arona-scale-directory289-recheck"
export ARONA_SCALE_EXPECT=directory-fault
flock "$L/heavy.lock" tools/rewrite/lab run nice -n15 python3 -Bu tools/rewrite/arona_scale_live.py directory
```

`directory-fault` 在浏览器给后台刷新注入一次 503，其他状态来自实际服务和存储。用旧前端及 `directory-baseline` 可复现原来可见条目的 Working 停滞。WebKit 使用 390 像素触屏目录。覆盖聚焦在同帐号已知工作条目的生命周期。
