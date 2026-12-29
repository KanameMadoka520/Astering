<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { Eye, EyeOff, Pencil, Plus, Trash2, Webhook } from '@lucide/svelte'
	import type { Lang, Project } from '../board/types'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import { pageNumber, reconcilePage, showPage } from '../core/pageNumber'
	import { Failure, type Session } from '../core/session'
	import { writable } from '../backdrops/model'
	import { capabilities } from '../settings/service'
	import Modal from '../drive/Modal.svelte'
	import Pager from './Pager.svelte'
	import RelayHeader from './RelayHeader.svelte'
	import { catalog, hooks, save } from './service'
	import { origin, target, delivery, type Hook } from './model'
	import './panel.css'

	let { session, lang, nav, project }: { session: Session; lang: Lang; nav: Navigation; project?: Project } =
		$props()
	let zh = $derived(lang === 'zh-CN')
	let enabled = $derived(!session.guest && (!project || writable(project)))
	const info = createQuery(() => ({ ...capabilities(session), enabled, notifyOnChangeProps: 'all' }))
	let allowed = $derived(enabled && !info.isError && info.data?.webhooks_enabled === true)
	let owner = $derived(project?.id)
	let scope = $derived(project?.title || (zh ? '个人账户' : 'My account'))
	let page = $derived(pageNumber(nav.url.searchParams.get('page')))
	let selected = $state<string[]>([]),
		revealed = $state<number>()
	let current = $state.raw<Hook>(),
		mode = $state<'new' | 'edit' | 'delete'>()
	let busy = $state(false),
		review = $state(false),
		problem = $state(''),
		status = $state(''),
		uncertain = $state(false)
	let url = $state(''),
		secret = $state(''),
		user = $state(''),
		password = $state('')
	let accepted = $state(false)
	let endpoint = $derived(target(url.trim()))
	const listing = createQuery(() => ({ ...hooks(session, owner, page), enabled: allowed }))
	$effect(() => {
		if (!allowed || busy || mode || !listing.isSuccess || listing.isFetching) return
		reconcilePage(nav, listing.data.pages)
	})
	$effect(() => {
		// A browser back/forward action must hide a previously revealed address too.
		void nav.url
		revealed = undefined
	})
	const choices = createQuery(() => ({
		...catalog(session, owner),
		enabled: allowed && !!mode && mode !== 'delete',
	}))
	let picked = $derived(delivery(selected, choices.data ?? []))
	let missing = $derived(current?.events.filter((e) => !choices.data?.includes(e)) ?? [])
	let canCreate = $derived(
		mode === 'edit' || (endpoint && !!user.trim() === !!password && !user.includes(':')),
	)
	let ready = $derived(
		!busy &&
			!uncertain &&
			allowed &&
			(mode === 'delete' ||
				((!review || endpoint?.secure || accepted) &&
					picked.length > 0 &&
					canCreate &&
					!choices.isError &&
					!choices.isFetching)),
	)
	function clear() {
		mode = current = revealed = undefined
		review = uncertain = accepted = false
		selected = []
		problem = url = secret = user = password = ''
	}
	onMount(() => {
		const stop = nav.guard(
			(quiet) =>
				!busy &&
				(!mode ||
					(!quiet &&
						window.confirm(
							zh ? '离开将放弃当前操作，继续吗？' : 'Discard the current operation and leave?',
						))),
		)
		window.addEventListener('pagehide', clear)
		return () => {
			stop()
			window.removeEventListener('pagehide', clear)
			clear()
		}
	})
	function begin(row?: Hook, remove = false) {
		clear()
		current = row
		status = ''
		url = row?.url ?? ''
		selected = [...(row?.events ?? [])]
		mode = remove ? 'delete' : row ? 'edit' : 'new'
	}
	async function apply() {
		if (!ready || !mode) return
		if (!review && mode !== 'delete') {
			accepted = false
			review = true
			return
		}
		busy = true
		problem = ''
		let landing: number | undefined
		try {
			await save(
				session,
				owner,
				current?.id,
				mode === 'delete'
					? undefined
					: mode === 'edit'
						? { events: picked, target_url: url }
						: {
								events: picked,
								target_url: url.trim(),
								secret,
								basic_auth_user: user.trim(),
								basic_auth_password: password,
							},
			)
			status =
				mode === 'delete'
					? zh
						? '已删除，后续事件不再发送至该地址。'
						: 'Subscription deleted.'
					: zh
						? '已保存事件订阅。'
						: 'Event subscription saved.'
			const created = mode === 'new'
			clear()
			const result = await listing.refetch()
			if (created && result.isSuccess) landing = result.data.pages
		} catch (e) {
			if (session.signal.aborted) return
			if (e instanceof Failure && [400, 422].includes(e.status)) {
				review = false
				problem = zh
					? '请检查目标地址、认证信息与所选事件。'
					: 'Check the destination, credentials and events.'
			} else {
				uncertain = true
				problem =
					e instanceof Failure && [401, 403, 404].includes(e.status)
						? zh
							? '无权修改或订阅已移除，请关闭并重新读取。'
							: 'Permission changed or subscription removed. Close and reload.'
						: zh
							? '未能确认保存结果。请关闭并核对列表后再操作。'
							: 'Result unconfirmed. Close and check the list before retrying.'
				await listing.refetch()
			}
		} finally {
			busy = false
			if (landing && !session.signal.aborted) showPage(nav, landing, true)
		}
	}
</script>

<div class="integration drive-ui relay-panel">
	<div class="integral">
		<RelayHeader
			kind={project ? 'project' : 'account'}
			title={project ? (zh ? '项目 Webhook' : 'Project webhooks') : zh ? '个人 Webhook' : 'Personal webhooks'}
			summary={scope}
			back={project ? (zh ? '返回项目' : 'Back to project') : zh ? '个人设置' : 'Account settings'}
			returnTo={() => nav.go(project ? projectURL(project, session.user.settings) : '/user/settings/general')}
		/>
		<section>
			{#if !enabled}<p role="alert">
					{zh ? '只有具备项目编辑权限的成员可以管理 Webhook。' : 'Project write access is required.'}
				</p>
			{:else if info.isError}<button class="action frame" onclick={() => info.refetch()}>
					{zh ? '重新检查服务' : 'Check availability'}
				</button>
			{:else if info.isPending}<p role="status">
					{zh ? '正在检查 Webhook 服务…' : 'Checking webhook availability…'}
				</p>
			{:else if !allowed}<p>{zh ? '此站点未开放 Webhook。' : 'Webhooks are disabled on this site.'}</p>
			{:else}
				<div class="group spread">
					<h2 class="group">
						<Webhook size={19} />{zh ? '事件订阅' : 'Event subscriptions'} · {listing.data?.total ?? '—'}
					</h2>
					<button class="action solid" onclick={() => begin()}>
						<Plus size={16} />{zh ? '新建 Webhook' : 'New webhook'}
					</button>
				</div>
				<p class="hint">
					{zh
						? '当所选事件发生时，服务器会将事件内容发送至目标地址。仅使用可信服务，避免将密钥放在地址里。'
						: 'The server forwards event data to the destination. Use trusted services and keep secrets out of the URL.'}
				</p>
				{#if status}<p role="status">{status}</p>{/if}
				{#if listing.isError}<p class="issue" role="alert">
						{zh ? '未能读取订阅。请检查权限和网络。' : 'Check permissions and network access.'}
					</p>
					<button class="action frame" onclick={() => listing.refetch()}>{zh ? '重新读取' : 'Reload'}</button>
				{:else if listing.data}
					{#each listing.data.items as row (row.id)}
						<article>
							<div class="entry">
								<div class="endpoint">
									<span class="digits">#{row.id}</span>
									<bdi>{revealed === row.id ? row.url : origin(row.url)}</bdi>
									<button
										class="icon-key"
										aria-label={revealed === row.id
											? zh
												? '隐藏地址'
												: 'Hide URL'
											: zh
												? '显示完整地址'
												: 'Reveal full URL'}
										onclick={() => (revealed = revealed === row.id ? undefined : row.id)}
									>
										{#if revealed === row.id}<EyeOff size={17} />{:else}<Eye size={17} />{/if}
									</button>
								</div>
								{#if row.author}<p class="hint">{zh ? '创建人' : 'Created by'} · {row.author}</p>{/if}
								<div class="group">
									{#each row.events as event}<code class="chip">{event}</code>{/each}
								</div>
							</div>
							<div class="group">
								<button class="action frame" onclick={() => begin(row)}>
									<Pencil size={15} />{zh ? '修改事件' : 'Edit events'}
								</button>
								<button class="action frame critical" onclick={() => begin(row, true)}>
									<Trash2 size={15} />{localize('misc.delete', zh ? '删除' : 'Delete')}
								</button>
							</div>
						</article>
					{:else}<p>{zh ? '此页没有订阅。' : 'No subscriptions on this page.'}</p>{/each}
				{:else}<p role="status">{zh ? '正在读取订阅…' : 'Loading subscriptions…'}</p>{/if}
			{/if}
		</section>
		{#if listing.data && allowed}<Pager
				{zh}
				{page}
				pages={listing.data.pages}
				busy={busy || listing.isFetching}
				go={(n) => showPage(nav, n)}
			/>{/if}
	</div>
</div>

{#if mode && allowed}
	<Modal
		{lang}
		close={clear}
		locked={busy}
		kicker={scope + (current ? ' #' + current.id : '')}
		title={mode === 'delete'
			? zh
				? '删除 Webhook'
				: 'Delete webhook'
			: review
				? zh
					? '确认事件与目标'
					: 'Review events and destination'
				: mode === 'edit'
					? zh
						? '修改事件'
						: 'Edit events'
					: zh
						? '新建 Webhook'
						: 'New webhook'}
	>
		<div class="integration-form">
			{#if mode === 'delete'}<p class="notice">
					{zh
						? '该地址将不再收到此订阅的后续事件。已发出的内容无法撤回。'
						: 'No further events will be sent for this subscription. Past deliveries cannot be recalled.'}
				</p>
				<bdi>{origin(url)}</bdi>
			{:else if review}
				<p class="notice">
					{zh
						? '目标将收到事件详情，可能包含任务和人员信息。确认你有权向此服务提供数据。'
						: 'Event details may contain task and member data. Confirm you can share it with this service.'}
				</p>
				<bdi>{mode === 'new' ? url.trim() : origin(url)}</bdi>
				{#if !endpoint?.secure}<strong class="critical">
						{zh
							? 'HTTP 使用明文传输，事件内容和基本认证凭据可能被截获。建议改用 HTTPS。'
							: 'Unencrypted HTTP can expose events and basic credentials. Use HTTPS when possible.'}
					</strong><label class="check">
						<input type="checkbox" bind:checked={accepted} />{zh
							? '了解风险，使用此地址'
							: 'I understand and want to use this address'}
					</label>{/if}
				<ul>
					{#each picked as item}<li>{item}</li>{/each}
				</ul>
			{:else}
				{#if mode === 'new'}
					<label class="field">
						{zh ? '目标地址' : 'Destination URL'}
						<input type="url" autocomplete="off" placeholder="https://…" required bind:value={url} />
					</label>
					{#if url && !endpoint}<p class="issue" role="alert">
							{zh
								? '请输入不含用户名、密码或片段的 HTTP 或 HTTPS 地址。'
								: 'Use HTTP or HTTPS without embedded credentials or fragments.'}
						</p>{/if}
					<label class="field">
						{zh ? '签名密钥（可选）' : 'Signing secret (optional)'}<input
							type="password"
							autocomplete="new-password"
							bind:value={secret}
						/>
					</label>
					<details>
						<summary>{zh ? 'HTTP 基本认证（可选）' : 'HTTP Basic authentication (optional)'}</summary>
						<div class="pair">
							<label class="field">
								{zh ? '认证用户名' : 'Username'}<input autocomplete="off" bind:value={user} />
							</label>
							<label class="field">
								{zh ? '认证密码' : 'Password'}<input
									type="password"
									autocomplete="new-password"
									bind:value={password}
								/>
							</label>
						</div>
						{#if user.includes(':') || !!user.trim() !== !!password}<p class="issue">
								{zh
									? '用户名和密码需要同时填写，用户名不能含冒号。'
									: 'Provide both values and omit colons from the username.'}
							</p>{/if}
					</details>
				{:else}<bdi>{origin(url)}</bdi>
					<p class="hint">
						{zh
							? '若需更换地址或凭据，请先新建订阅，确认正常后再删除原订阅。'
							: 'To change credentials or destination, create a replacement and verify it before deleting this subscription.'}
					</p>{/if}
				<strong>{zh ? '选择要发送的事件' : 'Select events'} · {picked.length}</strong>
				{#if choices.isError}<button class="action frame" onclick={() => choices.refetch()}>
						{zh ? '重新读取事件' : 'Reload events'}
					</button>
				{:else if choices.data}
					{#if missing.length}<p class="notice">
							{zh ? '保存后会移除已不支持的事件。' : 'Unsupported events will be removed on save.'}
							{missing.join(', ')}
						</p>{/if}
					<div class="pair">
						{#each choices.data as item (item)}
							<label class="check">
								<input type="checkbox" value={item} bind:group={selected} /><code>{item}</code>
							</label>
						{:else}<p>{zh ? '暂无可选事件。' : 'No events available.'}</p>{/each}
					</div>
				{:else}<p role="status">{zh ? '正在读取事件…' : 'Loading events…'}</p>{/if}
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
								? '核对订阅'
								: 'Review subscription'}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	.entry {
		display: grid;
		gap: 7px;
		min-width: 0;
	}
	.endpoint {
		display: grid;
		grid-template-columns: auto minmax(0, auto) 44px;
		gap: 6px;
		align-items: baseline;
		justify-content: start;
	}
	.endpoint .icon-key {
		width: 44px;
		height: 44px;
		align-self: start;
	}
	.endpoint .digits,
	.endpoint bdi {
		padding-top: 12px;
		line-height: 1.4;
	}
	.endpoint bdi {
		font-weight: 550;
	}
	.check {
		border: 1px solid var(--line);
		padding: 0 7px;
		cursor: pointer;
		min-width: 0;
	}
	.check:has(input:checked) {
		background: color-mix(in srgb, var(--blue) 8%, var(--surface));
		border-color: var(--blue);
	}
	.check code {
		font-size: 0.84rem;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	summary {
		cursor: pointer;
		line-height: 2.4;
	}
</style>
