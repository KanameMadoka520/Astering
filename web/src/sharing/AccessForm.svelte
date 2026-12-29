<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { Search, X, Check } from '@lucide/svelte'
	import { tick, untrack } from 'svelte'
	import { Failure } from '../core/session'
	import Modal from '../drive/Modal.svelte'
	import { describe, search } from './service'
	import { label, type Context, type Candidate, type Grant } from './model'
	import Pager from './Pager.svelte'
	import Permission from './Permission.svelte'
	let {
		nav,
		session,
		lang,
		subject,
		kind,
		editing,
		existing = [],
		team = false,
		submit,
		finish,
	}: Context & {
		subject: string
		kind: Candidate['kind']
		editing?: Grant
		existing?: number[]
		team?: boolean
		submit: (target: Candidate, level: number) => Promise<void>
		finish: (result: 'cancel' | 'saved' | 'failed') => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let query = $state(''),
		page = $state(1),
		pages = $state(1),
		waiting = $state(false),
		busy = $state(false),
		error = $state(''),
		problem = $state('')
	let selected = $state.raw<Candidate | undefined>(untrack(() => editing)),
		level = $state(untrack(() => editing?.item.permission ?? 0))
	let lowersOwnAccess = $derived(
		editing?.kind === 'user' && editing.item.id === session.user.id && level < (editing.item.permission ?? 0),
	)
	let options = $state.raw<Candidate[]>([])
	let attempt = $state(0)
	let input = $state<HTMLInputElement>()
	let picked = $state<HTMLDivElement>()
	$effect(() => {
		if (!team) return
		if (!selected) void tick().then(() => input?.focus())
		else
			void tick().then(() => picked?.parentElement?.querySelector<HTMLInputElement>('input:checked')?.focus())
	})
	let title = $derived(
		team
			? zh
				? '添加成员'
				: 'Add member'
			: editing
				? zh
					? '调整权限'
					: 'Change permission'
				: kind === 'user'
					? zh
						? '共享给用户'
						: 'Share with a user'
					: zh
						? '共享给团队'
						: 'Share with a team',
	)
	$effect(() => nav.guard(() => !busy))
	$effect(() => {
		void attempt
		const q = query.trim(),
			n = page,
			k = kind
		options = []
		problem = ''
		pages = 1
		if (selected || (!q && k === 'user')) {
			waiting = false
			return
		}
		const controller = new AbortController()
		waiting = true
		const timer = setTimeout(
			async () => {
				try {
					const result = await search(session, k, q, n, controller.signal)
					if (controller.signal.aborted) return
					options = result.rows
					pages = result.pages
				} catch (e) {
					if (!controller.signal.aborted)
						problem =
							team && (!(e instanceof Failure) || e.status >= 500)
								? zh
									? '成员查找失败，请检查网络后重试。'
									: 'Could not search for members. Check your connection and retry.'
								: describe(e, zh)
				} finally {
					if (!controller.signal.aborted) waiting = false
				}
			},
			q ? 240 : 0,
		)
		return () => {
			clearTimeout(timer)
			controller.abort()
		}
	})
	async function save() {
		if (!selected || busy || error || editing?.item.permission === level) return
		busy = true
		try {
			await submit(selected, level)
			busy = false
			finish('saved')
		} catch (e) {
			error = describe(e, zh)
		} finally {
			busy = false
		}
	}
	function close() {
		finish(error ? 'failed' : 'cancel')
	}
</script>

<Modal {title} {lang} kicker={subject} {close} locked={busy}>
	{#if selected}
		<div class="picked" bind:this={picked}>
			<Check size={18} /><strong class="row-name">{label(selected, zh)}</strong>
			{#if !editing && !busy && !error}<button
					class="icon-key"
					aria-label={zh ? '重新选择' : 'Choose another'}
					onclick={() => {
						selected = undefined
						level = 0
					}}
				>
					<X size={16} />
				</button>{/if}
		</div>
		<Permission {zh} {team} bind:level disabled={busy || !!error} />
		{#if lowersOwnAccess}<p class="notice" role="status">
				{zh
					? '你正在降低自己的直接权限。若无其他管理授权，更改后将退出共享设置。'
					: 'You are lowering your own permission. Without another management grant, you will leave sharing settings.'}
			</p>{/if}
		{#if !team}<p class="notice">
				{zh
					? '对子项目同样有效。上级项目的管理权限始终保留，用户也可能通过其他团队获得授权。'
					: 'Also affects child projects. Inherited admin access is retained. Other teams can grant access too.'}
			</p>{/if}
	{:else}
		<label class="field">
			{kind === 'user'
				? zh
					? '输入准确的用户名，或可被搜索的昵称'
					: 'Exact username or discoverable name'
				: zh
					? '搜索团队名称'
					: 'Find a team by name'}
			<span>
				<Search size={16} /><input
					bind:this={input}
					autocomplete="off"
					autocapitalize="off"
					spellcheck="false"
					type="search"
					bind:value={query}
					oninput={() => (page = 1)}
				/>
			</span>
		</label>
		<div class="results" aria-busy={waiting}>
			{#if waiting}<p role="status">{zh ? '正在查找…' : 'Searching…'}</p>
			{:else if problem}<p role="alert" class="critical">{problem}</p>
				<button
					class="action frame"
					onclick={() => {
						attempt++
						input?.focus()
					}}
				>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			{:else if !query.trim() && kind === 'user'}<p>
					{zh ? '只列出当前账号可以找到的用户。' : 'Only users visible to your account can appear here.'}
				</p>
			{:else if !options.length}<p>{zh ? '没有找到可用结果。' : 'No available matches.'}</p>
			{:else}{#each options as item (item.item.id)}
					<button disabled={existing.includes(item.item.id!)} onclick={() => (selected = item)}>
						<strong class="row-name">{label(item, zh)}</strong>
						{#if existing.includes(item.item.id!)}<small>{zh ? '已在名单中' : 'Already listed'}</small>{/if}
					</button>
				{/each}{/if}
			<Pager {zh} {page} {pages} change={(n) => (page = n)} />
		</div>
	{/if}
	{#if error}<p class="critical" role="alert">{error}</p>{/if}
	{#snippet footer()}
		<button class="action frame" disabled={busy} onclick={close}>
			{error ? (zh ? '关闭并刷新' : 'Close and refresh') : localize('misc.cancel', zh ? '取消' : 'Cancel')}
		</button>
		{#if !error}<button
				class="action solid"
				disabled={busy || !selected || editing?.item.permission === level}
				onclick={save}
			>
				{busy
					? localize('misc.saving', zh
						? '正在保存…'
						: 'Saving…')
					: team
						? zh
							? '确认添加'
							: 'Add member'
						: editing
							? zh
								? '确认修改'
								: 'Apply changes'
							: zh
								? '确认共享'
								: 'Share'}
			</button>{/if}
	{/snippet}
</Modal>

<style>
	.picked {
		margin-block-end: 12px;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 12px;
		background: var(--paper);
	}
	.picked :global(button) {
		margin-inline-start: auto;
	}
	.picked :global(svg) {
		flex: none;
	}
	.field span {
		position: relative;
	}
	.field span :global(svg) {
		position: absolute;
		inset-inline-start: 12px;
		top: 50%;
		transform: translateY(-50%);
	}
	.field span input {
		padding-inline-start: 38px;
	}
	.results {
		margin-top: 8px;
		display: flex;
		flex-direction: column;
		max-height: 42dvh;
		overflow: auto;
		min-height: 5rem;
	}
	.results p {
		font-size: 0.87rem;
	}
	.results button {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		text-align: start;
		padding: 13px 10px;
		gap: 10px;
		border-bottom: 1px solid var(--line);
		min-height: 44px;
		flex-shrink: 0;
	}
	.results button:hover {
		background: var(--paper);
	}
</style>
