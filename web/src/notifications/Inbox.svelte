<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { tick } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowUpRight,
		AtSign,
		BellRing,
		CheckCheck,
		ChevronLeft,
		ChevronRight,
		Clock3,
		Folder,
		Inbox,
		KeyRound,
		ListChecks,
		Mail,
		MailOpen,
		RefreshCw,
		Rss,
		Settings2,
		Sparkles,
		Trash2,
		Users,
	} from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import { taskDates } from '../settings/preferred'
	import Modal from '../drive/Modal.svelte'
	import { inbox, change, type Change } from './service'
	import { alertFor, type Alert } from './model'
	let { session, lang, nav, close }: { session: Session; lang: Lang; nav: Navigation; close?: () => void } =
		$props()
	let zh = $derived(lang === 'zh-CN')
	let page = $state(1),
		confirm = $state(false),
		onlyUnread = $state(false),
		busy = $state(false),
		failed = $state(false)
	let content = $state<HTMLElement>()
	// An inbox page can contain titles that stopped being visible since it
	// was cached. Recheck access before exposing them on open or page change.
	const query = createQuery(() => ({ ...inbox(session, page), staleTime: 0 }))
	let data = $derived(query.isFetchedAfterMount ? query.data : undefined)
	let rows = $derived((data?.rows ?? []).map((item) => alertFor(item, session.user.id!, lang)))
	let shown = $derived(onlyUnread ? rows.filter((row) => !row.read) : rows)
	let unread = $derived(data?.unread)
	let format = $derived(taskDates(lang, session.user.settings?.timezone, session.user.settings))
	let busyText = $derived(zh ? '正在读取通知…' : 'Reading notifications…')
	let read = $derived(zh ? '标记为已读' : 'Mark read')
	let unreadLabel = $derived(zh ? '标记为未读' : 'Mark unread')
	let allLabel = $derived(zh ? '全部已读' : 'Mark all read')
	let deleteLabel = $derived(zh ? '清空通知' : 'Clear notifications')
	let refresh = $derived(zh ? '刷新通知' : 'Refresh notifications')
	const icons = {
		task: ListChecks,
		mention: AtSign,
		project: Folder,
		team: Users,
		reminder: Clock3,
		access: KeyRound,
		automation: Sparkles,
		other: BellRing,
	}
	let links = $derived([
		{ target: '/user/settings/general', icon: Settings2, title: zh ? '邮件提醒' : 'Email reminders' },
		{ target: '/user/settings/push', icon: BellRing, title: zh ? '推送设置' : 'Push settings' },
		{ target: '/user/settings/feeds', icon: Rss, title: zh ? 'Atom 订阅' : 'Atom feed' },
	])
	function go(url: string) {
		nav.go(url)
		if (nav.url.href === new URL(url, location.href).href) {
			close?.()
			return true
		}
		return false
	}
	function jump(next: number) {
		page = Math.max(next, 1)
		void tick().then(() => content?.scrollTo({ top: 0 }))
	}
	$effect(() => {
		if (data && page > Math.max(data.pages, 1)) jump(Math.max(data.pages, 1))
	})
	async function apply(action: Change) {
		if (busy) return
		busy = true
		failed = false
		try {
			await change(session, action)
			if (action.op === 'remove') {
				onlyUnread = false
				jump(1)
			}
		} catch {
			failed = true
		} finally {
			busy = false
			confirm = false
		}
	}
	function toggle(item: Alert) {
		return apply({ op: 'read', id: item.id, value: !item.read })
	}
	function open(item: Alert) {
		if (!item.target || busy || !go(item.target)) return
		if (!item.read) void toggle(item)
	}
</script>

<section class={['inbox', { compact: !!close }]} aria-label={zh ? '通知收件箱' : 'Inbox'} bind:this={content}>
	<div class="inside">
		<div class={['heading', { expanded: !close }]}>
			{#if !close}<p class="digits"><span class="tape"></span> ASTERING / SIGNAL</p>
				<h1>{localize('notification.title', zh ? '通知中心' : 'Notifications')}</h1>{/if}
			<div class="summary">
				{#if data && !query.isError}
					<b class={{ active: !!unread?.count }}>{unread?.count}{unread?.exact ? '' : '+'}</b>
					<span>{unread?.exact ? (zh ? '条未读' : 'unread') : zh ? '本页未读' : 'unread here'}</span>
					<span aria-hidden="true"> / </span>
					<span>{zh ? '共 ' + data.total + ' 条' : data.total + ' total'}</span>
				{:else if query.isError}<span>{zh ? '无法读取通知' : 'Notifications unavailable'}</span>
				{:else}<span role="status">{busyText}</span>{/if}
				<button
					class="icon-key"
					aria-label={refresh}
					title={refresh}
					disabled={busy || query.isFetching}
					onclick={() => query.refetch()}
				>
					<RefreshCw size={16} />
				</button>
			</div>
			<nav aria-label={zh ? '通知设置' : 'Delivery'}>
				{#each links as link}
					<a
						href={link.target}
						onclick={(e) => {
							if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.button === 0) {
								e.preventDefault()
								go(link.target)
							}
						}}
					>
						<link.icon size={16} />{link.title}
					</a>
				{/each}
			</nav>
		</div>
		<div class="stream">
			{#if failed}<p class="notice" role="alert">
					{zh ? '没有确认操作结果。请刷新后检查。' : 'Update unconfirmed. Refresh and check its status.'}
				</p>{/if}
			{#if query.isError}
				<p class="notice" role="alert">
					{zh
						? '无法获取最新通知，请检查连接和账户状态。'
						: 'Check your network and account to reload notifications.'}
				</p>
			{:else if data}
				{#if data.total}
					<div class="bar">
						<button class="action" aria-pressed={onlyUnread} onclick={() => (onlyUnread = !onlyUnread)}>
							{zh ? '本页未读' : 'Unread here'}
						</button>
						<button
							class="action"
							disabled={busy || (unread?.exact && unread.count === 0)}
							title={allLabel}
							aria-label={allLabel}
							onclick={() => apply({ op: 'all' })}
						>
							<CheckCheck size={17} />{allLabel}
						</button>
						<button
							class="icon-key"
							aria-label={deleteLabel}
							title={deleteLabel}
							disabled={busy}
							onclick={() => (confirm = true)}
						>
							<Trash2 size={16} />
						</button>
					</div>
				{/if}
				{#each shown as item (item.id)}
					{const Icon = $derived(icons[item.group])}
					<article class={{ unread: !item.read }}>
						<div class="glyph" aria-hidden="true"><Icon size={18} /></div>
						{#snippet text()}
							<span class="meta">{item.action}</span>
							<bdi>{item.title}</bdi>
							{#if item.extra}<span class="extra">{item.extra}</span>{/if}
							<span class="stamp">
								{#if item.at !== null}<time datetime={new Date(item.at).toISOString()}>
										{format.format(item.at)}
									</time>{/if}
								{#if item.target}<ArrowUpRight size={14} />{/if}
							</span>
						{/snippet}
						{#if item.target}<button class="detail" disabled={busy} onclick={() => open(item)}>
								{@render text()}
							</button>
						{:else}<div class="detail">{@render text()}</div>{/if}
						<button
							class="icon-key mark"
							aria-label={(item.read ? unreadLabel : read) + ' · ' + item.title}
							title={item.read ? unreadLabel : read}
							disabled={busy}
							onclick={() => toggle(item)}
						>
							{#if item.read}<MailOpen size={16} />{:else}<Mail size={16} />{/if}
						</button>
					</article>
				{:else}
					<div class="empty">
						<Inbox size={32} />
						<h2>
							{data.total
								? zh
									? '本页已经读完'
									: 'All read on this page'
								: zh
									? '暂时没有通知'
									: 'No notifications yet'}
						</h2>
						{#if data.total}<button class="action frame" onclick={() => (onlyUnread = false)}>
								{zh ? '显示本页全部' : 'Show all on this page'}
							</button>
						{:else}<p>
								{zh
									? '订阅项目或任务后，新任务、评论和指派动态会出现在这里。'
									: 'Follow a project or task to see new tasks, comments and assignments here.'}
							</p>{/if}
					</div>
				{/each}
				{#if data.pages > 1}
					<footer>
						<button
							class="action frame"
							disabled={busy || page <= 1}
							onclick={() => jump(page - 1)}
							aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
						>
							<ChevronLeft size={17} />
						</button>
						<span class="digits">{page} / {data.pages}</span>
						<button
							class="action frame"
							disabled={busy || page >= data.pages}
							onclick={() => jump(page + 1)}
							aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
						>
							<ChevronRight size={17} />
						</button>
					</footer>
				{/if}
			{:else}<progress aria-label={busyText}></progress>{/if}
		</div>
	</div>
</section>
{#if confirm}
	<Modal
		title={deleteLabel}
		kicker={zh ? '永久删除' : 'PERMANENT'}
		{lang}
		close={() => (confirm = false)}
		locked={busy}
	>
		<p>
			{zh
				? '将永久删除此账户所有页面上的通知，包括你已无权限查看的记录。任务和订阅会保留。'
				: 'This permanently deletes notifications across all pages of this account, including records you can no longer view. Tasks and subscriptions will be kept.'}
		</p>
		{#snippet footer()}
			<button class="action" disabled={busy} onclick={() => (confirm = false)}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button class="action frame critical" disabled={busy} onclick={() => apply({ op: 'remove' })}>
				{zh ? '确认清空全部通知' : 'Delete all notifications'}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	.inbox {
		width: 100%;
		height: 100%;
		min-height: 0;
		min-width: 0;
		container: inbox / inline-size;
		overflow: auto;
		background: radial-gradient(var(--line) 0.67px, transparent 0.8px) 0 0/9px 9px var(--paper);
		overscroll-behavior: contain;
	}
	.inside {
		max-width: 70rem;
		margin: auto;
		display: grid;
		grid-template-columns: 16rem minmax(0, 1fr);
		align-items: start;
		gap: 2rem;
		padding: clamp(16px, 4cqi, 64px);
	}
	.heading,
	.stream {
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 4px solid var(--ink);
	}
	.heading {
		padding: 18px;
		position: sticky;
		top: 14px;
	}
	.heading p {
		margin: 0 0 6px;
		font-size: 0.73rem;
	}
	h1 {
		font-size: clamp(1.25rem, 3cqi, 1.9rem);
		line-height: 1.25;
		margin: 0 0 6px;
	}
	.summary,
	.bar,
	footer,
	nav a {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.summary,
	nav {
		font-size: 0.82rem;
	}
	.summary b {
		font:
			650 1.18rem/1.5 ui-monospace,
			monospace;
	}
	.summary b.active {
		background: var(--accent);
		color: #111;
		padding-inline: 5px;
	}
	.summary button {
		margin-left: auto;
	}
	nav {
		display: grid;
		border-top: 1px solid var(--line);
		padding-top: 8px;
		margin-top: 8px;
	}
	nav a {
		color: inherit;
		text-decoration: none;
		min-height: 42px;
	}
	nav a:hover,
	button.detail:hover bdi,
	.unread .mark {
		color: var(--blue);
	}
	.bar {
		position: sticky;
		top: 0;
		background: var(--surface);
		border-bottom: 1px solid var(--line);
		padding: 4px 10px;
		justify-content: space-between;
		z-index: 2;
	}
	.bar .action {
		padding: 6px;
		min-height: 40px;
		font-size: 0.82rem;
	}
	.bar [aria-pressed='true'] {
		color: var(--surface);
		background: var(--ink);
	}
	article {
		display: flex;
		align-items: flex-start;
		gap: 12px;
		padding: 12px 16px;
		border-bottom: 1px solid var(--line);
	}
	.unread {
		background: color-mix(in srgb, var(--blue) 4%, var(--surface));
		box-shadow: inset 3px 0 var(--blue);
	}
	.glyph {
		background: var(--paper);
		color: var(--muted);
		padding: 10px;
		display: grid;
		place-items: center;
	}
	.unread .glyph {
		background: var(--ink);
		color: var(--surface);
	}
	.detail {
		display: grid;
		flex: 1;
		min-width: 0;
		gap: 4px;
		line-height: 1.45;
		font: inherit;
		color: inherit;
		text-align: start;
		padding: 0;
		background: none;
		border: 0;
		overflow-wrap: anywhere;
		white-space: normal;
		word-break: normal;
	}
	.detail bdi {
		font-size: 0.98rem;
		font-weight: 650;
	}
	.meta,
	.stamp,
	.extra {
		font-size: 0.8rem;
		color: var(--muted);
	}
	.extra {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.stamp {
		display: flex;
		gap: 4px;
		align-items: center;
		font-size: 0.74rem;
	}
	.mark {
		flex: none;
	}
	footer {
		padding: 10px;
		justify-content: center;
		gap: 14px;
	}
	.notice,
	.empty {
		padding: 18px;
		color: var(--muted);
		font-size: 0.86rem;
	}
	.notice {
		color: var(--error);
	}
	.empty {
		padding: 44px 16px;
		max-width: 26rem;
		margin: auto;
		text-align: center;
	}
	.empty h2 {
		color: var(--ink);
		margin: 10px 0;
		font-size: 1.15rem;
	}
	progress {
		width: 100%;
		height: 6px;
	}
	@container inbox (max-width:760px) {
		.inside {
			display: block;
			padding: 0;
		}
		.heading,
		.stream {
			border: 0;
		}
		.heading {
			padding: 6px 12px;
			position: static;
			border-bottom: 1px solid var(--line);
		}
		.expanded h1,
		.expanded p {
			display: inline;
		}
		.expanded p {
			margin-right: 12px;
		}
		.expanded {
			padding-top: 14px;
		}
		nav {
			display: flex;
			gap: 0 12px;
			flex-wrap: wrap;
			margin: 2px 0 0;
			padding-top: 0;
		}
		nav a {
			gap: 4px;
		}
		article {
			padding: 10px 8px;
			gap: 10px;
		}
		.bar {
			gap: 0;
			padding: 4px;
		}
	}
	@container inbox (max-width:370px) {
		nav {
			font-size: 0.76rem;
			gap: 0 8px;
		}
		.glyph {
			padding: 6px;
		}
		.detail bdi {
			font-size: 0.92rem;
		}
	}
</style>
