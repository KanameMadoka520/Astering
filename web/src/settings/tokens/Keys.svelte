<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { onMount, tick, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		CalendarRange,
		ChevronLeft,
		ChevronRight,
		Copy,
		Eye,
		EyeOff,
		KeyRound,
		Plus,
		Trash2,
	} from '@lucide/svelte'
	import type { ApiTokenWritable } from '@sdk/types.gen'
	import type { Lang } from '../../board/types'
	import type { Bot } from '../../integrations/model'
	import { Failure, type Session } from '../../core/session'
	import type { Navigation } from '../../core/navigation.svelte'
	import { pageNumber, reconcilePage } from '../../core/pageNumber'
	import { zoned } from '../../views/schedule'
	import { zoneFor } from '../../history/dates'
	import { capabilities } from '../service'
	import Modal from '../../drive/Modal.svelte'
	import Grant from './Grant.svelte'
	import { scopes, caldav, type Listing } from './model'
	import { eligible } from './mcp'
	import Client from './Client.svelte'
	import { create, revoke, routes, list, tools } from './service'
	let {
		session,
		lang,
		nav,
		dav = false,
		mcp = false,
		bot,
	}: { session: Session; lang: Lang; nav: Navigation; dav?: boolean; mcp?: boolean; bot?: Bot } = $props()
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(
		mcp
			? zh
				? 'MCP 接入'
				: 'MCP access'
			: bot
				? '@' + bot.username + ' · API'
				: dav
					? 'CalDAV'
					: localize('user.settings.apiTokens.title', zh ? 'API 令牌' : 'API tokens'),
	)
	let addLabel = $derived(
		mcp
			? zh
				? '新建 MCP 令牌'
				: 'New MCP token'
			: dav
				? localize('user.settings.caldav.createToken', zh ? '创建 CalDAV 令牌' : 'Create CalDAV token')
				: localize('user.settings.apiTokens.createAToken', zh ? '新建 API 令牌' : 'New API token'),
	)
	let clock = $derived(zoned(zoneFor(session.user.settings?.timezone)))
	let page = $derived(
		Math.min(
			1_000_000,
			dav
				? pageNumber(nav.url.searchParams.get('page'))
				: Math.max(1, Math.floor(Number(nav.url.searchParams.get('page')) || 1)),
		),
	)
	const [suggestion, titleHint] = untrack(() =>
		bot || mcp
			? ['', '']
			: [nav.url.searchParams.get('scopes') ?? '', nav.url.searchParams.get('title') ?? ''],
	)
	let editing = $state(untrack(() => !!(suggestion || titleHint) && !dav))
	let busy = $state(false),
		shown = $state(false),
		uncertain = $state(false)
	let see = $state.raw<{ id: number; secret: string }>()
	let review = $state.raw<ApiTokenWritable | true>(),
		removing = $state.raw<Listing>()
	let problem = $state(''),
		status = $state(''),
		copyStatus = $state(''),
		removalIssue = $state('')
	let text = $state<HTMLInputElement>()
	let tokenHeading = $state<HTMLHeadingElement>()
	let revokeTrigger: HTMLButtonElement | undefined
	const info = createQuery(() => ({
		...capabilities(session),
		enabled: dav && !session.guest,
		notifyOnChangeProps: 'all',
	}))
	let allowed = $derived(!session.guest && (!dav || (info.data?.caldav_enabled === true && !info.isError)))
	let url = $derived(caldav(location.origin, info.data?.frontend_url, session.user.username))
	let calendarKey = $derived(
		'/user/settings/api-tokens?' +
			new URLSearchParams({ title: zh ? 'CalDAV 同步' : 'CalDAV sync', scopes: 'caldav:access' }).toString(),
	)
	const query = createQuery(() => ({ ...list(session, dav, page, bot, mcp), enabled: allowed }))
	const choices = createQuery(() => ({ ...routes(session), enabled: allowed && !dav && !mcp && editing }))
	const remote = createQuery(() => ({ ...tools(session), enabled: mcp && allowed }))
	let view = $derived(remote.isError ? undefined : remote.data)
	let ready = $derived(!mcp || (!!view?.url && !!view.available))
	let rows = $derived(mcp ? view?.rows : choices.data)
	let displayed = $derived(mcp ? query.data?.items.slice((page - 1) * 20, page * 20) : query.data?.items)
	$effect(() => {
		if (dav && !busy && !removing && query.isSuccess && !query.isFetching && !session.signal.aborted)
			reconcilePage(nav, query.data.pages)
	})
	const fmt = (v?: string) => clock.local(v).slice(0, 16).replace('T', ' ') || '—'
	onMount(() => {
		const leave = nav.guard(
			(quiet) =>
				!busy &&
				((!see && !editing) ||
					(!quiet &&
						window.confirm(
							see
								? zh
									? '离开后无法再次查看此令牌。继续离开吗？'
									: 'The token cannot be viewed again. Leave?'
								: zh
									? '放弃尚未创建的令牌设置？'
									: 'Discard the token draft?',
						))),
		)
		const clear = () => {
			see = undefined
			shown = false
			copyStatus = ''
		}
		window.addEventListener('pagehide', clear)
		return () => {
			leave()
			window.removeEventListener('pagehide', clear)
			clear()
		}
	})
	function navigate(n: number, replace = false) {
		const target = new URL(nav.url)
		if (n > 1) target.searchParams.set('page', String(n))
		else target.searchParams.delete('page')
		nav.go(target.href, replace)
	}
	function listOnly() {
		editing = false
		if (suggestion || titleHint) {
			const target = new URL(nav.url)
			target.searchParams.delete('title')
			target.searchParams.delete('scopes')
			nav.go(target.href, true)
		}
	}
	function begin() {
		problem = status = ''
		if (!ready || (bot && bot.status !== 0)) return
		if (dav) review = true
		else editing = true
	}
	async function submit() {
		if (!allowed || !review || busy || uncertain) return
		if (mcp && (!ready || review === true || !eligible(view, review.permissions))) {
			problem = zh
				? '所选权限已不可用，请核对后重试。'
				: 'The selected permissions are unavailable. Review them before retrying.'
			review = undefined
			return
		}
		if (review !== true && (!review.expires_at || Date.parse(review.expires_at) <= Date.now())) {
			problem = zh ? '所选到期时间已过，请重新设置。' : 'The selected expiry passed. Choose a future date.'
			review = undefined
			return
		}
		busy = true
		problem = status = copyStatus = ''
		let result
		try {
			result = await create(session, review === true ? undefined : review, bot)
			shown = false
		} catch {
			if (session.signal.aborted) return
			uncertain = true
			problem = zh
				? '未能确认创建结果。请重新读取列表，核对并撤销意外创建的令牌，再决定是否重试。'
				: 'Creation unconfirmed. Reload the list and revoke any unintended token before retrying.'
		} finally {
			busy = false
			review = undefined
		}
		if (result) {
			listOnly()
			see = result
		}
		if (!session.signal.aborted) await session.cache.invalidateQueries({ queryKey: ['personal-keys', dav] })
	}
	async function forget() {
		const id = removing?.id
		if (!allowed || busy || !id) return
		const trigger = revokeTrigger
		busy = true
		problem = status = removalIssue = ''
		try {
			await revoke(session, dav, id)
			status = zh ? '已撤销令牌。' : 'Token revoked.'
			if (see?.id === id) see = undefined
			removing = undefined
		} catch (error) {
			if (error instanceof Failure && error.status === 404 && error.code === 14017) {
				status = zh ? '此令牌已不存在。' : 'This token is already gone.'
				if (see?.id === id) see = undefined
				removing = undefined
			} else {
				removalIssue = zh
					? '撤销未确认。可以关闭此窗口核对列表，或重新撤销此令牌。'
					: 'Revocation unconfirmed. Close this dialog to check the list, or retry revocation.'
			}
		} finally {
			busy = false
		}
		if (session.signal.aborted) return
		await session.cache.invalidateQueries({ queryKey: ['personal-keys', dav] })
		if (dav && !removing && !session.signal.aborted) {
			revokeTrigger = undefined
			await tick()
			const active = document.activeElement
			if (
				!session.signal.aborted &&
				tokenHeading?.isConnected &&
				(active === trigger || active === document.body)
			)
				tokenHeading.focus({ preventScroll: true })
		} else if (!dav && !removing && query.data && !displayed?.length && page > 1)
			navigate(Math.max(1, query.data.pages), true)
	}
	async function copy(value: string) {
		try {
			await navigator.clipboard.writeText(value)
			copyStatus = zh ? '已复制。' : 'Copied.'
		} catch {
			if (see) shown = true
			else text?.select()
			copyStatus = zh ? '请手动选择并复制。' : 'Select and copy manually.'
		}
	}
</script>

<div class="keys">
	<div class="wrap">
		<header>
			<div>
				<span class="digits"><span class="tape"></span> ASTERING / ACCESS</span>
				<h1>{title}</h1>
			</div>
			<button
				class="action frame"
				onclick={() => nav.go(bot ? '/user/settings/bots' : '/user/settings/general')}
			>
				{bot
					? localize('user.settings.bots.title', zh ? '机器人账户' : 'Bot accounts')
					: localize('user.settings.title', zh ? '个人设置' : 'Account settings')}
			</button>
		</header>
		{#if mcp}
			<section>
				<h2>{zh ? '允许外部助手使用 Astering' : 'Connect an external assistant to Astering'}</h2>
				<p>
					{zh
						? '在外部客户端使用本账户允许的操作。若想让阿罗娜访问其他服务，请前往阿罗娜的 MCP 连接设置。'
						: 'External clients use your permitted actions here. To let Arona access other services, use her MCP connection settings.'}
				</p>
				{#if remote.isError}<p class="issue" role="alert">
						{zh
							? '未能读取 MCP 服务配置。已有的令牌仍可在下方管理。'
							: 'Cannot load MCP service settings. Existing tokens can still be managed below.'}
					</p>
					<button class="action frame" onclick={() => remote.refetch()}>
						{zh ? '重新读取服务' : 'Reload service'}
					</button>
				{:else if remote.isPending}<p role="status">
						{zh ? '正在读取 MCP 权限…' : 'Loading MCP permissions…'}
					</p>
				{:else if ready && view}<Client {zh} url={view.url} />
				{:else}<p class="issue">
						{zh
							? '缺少同站安全地址或 MCP 权限，请联系站点管理员。'
							: 'A secure same-site endpoint and MCP access are required. Contact the administrator.'}
					</p>{/if}
			</section>
		{/if}
		{#if dav}
			<section>
				<h2><CalendarRange size={19} />{zh ? '连接日历客户端' : 'Connect a calendar client'}</h2>
				{#if info.isPending}<p role="status">{zh ? '正在检查日历服务…' : 'Checking the calendar service…'}</p>
				{:else if info.isError}<button class="action frame" onclick={() => info.refetch()}>
						{zh ? '重新检查服务' : 'Check availability'}
					</button>
				{:else if !allowed}<p>
						{zh ? '当前站点未开放 CalDAV 同步。' : 'CalDAV sync is unavailable on this site.'}
					</p>
				{:else}
					<label>
						{zh ? '服务器地址' : 'Server address'}<input
							type="url"
							aria-label="CalDAV URL"
							value={url}
							readonly
							bind:this={text}
							onfocus={(e) => e.currentTarget.select()}
						/>
					</label>
					<div class="row">
						<button class="action frame" onclick={() => copy(url)}>
							<Copy size={16} />{localize('misc.copy', zh ? '复制地址' : 'Copy URL')}
						</button>{#if !see}<span role="status">{copyStatus}</span>{/if}
					</div>
					<p>
						{localize('user.auth.username', zh ? '用户名' : 'Username')} ·
						<strong>{session.user.username}</strong>
					</p>
					<p>
						{zh
							? '在客户端的密码栏填写专用 CalDAV 令牌，建议每台设备使用独立令牌。也可使用仅授予 caldav:access 的 API 令牌。'
							: 'Use a separate CalDAV token as the password for each device. An API token scoped to caldav:access also works.'}
					</p>
					<a
						class="action frame"
						href={calendarKey}
						onclick={(event) => {
							if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
								return
							event.preventDefault()
							nav.go(event.currentTarget.href)
						}}
					>
						{zh ? '准备 CalDAV API 令牌' : 'Set up a CalDAV API token'}
					</a>
				{/if}
			</section>
		{/if}
		{#if allowed}
			{#if bot}
				<section>
					<p>
						{zh
							? '机器人仅能访问独立授权的项目。令牌的权限还会受机器人自身角色限制。'
							: 'Bots need explicit project grants. Their own access still limits these permissions.'}
					</p>
					{#if bot.status === 2}<p class="issue">
							{zh
								? '机器人已停用。可以撤销已有令牌，但不能新建。'
								: 'This bot is disabled. Existing tokens may be revoked but new tokens cannot be created.'}
						</p>{/if}
				</section>
			{/if}
			{#if problem}<p class="issue" role="alert">
					{problem}
					{#if uncertain}<button
							class="action frame"
							onclick={async () => {
								if ((await query.refetch()).isSuccess) {
									uncertain = false
									problem = ''
								}
							}}
						>
							{zh ? '重新读取列表' : 'Reload list'}
						</button>{/if}
				</p>{/if}
			{#if status}<p role="status">{status}</p>{/if}
			{#if editing}
				<section>
					<div class="row">
						<h2>{addLabel}</h2>
						<button class="action frame" onclick={listOnly}>
							{localize('misc.cancel', zh ? '取消' : 'Cancel')}
						</button>
					</div>
					{#if !mcp && choices.isError}<button class="action frame" onclick={() => choices.refetch()}>
							{zh ? '重新读取可用权限' : 'Reload available permissions'}
						</button>
					{:else if rows && ready}
						<Grant
							{lang}
							{clock}
							{rows}
							mcp={mcp ? view : undefined}
							suggested={suggestion}
							{titleHint}
							review={(value) => {
								if (!uncertain) review = value
							}}
						/>
					{:else}<p role="status">{zh ? '正在读取可用权限…' : 'Loading available permissions…'}</p>{/if}
				</section>
			{/if}
			<section>
				<div class="row">
					<h2 bind:this={tokenHeading} tabindex="-1">
						<KeyRound size={18} />{mcp
							? zh
								? '具有 MCP 权限的令牌'
								: 'Tokens with MCP access'
							: bot
								? zh
									? '机器人令牌'
									: 'Bot tokens'
								: zh
									? '我的令牌'
									: 'My tokens'} · {query.data?.total ?? '—'}
					</h2>
					{#if !editing}<button
							class="action solid"
							onclick={begin}
							disabled={busy || uncertain || !!bot?.status || !ready || (mcp && query.isError)}
						>
							<Plus size={16} />{addLabel}
						</button>{/if}
				</div>
				<p>
					{zh
						? '仅显示一次密钥。设备丢失或停止使用时请及时撤销。'
						: 'Secrets appear once. Revoke tokens for lost or retired devices.'}
				</p>
				{#if query.isError}<p class="issue" role="alert">
						{zh ? '无法读取令牌列表。' : 'Token list unavailable.'}
					</p>
					<button class="action frame" onclick={() => query.refetch()}>
						{localize('misc.retry', zh ? '重试' : 'Retry')}
					</button>
				{:else if query.data}
					{#each displayed ?? [] as row (row.id)}
						<article>
							<div class="row">
								<strong>{row.title || (dav ? 'CalDAV' : title)} <small>#{row.id}</small></strong>
								<button
									class="action frame remove"
									aria-label={(zh ? '撤销' : 'Revoke') + ' #' + row.id}
									disabled={busy}
									onclick={(e) => {
										removalIssue = ''
										if (dav) revokeTrigger = e.currentTarget
										removing = row
									}}
								>
									<Trash2 size={16} />{zh ? '撤销' : 'Revoke'}
								</button>
							</div>
							<p>
								{localize('misc.created', zh ? '创建' : 'Created')} · {fmt(row.created)}
								{#if row.expires_at}
									/ {Date.parse(row.expires_at) <= Date.now()
										? zh
											? '已到期'
											: 'Expired'
										: zh
											? '到期'
											: 'Expires'} · {fmt(row.expires_at)}{/if} · {clock.zone}
							</p>
							{#if !dav}
								<details>
									<summary>{zh ? '已授权' : 'Granted'} · {scopes(row.permissions).length}</summary>
									<div class="chips">
										{#each scopes(row.permissions) as label}<code>{label}</code>{/each}
									</div>
								</details>
							{/if}
						</article>
					{:else}<p>{zh ? '此页没有令牌。' : 'No tokens on this page.'}</p>{/each}
					{#if query.data.pages > 1 || page > 1}
						<footer>
							<button
								class="icon-key"
								aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
								disabled={page <= 1}
								onclick={() => navigate(page - 1)}
							>
								<ChevronLeft size={18} />
							</button>
							{page} / {Math.max(1, query.data.pages)}
							<button
								class="icon-key"
								aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
								disabled={page >= query.data.pages}
								onclick={() => navigate(page + 1)}
							>
								<ChevronRight size={18} />
							</button>
						</footer>
					{/if}
				{:else}<p role="status">{zh ? '正在读取令牌…' : 'Loading tokens…'}</p>{/if}
			</section>
		{/if}
	</div>
</div>
{#if review}
	<Modal
		title={addLabel}
		kicker={zh ? '确认授权' : 'CONFIRM'}
		{lang}
		close={() => (review = undefined)}
		locked={busy}
	>
		<p>
			{bot
				? zh
					? '该令牌将代表机器人 @' + bot.username + ' 执行以下操作。'
					: 'The holder can perform these actions as @' + bot.username + '.'
				: zh
					? '令牌使用者可以代表你的账户执行以下操作。请只授予所需权限。'
					: 'The holder can perform the following actions as you. Grant only what is needed.'}
		</p>
		{#if review === true}<p>
				{zh ? '可用于同步此账户有权访问的日历。' : 'Access calendars available to this account.'}
			</p>
		{:else}
			<strong>{review.title}</strong>
			<p>{zh ? '到期' : 'Expires'} · {fmt(review.expires_at)} · {clock.zone}</p>
			<div class="chips">
				{#each scopes(review.permissions) as label}<code>{label}</code>{/each}
			</div>
		{/if}
		{#snippet footer()}
			<button class="action frame" disabled={busy} onclick={() => (review = undefined)}>
				{zh ? '返回' : 'Back'}
			</button>
			<button class="action solid" disabled={busy} onclick={submit}>
				{localize('user.settings.apiTokens.createToken', zh ? '确认创建' : 'Create token')}
			</button>
		{/snippet}
	</Modal>
{:else if see}
	<Modal
		title={zh ? '请立即保存密钥' : 'Save this secret now'}
		kicker={title + ' #' + see.id}
		{lang}
		close={() => {
			see = undefined
			shown = false
			copyStatus = ''
		}}
	>
		<p>
			{zh
				? '关闭后无法再次查看。请保存在可信的密码管理器中，避免截图或分享。'
				: 'You cannot view it again after closing. Store it in a trusted password manager and keep it out of screenshots.'}
		</p>
		{#if mcp && view?.url}<Client {zh} url={view.url} />{/if}
		{#if shown}<code class="secret">{see.secret}</code>{/if}
		<div class="row">
			<button class="action frame" onclick={() => (shown = !shown)}>
				{#if shown}<EyeOff size={16} />{zh ? '隐藏' : 'Hide'}{:else}<Eye size={16} />{zh
						? '显示密钥'
						: 'Reveal'}{/if}
			</button>
			<button class="action solid" onclick={() => see && copy(see.secret)}>
				<Copy size={16} />{localize('misc.copy', zh ? '复制密钥' : 'Copy secret')}
			</button>
			<span role="status">{copyStatus}</span>
		</div>
	</Modal>
{:else if removing}
	<Modal
		title={zh ? '撤销令牌' : 'Revoke token'}
		kicker={title + ' #' + removing.id}
		{lang}
		locked={busy}
		close={() => (removing = undefined)}
	>
		<strong>{removing.title || fmt(removing.created)}</strong>
		<p>
			{zh
				? '正在使用此令牌的设备和程序将立即失去访问权限。无法撤销这次操作。'
				: 'Connected clients will lose access immediately. This cannot be undone.'}
		</p>
		{#if removalIssue}<p class="issue" role="alert">{removalIssue}</p>{/if}
		{#snippet footer()}
			<button class="action frame" disabled={busy} onclick={() => (removing = undefined)}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button class="action frame critical" disabled={busy} onclick={forget}>
				{zh ? '确认撤销' : 'Confirm revocation'}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	.keys {
		height: 100%;
		width: 100%;
		min-width: 0;
		min-height: 0;
		overflow: auto;
		container: keys / inline-size;
		background: radial-gradient(var(--line) 0.67px, transparent 0.8px) 0 0/9px 9px var(--paper);
	}
	.wrap {
		max-width: 54rem;
		margin: auto;
		padding: clamp(12px, 3cqi, 44px);
	}
	header,
	.row,
	h2,
	footer,
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
	}
	header,
	.row {
		justify-content: space-between;
	}
	header {
		margin-bottom: 20px;
	}
	h1,
	h2 {
		margin: 0;
		line-height: 1.26;
	}
	h1 {
		font-size: clamp(1.42rem, 4cqi, 2rem);
	}
	h2 {
		font-size: 1.1rem;
	}
	.digits {
		font-size: 0.77rem;
	}
	section {
		margin-bottom: 14px;
		padding: clamp(12px, 2.4cqi, 28px);
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 4px solid var(--ink);
		font-size: 0.9rem;
		overflow-wrap: anywhere;
	}
	article {
		padding: 10px 0;
		border-top: 1px solid var(--line);
	}
	section p,
	.keys :global(form p),
	small {
		color: var(--muted);
		font-size: 0.82rem;
		line-height: 1.5;
	}
	section h2 {
		margin-bottom: 8px;
	}
	.keys :global(label:not(.permission, .find)) {
		display: grid;
		gap: 5px;
		margin-bottom: 8px;
	}
	.keys :global(input:not([type='checkbox'])),
	.keys :global(select) {
		min-height: 42px;
		width: 100%;
		min-width: 0;
		border: 1px solid var(--line);
		padding: 8px;
		color: inherit;
		background: var(--surface);
		font: inherit;
	}
	@media (max-width: 860px), (pointer: coarse) {
		.keys :global(input:not([type='checkbox'])),
		.keys :global(select) {
			font-size: max(16px, 1rem);
		}
	}
	summary {
		cursor: pointer;
		line-height: 1.9;
	}
	.chips {
		margin: 10px 0;
	}
	.chips code,
	.secret {
		padding: 4px 8px;
		overflow-wrap: anywhere;
		white-space: normal;
		background: var(--paper);
		font-size: 0.83rem;
		color: var(--ink);
	}
	.secret {
		display: block;
		user-select: all;
		margin-block: 16px;
	}
	.issue,
	.remove,
	.keys :global(form [role='alert']) {
		color: var(--error);
	}
	footer {
		justify-content: center;
	}
</style>
