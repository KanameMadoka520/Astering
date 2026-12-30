<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { createQuery } from '@tanstack/svelte-query'
	import { tick, untrack } from 'svelte'
	import {
		ArrowLeft,
		ChevronDown,
		Plus,
		LockKeyhole,
		UsersRound,
		Settings,
		BookOpen,
		PenLine,
	} from '@lucide/svelte'
	import Issue from '../shell/Issue.svelte'
	import Modal from '../drive/Modal.svelte'
	import { library, newURL, entryURL, route, can, denied, type Context } from './model'
	import { readLastCompassSpace, rememberCompassSpace, identity } from './storage'
	import { previous } from './positions'
	import { spaces, spaceQuery, entryQuery, saveBook, revoke, revokeEntry, recheckAccess } from './api'
	import Library from './Library.svelte'
	import Poster from './Poster.svelte'
	import './compass.css'
	let { lang, session, nav }: Context = $props()
	let zh = $derived(lang === 'zh-CN')
	let privateTitle = $derived(zh ? '我的星图' : 'My compass')
	const owner = untrack(() => identity(session))
	let path = $derived(nav.url.pathname)
	let current = $derived(route(path))
	let home = $derived(current.screen === 'home'),
		newBook = $derived(current.screen === 'new')
	const index = createQuery(() => spaces(session))
	const row = createQuery(() => entryQuery(session, current.entry ?? 0))
	let item = $derived(row.data?.id === current.entry ? row.data : undefined)
	let openedEntry = $state<{ entry: number; space: number }>()
	let selected = $derived(
		current.space || item?.space_id || (openedEntry?.entry === current.entry ? openedEntry?.space : 0) || 0,
	)
	const header = createQuery(() => spaceQuery(session, selected))
	let space = $derived(header.data?.id === selected ? header.data : undefined)
	// An entry list can report revoked membership before the next team
	// header poll. Hide the old title and write actions at the same time.
	let deniedSpace = $state<number>()
	let deniedHeader = $derived(selected === deniedSpace || denied(header.error))
	let deniedEntry = $derived(denied(row.error))
	let verifyingPath = $state('')
	let verification = 0
	let obscure = $derived(deniedHeader || verifyingPath === path)
	let unavailable = $derived(current.screen === 'missing' || deniedHeader || deniedEntry)
	let bad = $derived(unavailable || (header.isError && !space) || (row.isError && !item))
	let ready = $derived(!bad && !!space && (!current.entry || !!item))
	let listing = $derived(!index.isError ? (index.data ?? []) : [])
	let picker = $state(false),
		creating = $state(false),
		failed = $state(false),
		q = $state('')
	let pickerButton = $state<HTMLButtonElement>()
	async function closePicker() {
		const trigger = pickerButton
		picker = false
		await tick()
		trigger?.focus({ preventScroll: true })
	}
	let enabled = $derived(can(space?.max_permission ?? 0))
	let open = $derived(current.screen === 'space')
	let back = $derived(
		space && !obscure
			? current.screen === 'history' || current.screen === 'edit'
				? entryURL(current.id)
				: library(space.id)
			: '/compass',
	)
	function returnToLibrary() {
		if (!item || !ready || obscure || item.space_id !== selected) return
		nav.go(previous(session, selected)?.url ?? library(selected, { state: item.state }))
	}
	let candidates = $derived(
		listing.filter(
			(s) =>
				!(obscure && s.id === selected) && s.title.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase()),
		),
	)
	let attempt = $state(0)
	$effect(() => {
		void path
		picker = false
		q = ''
		verifyingPath = ''
		verification++
	})
	$effect(() => {
		if (deniedSpace && selected !== deniedSpace) deniedSpace = undefined
	})
	$effect(() => {
		if (!home || index.isFetching || index.isError || creating || !listing.length) return
		const to =
			listing.find((s) => s.id === readLastCompassSpace(session)) ??
			listing.find((s) => !s.team_id) ??
			listing[0]
		nav.go(library(to.id), true)
	})
	$effect(() => {
		if (item) openedEntry = { entry: item.id, space: item.space_id }
	})
	$effect(() => {
		if (deniedHeader) untrack(() => revoke(session, selected, current.entry))
		else if (deniedEntry && current.entry)
			untrack(() => {
				verifyingPath = ''
				revokeEntry(session, current.entry!, selected)
			})
		else if (space && ready) rememberCompassSpace(owner, space.id)
	})
	function retry() {
		if (unavailable) return
		if (current.entry && row.isError) void row.refetch({ cancelRefetch: false })
		if (selected && header.isError) void header.refetch({ cancelRefetch: false })
	}
	async function verifyAccess(sid: number, entry?: number) {
		if (sid !== selected || (entry && entry !== current.entry) || session.signal.aborted) return false
		const route = path
		const attempt = ++verification
		verifyingPath = route
		const readable = await recheckAccess(session, sid, entry)
		if (verification !== attempt || path !== route || session.signal.aborted) return false
		if (readable) verifyingPath = ''
		return readable
	}
	async function reloadSpaces() {
		const result = await index.refetch({ cancelRefetch: false })
		if (result.isSuccess) failed = false
	}
	async function create() {
		if (creating || failed || !index.isSuccess || listing.length) return
		creating = true
		const from = nav.url.href
		try {
			const next = await saveBook(
				session,
				{ title: privateTitle, theme: 'aurora', team_id: 0 },
				session.signal,
			)
			if (nav.url.href === from) nav.go(library(next.id), true)
		} catch {
			failed = true
		} finally {
			creating = false
		}
	}
</script>

<section class="cs" data-theme={(!obscure && space?.theme) || 'aurora'} aria-label={zh ? '星图' : 'Compass'}>
	{#if !home}
		<header class="cs-head">
			{#if current.screen === 'reader' && item && ready && !obscure}
				<button class="action library-return" onclick={returnToLibrary}>
					<ArrowLeft size={17} aria-hidden="true" />{zh ? '书库' : 'Library'}
				</button>
			{:else if !open}
				<button class="icon-key" aria-label={zh ? '返回' : 'Back'} onclick={() => nav.go(back)}>
					<ArrowLeft size={18} aria-hidden="true" />
				</button>
			{/if}
			<button
				class="cs-browse"
				bind:this={pickerButton}
				onclick={() => (picker = true)}
				aria-haspopup="dialog"
				aria-expanded={picker}
			>
				<BookOpen size={16} aria-hidden="true" />
				<span>{space && !obscure ? space.title : zh ? '星图' : 'Compass'}</span>
				<ChevronDown size={14} aria-hidden="true" />
			</button>
			{#if ready && open && space}
				{#if space.team_id}
					<button
						class="action frame members"
						aria-label={localize('team.edit.members', zh ? '团队成员' : 'Team members')}
						onclick={() => nav.go('/teams/' + space!.team_id + '/edit')}
					>
						<UsersRound size={16} />{localize('compass.space.members', zh ? '成员' : 'Members')}
					</button>
				{:else}
					<small class="digits">{zh ? '私人' : 'Private'}</small>
				{/if}
				<div class="grow"></div>
				{#if enabled.manage}<button
						class="icon-key"
						aria-label={zh ? '空间设置' : 'Space settings'}
						onclick={() => nav.go(library(selected) + '/settings')}
					>
						<Settings size={17} />
					</button>{/if}
				{#if enabled.write}<button class="action yellow" onclick={() => nav.go(newURL(selected))}>
						<PenLine size={16} />{zh ? '写条目' : 'Write'}
					</button>{/if}
			{/if}
		</header>
	{/if}
	{#if home}
		{#if index.isError}<Issue {lang} error={index.error} retry={reloadSpaces} />
		{:else if index.isPending || listing.length}<div class="stage" role="status">
				{zh ? '正在打开星图…' : 'Opening Compass…'}
			</div>
		{:else}
			<div class="cs-welcome">
				<Poster
					{lang}
					theme="aurora"
					title={zh ? '星图' : 'Compass'}
					motto={zh ? '把值得记住的事留在这里。' : 'Keep what matters.'}
					{session}
				/>
				<h2>{zh ? '给未来的自己留一本书' : 'Write a book for your future self'}</h2>
				<p>
					{zh
						? '写下原则、理想、行动纲领、记忆与札记。新建私人空间，或与团队从一篇文字开始。'
						: 'Collect principles, visions, actions, memories and notes in a private or team space.'}
				</p>
				<div class="line">
					<button
						class="action yellow"
						disabled={creating || failed}
						aria-describedby="compass-private-scope"
						onclick={create}
					>
						<LockKeyhole size={16} />{zh ? '创建私人星图' : 'Start a private space'}
					</button>
					<button class="action frame" disabled={creating} onclick={() => nav.go('/compass/new')}>
						<UsersRound size={16} />{zh ? '自定义或团队空间' : 'Custom or team space'}
					</button>
				</div>
				<p id="compass-private-scope">
					{zh
						? `快速创建会新增一个名为「${privateTitle}」的私人空间。只有本账号可以在 Astering 打开它。服务器运营者可访问存储的文字，星图未使用端到端加密。由你主动将文字分享给阿罗娜。`
						: `Quick creation makes a private space named “${privateTitle}”. Only this account can open it in Astering. Server operators can access stored text because Compass stores it without end-to-end encryption. You choose which text to share with Arona.`}
				</p>
				{#if failed}
					<p class="issue" role="alert">
						{zh
							? '未能确认创建结果，请先刷新目录。'
							: 'Could not confirm creation. Refresh the list of spaces.'}
					</p>
					<button class="action frame" disabled={index.isFetching} onclick={reloadSpaces}>
						{zh ? '刷新空间列表' : 'Refresh spaces'}
					</button>
				{/if}
			</div>
		{/if}
	{:else if bad}
		<div class="stage">
			<h1 class="cs-title">
				{unavailable
					? zh
						? '内容不存在或当前账号没有访问权限。'
						: 'This page is unavailable to this account.'
					: zh
						? '暂时无法读取。'
						: 'Could not load this page.'}
			</h1>
			<div class="line">
				<button
					class="action frame"
					onclick={() => nav.go(deniedEntry && space && !deniedHeader ? library(space.id) : '/compass')}
				>
					{deniedEntry && space && !deniedHeader
						? zh
							? '返回书库'
							: 'Back to library'
						: zh
							? '返回星图'
							: 'Back to Compass'}
				</button>
				{#if !unavailable}
					<button class="action solid" onclick={retry}>
						{localize('sharing.retry', zh ? '重试' : 'Retry')}
					</button>
				{/if}
			</div>
		</div>
	{:else if !newBook && !ready}
		<div class="stage" role="status">{zh ? '读取条目和空间授权…' : 'Loading writing and space access…'}</div>
	{:else}
		{#if !obscure && (header.isError || row.isError)}
			<button class="cs-stale" onclick={retry}>
				{zh
					? '更新失败，当前显示上次读取的内容。点击重试。'
					: 'Refresh failed. Showing previously loaded data. Retry.'}
			</button>
		{/if}
		{#key path}
			{#if open && space}
				<Library
					{session}
					{lang}
					{nav}
					{space}
					lostAccess={(sid) => {
						if (selected === sid) deniedSpace = sid
					}}
				/>
			{:else}
				{#key attempt}
					{#await openView('compass/Section', () => import('./Section.svelte'))}
						<div class="stage" role="status">{zh ? '正在准备工作区…' : 'Opening…'}</div>
					{:then page}
						<page.default {session} {lang} {nav} {space} {item} {verifyAccess} screen={current.screen} />
					{:catch}
						<div class="stage">
							<button class="action frame" onclick={() => attempt++}>
								{zh ? '组件加载失败，重试' : 'Reload section'}
							</button>
						</div>
					{/await}
				{/key}
			{/if}
		{/key}
	{/if}
</section>

{#if picker}
	<Modal {lang} title={zh ? '我的空间' : 'My spaces'} kicker="COMPASS / INDEX" close={closePicker}>
		<div class="switcher">
			<input
				type="search"
				aria-label={zh ? '查找空间' : 'Find a space'}
				placeholder={zh ? '查找空间' : 'Find a space'}
				bind:value={q}
			/>
			{#if index.isError}<button class="action" onclick={() => index.refetch()}>
					{zh ? '加载失败，重试' : 'Retry'}
				</button>
			{:else}
				{#each candidates as target (target.id)}
					<button
						class="space"
						aria-current={target.id === selected ? 'page' : undefined}
						onclick={() => {
							picker = false
							nav.go(library(target.id))
						}}
					>
						{#if target.team_id}<UsersRound size={16} aria-hidden="true" />{:else}<LockKeyhole
								size={16}
								aria-hidden="true"
							/>{/if}<strong>
							{target.title}
						</strong>
						<small class="digits">{target.entry_count ?? 0}</small>
					</button>
				{:else}<p>{zh ? '暂无匹配空间。' : 'No spaces found.'}</p>{/each}
			{/if}
		</div>
		{#snippet footer()}<button
				class="action solid"
				onclick={() => {
					picker = false
					nav.go('/compass/new')
				}}
			>
				<Plus size={16} />{zh ? '新建空间' : 'New space'}
			</button>{/snippet}
	</Modal>
{/if}

<style>
	.cs-head,
	.cs-browse,
	.space {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.cs-head {
		border-bottom: 1px solid var(--line);
		background: var(--surface);
		padding: 5px clamp(8px, 2.4cqw, 38px);
	}
	.cs-browse {
		padding: 4px 5px;
		min-height: 36px;
		font-weight: 720;
		text-align: start;
	}
	.cs-head > :is(.action, .icon-key, small),
	.cs-browse :global(svg),
	.space :global(svg),
	.space small {
		flex: none;
	}
	.cs-browse:hover,
	.space:hover {
		background: var(--paper);
	}
	.cs-browse span {
		font-size: 0.92rem;
		min-inline-size: 0;
		overflow-wrap: anywhere;
	}
	.cs-head small {
		color: var(--muted);
	}
	.cs-welcome {
		width: min(86rem, 100%);
		margin: 0 auto;
		padding: clamp(10px, 4cqw, 55px);
		overflow: auto;
	}
	.cs-welcome h2 {
		font-size: clamp(1.4rem, 3cqw, 2.4rem);
		font-family: var(--book);
		margin: 2rem 0 0;
	}
	.cs-welcome p {
		line-height: 1.75;
		color: var(--muted);
		max-width: 48rem;
	}
	.switcher {
		display: grid;
		grid-template-columns: 1fr;
		gap: 4px;
	}
	.space {
		padding: 13px 10px;
		text-align: left;
		border-bottom: 1px solid var(--line);
	}
	.space strong {
		flex: 1;
		min-inline-size: 0;
		overflow-wrap: anywhere;
	}
	.space[aria-current] {
		background: var(--paper);
		color: var(--blue);
	}
	.switcher input {
		width: 100%;
		padding: 10px;
		border: 1px solid var(--line);
		background: var(--surface);
	}
	@container compass (max-width:540px) {
		.cs-head small,
		.cs-head .grow,
		.cs-browse :global(svg:first-child) {
			display: none;
		}
		.cs-head {
			gap: 4px;
		}
		.cs-head button {
			min-height: 44px;
		}
		.cs-browse span {
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}
		.members {
			padding-inline: 5px;
		}
		.cs-browse {
			flex: 1 1 0;
			justify-content: space-between;
		}
	}
</style>
