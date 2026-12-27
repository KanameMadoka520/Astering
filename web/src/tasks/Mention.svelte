<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { possibleAssignees } from './reader'
	import type { Session } from '../core/session'
	import type { User } from '@sdk/types.gen'
	let {
		session,
		project,
		zh,
		choose,
		disabled,
	}: { session: Session; project: number; zh: boolean; choose: (user: User) => void; disabled: boolean } =
		$props()
	let find = $state(''),
		query = $state('')
	$effect(() => {
		const value = find.trim()
		const t = setTimeout(() => (query = value), 150)
		return () => clearTimeout(t)
	})
	const people = createQuery(() =>
		possibleAssignees(session.client, project, query, !disabled && project > 0),
	)
</script>

<div class="mention">
	<input
		type="search"
		bind:value={find}
		{disabled}
		aria-label={zh ? '搜索要提及的成员' : 'Find a member to mention'}
		placeholder={zh ? '查找项目成员' : 'Search project members'}
	/>
	{#if people.isError}
		<button class="action" type="button" onclick={() => people.refetch()}>
			{zh ? '重试加载成员' : 'Retry loading members'}
		</button>
	{:else if !people.data || query !== find.trim()}
		<span role="status">{zh ? '正在查找…' : 'Searching…'}</span>
	{:else}
		{#each people.data as user (user.id)}
			{#if user.username}
				<button type="button" {disabled} onclick={() => choose(user)}>
					<strong>{user.name ?? ''}</strong> @{user.username}
				</button>
			{/if}
		{:else}
			<span role="status">{zh ? '没有找到成员' : 'No matching members'}</span>
		{/each}
	{/if}
</div>

<style>
	.mention {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		max-height: min(20rem, 36dvh);
		overflow-y: auto;
		gap: 0.2rem;
		border: 1px solid var(--line);
		background: var(--surface);
		padding: 0.5rem;
		margin-block: 0.5rem;
	}
	input,
	button {
		background: var(--surface);
		color: inherit;
		border: none;
		text-align: start;
		padding: 0.55rem;
		min-height: 44px;
		font: inherit;
		overflow-wrap: anywhere;
		min-width: 0;
	}
	input {
		position: sticky;
		top: 0;
		background: var(--paper);
		font-size: 1rem;
	}
	button:hover,
	button:focus-visible {
		background: var(--paper);
	}
</style>
