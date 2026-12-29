<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import type { PanelProps } from '../access'
	import { adminFailure, users } from './service'

	let {
		session,
		zh,
		value = $bindable(),
		select,
	}: Pick<PanelProps, 'session'> & {
		zh: boolean
		value: string
		select: (id: number, username: string) => void
	} = $props()
	let editing = $state(false),
		composing = $state(false),
		search = $state('')
	const term = $derived(
		editing && !composing && !/^\d+$/.test(value.trim()) ? value.trim().replace(/^@/, '') : '',
	)
	$effect(() => {
		const next = term
		search = ''
		if (!next) return
		const timer = setTimeout(() => (search = next), 220)
		return () => clearTimeout(timer)
	})
	const results = createQuery(() => users(session, 1, search, !!search && search === term))
</script>

<div class="account-search">
	<label>
		{zh ? '项目所有者' : 'Project owner'}
		<input
			type="search"
			name="project-owner"
			bind:value
			maxlength="250"
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			placeholder={zh ? '用户名、邮箱或编号' : 'Username, email or ID'}
			oncompositionstart={() => (composing = true)}
			oncompositionend={() => (composing = false)}
			oninput={() => (editing = true)}
			onfocus={() => (editing = true)}
			onkeydown={(e) => {
				if (e.key === 'Escape' && !e.isComposing && term) {
					e.preventDefault()
					e.stopPropagation()
					editing = false
				}
			}}
		/>
	</label>
	{#if term}
		<div class="matching">
			{#if search !== term || results.isFetching}
				<span role="status">{zh ? '正在查找用户…' : 'Looking up users…'}</span>
			{:else if results.isError}
				<span role="alert">{adminFailure(results.error, zh)}</span>
				<button type="button" class="action" onclick={() => results.refetch()}>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			{:else}
				{#each results.data?.items ?? [] as row (row.id)}
					{#if row.id && row.username}
						<button
							type="button"
							class="action"
							onclick={() => {
								if (!row.id || !row.username || search !== term) return
								editing = false
								select(row.id, row.username)
							}}
						>
							@{row.username} · #{row.id}
						</button>
					{/if}
				{:else}
					<span role="status">{zh ? '没有匹配的用户' : 'No matching users'}</span>
				{/each}
				{#if (results.data?.total_pages ?? 0) > 1}
					<small>
						{zh ? '只显示前 20 项，请输入更完整的用户名。' : 'Showing the first 20. Narrow your search.'}
					</small>
				{/if}
			{/if}
		</div>
	{/if}
</div>

<style>
	.account-search {
		grid-column: 1;
		min-width: 0;
	}
	.matching {
		display: grid;
		max-height: min(13rem, 34dvh);
		overflow-y: auto;
		border: 1px solid var(--line);
		margin-block-start: 4px;
		background: var(--surface);
		overscroll-behavior: contain;
	}
	.matching :is(span, small) {
		padding: 8px;
	}
	.matching button {
		text-align: start;
		justify-content: flex-start;
		overflow-wrap: anywhere;
		white-space: normal;
		height: auto;
	}
	@container (max-width: 46rem) {
		.account-search {
			grid-column: 1/-1;
		}
	}
</style>
