<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { Search, X } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import { tasks, people } from './service'
	let {
		session,
		zh,
		label,
		kind = 'task',
		value,
		choose,
	}: {
		session: Session
		zh: boolean
		label: string
		kind?: 'task' | 'user'
		value: string
		choose: (id: number, name: string) => void
	} = $props()
	let input = $state(''),
		q = $state('')
	let fetching = $derived(q !== '' && q === input.trim() && !value)
	const projects = createQuery(() => ({ ...tasks(session, q), enabled: kind === 'task' && fetching }))
	const users = createQuery(() => ({ ...people(session, q), enabled: kind === 'user' && fetching }))
	let source = $derived(kind === 'task' ? projects : users)
	function reset() {
		input = q = ''
	}
</script>

<div class="field">
	{#if value}<div class="select">
			<span>{label} · {value}</span><button
				class="icon-key"
				aria-label={(zh ? '清除' : 'Clear ') + label}
				onclick={() => {
					reset()
					choose(0, '')
				}}
			>
				<X size={15} />
			</button>
		</div>
	{:else}<form
			onsubmit={(e) => {
				e.preventDefault()
				q = input.trim()
			}}
		>
			<input type="search" aria-label={label} placeholder={label} bind:value={input} autocomplete="off" />
			<button class="action frame" disabled={!input.trim()}>
				<Search size={16} />{zh ? '查找' : 'Search'}
			</button>
		</form>{/if}
	{#if fetching}
		{#if source.isError}<button class="action frame" onclick={() => source.refetch()}>
				{zh ? '重新查找' : 'Retry'}
			</button>
		{:else if source.data}<div class="options">
				{#each source.data as row (row.id)}
					<button
						onclick={() => {
							reset()
							choose(row.id, 'username' in row ? row.username : row.name)
						}}
					>
						#{row.id} · {row.name}{'username' in row ? ' @' + row.username : ''}
					</button>
				{:else}<span>{zh ? '没有匹配项' : 'No matches'}</span>{/each}
			</div>
		{:else}<p role="status">{zh ? '正在查找…' : 'Searching…'}</p>{/if}
	{/if}
</div>

<style>
	form,
	.select {
		display: flex;
		gap: 6px;
		align-items: center;
		justify-content: space-between;
	}
	input {
		flex: 1;
		min-width: 0;
	}
	.options {
		display: grid;
		max-height: 14rem;
		overflow: auto;
	}
	.options button,
	.select {
		font-size: 0.875rem;
		overflow-wrap: anywhere;
		min-height: 42px;
		text-align: start;
		padding: 4px 8px;
		background: var(--paper);
		color: var(--ink);
		border-bottom: 1px solid var(--line);
	}
	.options button:hover {
		color: var(--blue);
	}
</style>
