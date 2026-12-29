<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, tick } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { Bot as Robot, KeyRound, Plus, Search, Trash2, Pencil } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import type { Navigation } from '../core/navigation.svelte'
	import { pageNumber, reconcilePage, showPage } from '../core/pageNumber'
	import { Failure, type Session } from '../core/session'
	import Keys from '../settings/tokens/Keys.svelte'
	import Modal from '../drive/Modal.svelte'
	import Pager from './Pager.svelte'
	import RelayHeader from './RelayHeader.svelte'
	import { bots, one, change } from './service'
	import { username, type Bot } from './model'
	import './panel.css'

	let { session, lang, nav }: { session: Session; lang: Lang; nav: Navigation } = $props()
	let zh = $derived(lang === 'zh-CN')
	let enabled = $derived(!session.guest && !!session.user.id)
	let owner = $derived(nav.url.searchParams.get('bot'))
	let id = $derived(owner && /^[1-9]\d*$/.test(owner) ? Number(owner) : 0)
	let term = $state(''),
		q = $state(''),
		searchPage = $state(1)
	let page = $derived(q ? searchPage : pageNumber(nav.url.searchParams.get('page')))
	const listing = createQuery(() => ({ ...bots(session, page, q), enabled: enabled && owner === null }))
	const profile = createQuery(() => ({ ...one(session, id), enabled: enabled && id > 0 }))
	let mode = $state<'new' | 'edit' | 'delete'>(),
		current = $state.raw<Bot>()
	let name = $state(''),
		input = $state(''),
		active = $state(true),
		confirm = $state('')
	let handle = $derived(username(input))
	let problem = $state(''),
		status = $state(''),
		busy = $state(false),
		review = $state(false),
		uncertain = $state(false)
	let ready = $derived(
		!busy && !uncertain && enabled && (mode === 'delete' ? confirm === current?.username : !!handle),
	)
	function goPage(next: number) {
		if (q) searchPage = next
		else showPage(nav, next)
	}
	function search(text: string) {
		searchPage = 1
		q = text
		// Avoid putting private search strings in history or referrers.
		showPage(nav, 1, true)
	}
	$effect(() => {
		if (owner !== null || !enabled || busy || mode || !listing.isSuccess || listing.isFetching) return
		if (q) searchPage = Math.min(searchPage, Math.max(1, listing.data.pages))
		else reconcilePage(nav, listing.data.pages)
	})
	function clear() {
		mode = current = undefined
		problem = confirm = input = name = ''
		review = uncertain = false
	}
	onMount(() =>
		nav.guard(
			(quiet) =>
				!busy &&
				(!mode ||
					(!quiet &&
						window.confirm(zh ? '离开将放弃当前修改，继续吗？' : 'Discard current changes and leave?'))),
		),
	)
	function begin(row?: Bot, remove = false) {
		clear()
		current = row
		mode = remove ? 'delete' : row ? 'edit' : 'new'
		status = ''
		name = row?.name ?? ''
		input = row?.username ?? ''
		active = !row?.status
	}
	async function apply() {
		if (!mode || !ready) return
		if (!review && mode !== 'delete') {
			review = true
			return
		}
		busy = true
		problem = ''
		let landing: number | undefined
		try {
			await change(
				session,
				current,
				mode === 'delete' ? undefined : { username: handle, name: name.trim(), status: active ? 0 : 2 },
			)
			status =
				mode === 'delete'
					? zh
						? '已删除机器人并撤销关联令牌。'
						: 'Bot removed and tokens revoked.'
					: mode === 'new'
						? zh
							? `已创建 @${handle}。通过项目共享授予访问，再为它签发令牌。`
							: `Bot @${handle} created. Share a project and issue a token.`
						: zh
							? '已更新机器人。'
							: 'Bot updated.'
			const created = !current
			if (current) {
				session.cache.removeQueries({ queryKey: ['owned-bot', current.id] })
				session.cache.removeQueries({ queryKey: ['personal-keys', false, current.id] })
			} else {
				term = q = ''
				searchPage = 1
			}
			clear()
			await tick()
			const result = await listing.refetch({ cancelRefetch: false })
			// Bot IDs are ordered oldest first. Re-read the server's actual page
			// count (also valid when it caps the requested page size).
			if (created && result.isSuccess) landing = result.data.pages
		} catch (e) {
			if (session.signal.aborted) return
			if (e instanceof Failure && [400, 422].includes(e.status)) {
				review = false
				problem = zh
					? '请检查机器人用户名和显示名。用户名必须唯一。'
					: 'Check the username and display name. Usernames must be unique.'
			} else {
				uncertain = true
				problem =
					e instanceof Failure && e.status === 409 && mode === 'delete'
						? zh
							? '机器人仍持有项目、资料或唯一的管理权限。请先停用并撤销令牌，再处理移交。'
							: 'This bot still owns data or exclusive management rights. Disable it, revoke tokens and arrange transfer first.'
						: e instanceof Failure && [404, 412].includes(e.status)
							? zh
								? '记录已变化或无法访问。请关闭并核对最新列表。'
								: 'Record unavailable or changed. Close and check the refreshed list.'
							: zh
								? '本次修改未确认，请先关闭并检查列表。'
								: 'Update unconfirmed. Close and check the list before retrying.'
				await listing.refetch()
			}
		} finally {
			busy = false
			if (landing && !session.signal.aborted) showPage(nav, landing, true)
		}
	}
</script>

{#if !enabled}<p class="stage">{zh ? '访客无法管理机器人。' : 'Guests cannot manage bots.'}</p>
{:else if owner !== null}
	{#if !id || profile.isError}<div class="stage">
			<p role="alert">
				{zh ? '没有找到你拥有的机器人，或读取失败。' : 'Bot unavailable or not owned by this account.'}
			</p>
			<button class="action frame" onclick={() => nav.go('/user/settings/bots')}>
				{zh ? '返回机器人列表' : 'Back to bots'}
			</button>
		</div>
	{:else if profile.data && profile.data.id === id}{#key id}<Keys
				{lang}
				{session}
				{nav}
				bot={profile.data}
			/>{/key}
	{:else}<p class="stage" role="status">{zh ? '正在核对机器人归属…' : 'Checking bot ownership…'}</p>{/if}
{:else}
	<div class="integration drive-ui relay-panel">
		<div class="integral">
			<RelayHeader
				kind="bots"
				title={zh ? '机器人账户' : 'Bot accounts'}
				summary={zh
					? '机器人使用独立令牌。请单独授予项目权限，它们无法登录网页。'
					: 'Bots use separate tokens. Grant project access individually. They cannot sign in here.'}
				back={zh ? '个人设置' : 'Account settings'}
				returnTo={() => nav.go('/user/settings/general')}
			/>
			<section>
				<div class="group spread">
					<h2 class="group">
						<Robot size={19} />{zh ? '我的机器人' : 'My bots'} · {listing.data?.total ?? '—'}
					</h2>
					<button class="action solid" onclick={() => begin()}>
						<Plus size={16} />{zh ? '新建机器人' : 'New bot'}
					</button>
				</div>
				<form
					onsubmit={(e) => {
						e.preventDefault()
						search(term.trim())
					}}
				>
					<input
						aria-label={zh ? '查找机器人' : 'Find a bot'}
						type="search"
						autocomplete="off"
						placeholder={zh ? '用户名或显示名' : 'Name or handle'}
						bind:value={term}
						maxlength={250}
					/>
					<button class="action frame"><Search size={16} />{zh ? '查找' : 'Search'}</button>
					{#if q}<button
							type="button"
							class="action frame"
							onclick={() => {
								term = ''
								search('')
							}}
						>
							{zh ? '清除' : 'Clear'}
						</button>{/if}
				</form>
				{#if status}<p role="status">{status}</p>{/if}
				{#if listing.isError}<p class="issue" role="alert">
						{zh ? '未能读取机器人。' : 'Unable to load bots.'}
					</p>
					<button class="action frame" onclick={() => listing.refetch()}>{zh ? '重新读取' : 'Reload'}</button>
				{:else if listing.data}
					{#each listing.data.items as row (row.id)}
						<article>
							<div class="entry">
								<div class="group">
									<bdi>{row.name || '@' + row.username}</bdi>
									<span class={['chip', { enabled: !row.status }]}>
										{row.status ? (zh ? '已停用' : 'Disabled') : zh ? '已启用' : 'Active'}
									</span>
									<small class="digits">#{row.id}</small>
								</div>
								{#if row.name}<p class="hint"><bdi>@{row.username}</bdi></p>{/if}
							</div>
							<div class="group bot-actions">
								<button class="action frame" onclick={() => nav.go('/user/settings/bots?bot=' + row.id)}>
									<KeyRound size={15} />{zh ? '管理令牌' : 'Tokens'}
								</button>
								<button class="action frame" onclick={() => begin(row)}>
									<Pencil size={15} />{localize('menu.edit', zh ? '编辑' : 'Edit')}
								</button>
								<button class="action frame critical" onclick={() => begin(row, true)}>
									<Trash2 size={15} />{localize('misc.delete', zh ? '删除' : 'Delete')}
								</button>
							</div>
						</article>
					{:else}<p>
							{q
								? zh
									? '没有匹配的机器人。'
									: 'No matching bots.'
								: zh
									? '尚未创建机器人。'
									: 'No bots yet.'}
						</p>{/each}
				{:else}<p role="status">{zh ? '正在读取机器人…' : 'Loading bots…'}</p>{/if}
			</section>
			{#if listing.data}<Pager
					{zh}
					{page}
					pages={listing.data.pages}
					busy={busy || listing.isFetching}
					go={goPage}
				/>{/if}
		</div>
	</div>
{/if}

{#if mode && enabled}
	<Modal
		{lang}
		close={clear}
		locked={busy}
		kicker={current ? '@' + current.username : 'BOT / API'}
		title={mode === 'delete'
			? zh
				? '删除机器人'
				: 'Delete bot'
			: review
				? zh
					? '确认账户信息'
					: 'Review bot'
				: mode === 'edit'
					? zh
						? '编辑机器人'
						: 'Edit bot'
					: zh
						? '新建机器人'
						: 'New bot'}
	>
		<div class="integration-form">
			{#if mode === 'delete' && current}
				<p class="notice">
					{zh
						? '删除将撤销全部令牌并解除团队、项目和指派关系。已有任务、评论和历史仍会保留作者标识。此操作不能撤销。'
						: 'Deletion revokes all tokens and removes memberships, access and assignments. Existing tasks, comments and history keep their author references. This cannot be undone.'}
				</p>
				<label class="field">
					{zh ? '输入用户名以确认删除' : 'Enter username to confirm deletion'} · {current.username}
					<input bind:value={confirm} autocomplete="off" spellcheck="false" />
				</label>
			{:else if review}
				<strong>{name.trim()} @{handle}</strong>
				<p class="notice">
					{!current
						? zh
							? '新机器人没有项目访问权限。请在需要的项目中单独共享。'
							: 'This bot starts without access to any projects. Share each project separately.'
						: !active
							? zh
								? '停用后，令牌将暂停工作。已有令牌不会被撤销，再次启用时仍有效的令牌可以继续使用。'
								: 'Disabling suspends access without revoking tokens. Valid tokens resume when the bot is enabled.'
							: current.status === 2
								? zh
									? '重新启用会立即恢复仍有效的令牌及其访问权限。'
									: 'Reactivation immediately restores access for valid tokens.'
								: zh
									? '现有令牌和共享项目权限将保留。'
									: 'Tokens and existing project grants are preserved.'}
				</p>
			{:else}
				<label class="field">
					{zh ? '机器人用户名' : 'Bot username'}
					<input
						bind:value={input}
						autocomplete="off"
						autocapitalize="off"
						spellcheck="false"
						placeholder="bot-…"
						required
					/>
				</label>
				{#if handle}<p class="hint">@{handle}</p>
				{:else}<p class="hint">
						{zh
							? '系统自动加上 bot- 前缀。用户名不能有空格，含前缀最多 250 个字符。'
							: 'The bot- prefix is automatic. No spaces, up to 250 characters with the prefix.'}
					</p>{/if}
				<label class="field">
					{zh ? '显示名（可选）' : 'Display name (optional)'}
					<input bind:value={name} autocomplete="off" />
				</label>
				{#if current}<label class="check">
						<input type="checkbox" bind:checked={active} />{zh ? '启用机器人' : 'Enable bot'}
					</label>{/if}
			{/if}
			{#if problem}<p class="issue" role="alert">{problem}</p>{/if}
		</div>
		{#snippet footer()}
			<button
				class="action frame"
				disabled={busy}
				onclick={() => {
					if (review && !uncertain) review = false
					else clear()
				}}
			>
				{review && !uncertain ? (zh ? '返回' : 'Back') : localize('misc.close', zh ? '关闭' : 'Close')}
			</button>
			<button class={['action', mode === 'delete' ? 'danger' : 'solid']} disabled={!ready} onclick={apply}>
				{busy
					? zh
						? '正在提交…'
						: 'Saving…'
					: mode === 'delete'
						? zh
							? '确认删除'
							: 'Delete'
						: review
							? zh
								? '确认保存'
								: 'Save'
							: zh
								? '核对信息'
								: 'Review'}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	form {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
	}
	form input {
		flex: 1;
		min-width: min(100%, 8rem);
	}
	.entry {
		display: grid;
		min-width: 0;
		gap: 7px;
	}
	.enabled {
		border-left: 3px solid var(--blue);
	}
	@media (max-width: 430px) {
		.integral .bot-actions {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 5px;
		}
		.bot-actions .action {
			padding-inline: 5px;
			white-space: normal;
		}
		.bot-actions :global(svg) {
			display: none;
		}
	}
</style>
