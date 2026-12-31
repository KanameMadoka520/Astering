<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { Search, X, ChevronLeft, ChevronRight } from '@lucide/svelte'
	import { untrack } from 'svelte'
	import type {
		Connection,
		ShareControl,
		AiShareRecipient,
		AiShareTarget,
		PaginatedAiShareTarget,
	} from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import { closeModal, explain, grant, modal, recipients, revoke, revokeOnly } from './model-settings'
	let {
		session,
		zh,
		lang,
		entry,
		control,
		startWithGrants,
		onclose,
	}: {
		session: Session
		zh: boolean
		lang: string
		entry: Connection
		control: ShareControl
		startWithGrants: boolean
		onclose: () => void
	} = $props()
	let restricted = $derived(revokeOnly(control))
	let q = $state(''),
		sharedOnly = $state(untrack(() => startWithGrants)),
		page = $state(1),
		revision = $state(0)
	let data = $state.raw<PaginatedAiShareTarget>(),
		selected = $state<AiShareRecipient[]>([])
	let days = $state(30),
		automated = $state(false),
		loading = $state(false),
		busy = $state(false),
		failure = $state(''),
		notice = $state('')
	let confirm = $state<'grant' | AiShareTarget>()
	$effect(() => {
		const term = q.trim(),
			current = page,
			filter = restricted || sharedOnly
		void revision
		const controller = new AbortController()
		loading = true
		failure = ''
		data = undefined
		const id = setTimeout(
			async () => {
				try {
					const result = await recipients(session, control, current, term, filter, controller.signal)
					if (!controller.signal.aborted) data = result
				} catch (error) {
					if (!controller.signal.aborted) failure = explain(error, zh)
				} finally {
					if (!controller.signal.aborted) loading = false
				}
			},
			term ? 220 : 0,
		)
		return () => {
			clearTimeout(id)
			controller.abort()
		}
	})
	function pick(user: AiShareTarget) {
		const { id, username } = user
		if (selected.some((c) => c.id === id)) selected = selected.filter((c) => c.id !== id)
		else if (selected.length < 50) selected = [...selected, { id, username }]
	}
	async function submit() {
		if (!confirm || busy || (restricted && confirm === 'grant')) return
		busy = true
		failure = ''
		notice = ''
		try {
			if (confirm === 'grant') {
				await grant(
					session,
					control,
					selected.map(({ id, username }) => ({ id, username })),
					days,
					automated,
				)
				notice = zh
					? '已共享。对方可以自行设置默认连接。'
					: 'Access granted. Recipients choose their own defaults.'
				selected = []
				sharedOnly = true
				q = ''
			} else if (confirm.grant_id) {
				await revoke(session, confirm.grant_id)
				notice = zh ? '已撤销此次共享。' : 'Access revoked.'
			}
			confirm = undefined
			page = 1
			revision++
		} catch (err) {
			failure = explain(err, zh)
		} finally {
			busy = false
		}
	}
	function back(event: Event) {
		event.preventDefault()
		if (busy) return
		if (confirm) {
			confirm = undefined
			failure = ''
		} else closeModal(event, onclose)
	}
</script>

<dialog class="ar-ui-dialog" {@attach modal} aria-labelledby="share-connection" oncancel={back}>
	<header>
		<h2 id="share-connection">{zh ? '共享连接' : 'Share connection'} · {entry.name}</h2>
		<button
			class="icon-key"
			disabled={busy}
			aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
			onclick={back}
		>
			<X size={20} />
		</button>
	</header>
	<div class="ar-dialog-body">
		{#if confirm === 'grant'}
			<h3>{zh ? '确认授权' : 'Review access'} · {entry.model}</h3>
			<p>{selected.map((c) => '@' + c.username).join(' · ')}</p>
			<p>
				{days ? (zh ? `${days} 天` : `${days} days`) : zh ? '有效至手动撤销' : 'Until revoked'} · {automated
					? zh
						? '包括自动化调用'
						: 'Includes automated runs'
					: zh
						? '仅交互使用'
						: 'Interactive only'}
			</p>
			<p class="ar-warning">
				{zh
					? '调用费用将由你的服务商账户承担。对方无法查看密钥、模板或你的私人数据。'
					: 'Usage is billed to your provider account. Recipients cannot see your key, templates or private data.'}
			</p>
		{:else if confirm}
			<h3>{zh ? '撤销共享' : 'Revoke access'} · @{confirm.username}</h3>
			<p>
				{zh
					? '对方将不能再通过此次授权调用此连接。已经发出的请求和已生成的内容无法撤回。'
					: 'This grant will no longer work. Requests already sent and previous results cannot be recalled.'}
			</p>
		{:else}
			<div class="ar-ui-fields">
				<label>
					<span><Search size={15} /> {zh ? '用户名或昵称' : 'Username or display name'}</span><input
						type="search"
						maxlength="250"
						bind:value={q}
						oninput={() => (page = 1)}
					/>
				</label>
				{#if restricted}
					<p class="ar-warning">
						{#if entry.speech?.disabled}
							{zh
								? '连接已停用。重新启用后，有效的授权会恢复使用。你也可以在这里撤销授权。'
								: 'This connection is disabled. Active grants work again when you enable it. You can also revoke them here.'}
						{:else}
							{zh
								? '站点现已限制此连接。原有授权暂时无法使用，仍可在这里撤销。'
								: 'This site now limits the connection. Previous grants cannot be used. You may still revoke them here.'}
						{/if}
					</p>
				{:else}
					<label class="ar-switch">
						<input type="checkbox" bind:checked={sharedOnly} onchange={() => (page = 1)} />{zh
							? '只看已共享'
							: 'Show grants only'}
					</label>{/if}
			</div>
			{#if notice}<p class="ar-saved" role="status">{notice}</p>{/if}
			{#if loading}<p role="status">{zh ? '正在查找账户…' : 'Finding accounts…'}</p>
			{:else if data}
				{#each data.items ?? [] as user (user.id)}
					{const active = $derived(user.grant_id && !user.expired)}
					{const picked = $derived(selected.some((c) => c.id === user.id))}
					<div class="ar-recipient">
						<label class="ar-switch">
							{#if !active && !restricted}<input
									type="checkbox"
									checked={picked}
									disabled={!user.available || (!picked && selected.length >= 50)}
									onchange={() => pick(user)}
								/>{/if}
							<span>
								{user.name ?? ''} @{user.username}
								{#if !user.available}<small>{zh ? '已停用' : 'Unavailable'}</small>{/if}
								{#if user.expired}<small>{zh ? '已过期' : 'Expired'}</small>
								{:else if active}<small>
										{user.expires_at
											? (zh ? '到期时间 ' : 'Expires ') + new Date(user.expires_at).toLocaleString(lang)
											: zh
												? '有效至撤销'
												: 'Until revoked'}{user.allow_automations
											? zh
												? ' · 含自动化'
												: ' · Automations'
											: ''}
									</small>{/if}
							</span>
						</label>
						{#if user.grant_id}<button
								data-revoke
								class="action issue"
								onclick={() => {
									confirm = user
									failure = ''
								}}
							>
								{zh ? '撤销' : 'Revoke'}
							</button>{/if}
					</div>
				{:else}<p>{zh ? '没有匹配的账户。' : 'No matching accounts.'}</p>{/each}
				{#if (data.total_pages ?? 0) > 1}
					<div class="ar-ui-row">
						<button
							class="icon-key"
							disabled={page <= 1}
							aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
							onclick={() => page--}
						>
							<ChevronLeft />
						</button>
						<span>{page}/{data.total_pages}</span>
						<button
							class="icon-key"
							disabled={page >= (data.total_pages ?? 0)}
							aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
							onclick={() => page++}
						>
							<ChevronRight />
						</button>
					</div>
				{/if}
			{/if}
			{#if !restricted && selected.length}
				<div class="ar-picked">
					{#each selected as item (item.id)}<button
							class="action"
							onclick={() => (selected = selected.filter((c) => c.id !== item.id))}
						>
							@{item.username}
							<X size={14} />
						</button>{/each}
				</div>
				<div class="ar-ui-fields">
					<label>
						{zh ? '共享期限' : 'Duration'}<select bind:value={days}>
							{#each [7, 30, 90, 365] as n}<option value={n}>{n} {zh ? '天' : 'days'}</option>{/each}<option
								value={0}
							>
								{zh ? '有效至手动撤销' : 'Until revoked'}
							</option>
						</select>
					</label>
					{#if entry.kind === 'chat'}<label class="ar-switch">
							<input type="checkbox" bind:checked={automated} />{zh ? '允许自动化调用' : 'Allow automations'}
						</label>{/if}
				</div>
			{/if}
		{/if}
	</div>
	{#if failure}<p class="issue" role="alert">{failure}</p>{/if}
	<footer>
		<button class="action" disabled={busy} onclick={back}>
			{confirm ? (zh ? '返回' : 'Back') : localize('misc.close', zh ? '关闭' : 'Close')}
		</button>
		{#if confirm}
			<button class="action solid" data-confirm-share disabled={busy} onclick={submit}>
				{confirm === 'grant' ? (zh ? '确认共享' : 'Grant access') : zh ? '确认撤销' : 'Revoke access'}
			</button>
		{:else if !restricted}
			<button
				class="action primary"
				data-review-share
				disabled={!selected.length || loading || !data}
				onclick={() => {
					confirm = 'grant'
					failure = ''
				}}
			>
				{zh ? '检查授权' : 'Review'} · {selected.length}
			</button>
		{/if}
	</footer>
</dialog>
