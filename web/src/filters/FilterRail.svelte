<script module lang="ts">
	import type { Session } from '../core/session'

	const pageSize = 6
	const choices = new WeakMap<Session, { open: boolean; page: number }>()
</script>

<script lang="ts">
	import { tick, untrack } from 'svelte'
	import { ChevronDown, ChevronLeft, ChevronRight, Star } from '@lucide/svelte'
	import type { Project } from '@sdk/types.gen'
	import { projectURL } from '../core/navigation.svelte'
	import { favoriteActions } from './favorites.svelte'
	import { listing } from './model'

	let {
		projects,
		current,
		session,
		zh,
		go,
	}: {
		projects: Project[]
		current: number | null
		session: Session
		zh: boolean
		go: (event: MouseEvent, url: string) => void
	} = $props()
	const preferences = untrack(() => choices.get(session))
	const actions = untrack(() => favoriteActions(session))
	const label = $derived(zh ? '个人筛选' : 'Saved filters')
	const panel = $props.id()
	let root = $state<HTMLElement>()
	let heading = $state<HTMLButtonElement>()
	let failedId: number | undefined
	let records = $derived(listing(projects, '').filter((row) => actions.visible(row.id)))
	let open = $state(preferences?.open ?? true)
	let page = $state(preferences?.page)
	let count = $derived(Math.max(1, Math.ceil(records.length / pageSize)))
	let initial = $derived(Math.max(0, Math.floor(records.findIndex((row) => row.id === current) / pageSize)))
	let shown = $derived(Math.min(page ?? initial, count - 1))
	let rows = $derived(records.slice(shown * pageSize, (shown + 1) * pageSize))
	let problem = $derived(actions.message(zh))

	function remember() {
		choices.set(session, { open, page: shown })
	}
	function turn(next: number) {
		if (next < 0 || next >= count) return
		page = next
		remember()
	}
	async function locate(id?: number) {
		await tick()
		if (session.signal.aborted || !root?.isConnected || !open) return
		const index = records.findIndex((row) => row.id === id)
		if (index >= 0) turn(Math.floor(index / pageSize))
		await tick()
		if (document.activeElement === document.body)
			(root.querySelector<HTMLButtonElement>('[data-filter-star="' + id + '"]') ?? heading)?.focus()
	}
	async function toggle(row: Project, trigger: HTMLButtonElement) {
		if (actions.disabled(row.id!)) return
		const focused = document.activeElement === trigger
		const updated = await actions.toggle(row)
		if (!updated && !session.signal.aborted) failedId = row.id
		if (updated || focused) await locate(row.id)
	}
	async function refresh(trigger: HTMLButtonElement) {
		const focused = document.activeElement === trigger
		if (!(await actions.refresh())) return
		if (focused) await locate(failedId)
		failedId = undefined
	}
</script>

{#if records.length || problem}
	<section bind:this={root} aria-label={label}>
		<button
			class="action filter-heading"
			bind:this={heading}
			aria-expanded={open}
			aria-controls={panel}
			onclick={() => {
				open = !open
				remember()
			}}
		>
			{label}
			{#if open}<ChevronDown size={16} />{:else}<ChevronRight size={16} />{/if}
		</button>
		{#if open}
			<div id={panel}>
				{#each rows as row (row.id)}
					{const href = $derived(projectURL(row, session.user.settings))}
					<div class="filter-row">
						<a
							class="filter-link"
							{href}
							aria-current={current === row.id ? 'page' : undefined}
							onclick={(event) => go(event, href)}
						>
							{row.title}
						</a>
						<button
							class="icon-key star"
							aria-label={(zh ? '收藏筛选 · ' : 'Favorite filter · ') + row.title}
							aria-pressed={!!row.is_favorite}
							aria-disabled={actions.disabled(row.id!)}
							aria-busy={actions.busy === row.id}
							data-filter-star={row.id}
							onclick={(event) => toggle(row, event.currentTarget)}
						>
							<Star size={16} fill={row.is_favorite ? 'currentColor' : 'none'} />
						</button>
					</div>
				{/each}
				{#if count > 1}
					<div class="filter-pagination">
						<button
							class="icon-key"
							aria-label={zh ? '上一页筛选' : 'Previous filters'}
							aria-disabled={shown === 0}
							onclick={() => turn(shown - 1)}
						>
							<ChevronLeft size={16} />
						</button>
						<span role="status">{shown + 1} / {count}</span>
						<button
							class="icon-key"
							aria-label={zh ? '下一页筛选' : 'Next filters'}
							aria-disabled={shown + 1 === count}
							onclick={() => turn(shown + 1)}
						>
							<ChevronRight size={16} />
						</button>
					</div>
				{/if}
				{#if problem}
					<div class="filter-error" role="alert">
						<p>{problem}</p>
						<button
							class="action"
							disabled={!!actions.busy || actions.reloading}
							onclick={(event) => refresh(event.currentTarget)}
						>
							{zh ? '刷新筛选' : 'Refresh filters'}
						</button>
					</div>
				{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	section {
		margin-block: 8px;
		border-block-start: 1px solid var(--line);
	}
	.filter-heading,
	.filter-row,
	.filter-pagination {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.filter-heading {
		width: 100%;
		min-block-size: 44px;
	}
	.filter-row a {
		min-inline-size: 0;
		flex: 1;
		overflow-wrap: anywhere;
	}
	.star,
	.filter-pagination button {
		width: 44px;
		height: 44px;
		flex: none;
	}
	[aria-disabled='true'] {
		opacity: 0.55;
	}
	.filter-pagination {
		font-family: var(--mono);
		font-size: 0.8rem;
	}
	.filter-error p {
		margin: 0.3rem 0;
		font-size: 0.8rem;
		overflow-wrap: anywhere;
	}
</style>
