<script lang="ts">
	import { ChevronLeft, ChevronRight } from '@lucide/svelte'
	import type { Project } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import { projectURL } from '../core/navigation.svelte'
	import { railPage, railSize } from './rail'
	let {
		projects,
		current,
		settings,
		zh,
		go,
	}: {
		projects: Project[]
		current: number | undefined
		settings: Session['user']['settings']
		zh: boolean
		go: (e: MouseEvent, url: string) => void
	} = $props()
	let query = $state('')
	let selected = $state<number>()
	let page = $derived(railPage(projects, current, query, selected))
	let links = $state<HTMLElement>()
	function search(event: KeyboardEvent) {
		if (event.isComposing || event.keyCode === 229 || !links || !page.count) return
		const first = links.querySelector('a')
		if (event.key === 'ArrowDown' || event.key === 'Enter') {
			event.preventDefault()
			if (event.key === 'Enter' && page.count === 1) first?.click()
			else first?.focus()
		}
	}
</script>

<section class="shortcuts" aria-label={zh ? '项目快捷入口' : 'Project shortcuts'}>
	{#if projects.length > railSize || query}
		<input
			type="search"
			aria-label={zh ? '在项目中查找' : 'Find a project'}
			placeholder={zh ? '名称、标识或编号' : 'Name or identifier'}
			value={query}
			oninput={(e) => {
				selected = 0
				query = e.currentTarget.value
			}}
			onkeydown={search}
		/>
		<div class="pages">
			<button
				class="icon-key"
				aria-label={zh ? '上一页项目' : 'Previous projects'}
				aria-disabled={page.selected === 0}
				onclick={() => (selected = Math.max(page.selected - 1, 0))}
			>
				<ChevronLeft size={17} />
			</button>
			<span role="status">
				{page.count ? page.selected + 1 + ' / ' + page.pages : zh ? '没有匹配项' : 'No match'}
			</span>
			<button
				class="icon-key"
				aria-label={zh ? '下一页项目' : 'Next projects'}
				aria-disabled={page.selected === page.pages - 1}
				onclick={() => (selected = Math.min(page.selected + 1, page.pages - 1))}
			>
				<ChevronRight size={17} />
			</button>
		</div>
	{/if}
	<div bind:this={links}>
		{#each page.rows as p (p.id)}
			{const href = $derived(projectURL(p, settings))}
			<a
				aria-current={current === p.id ? 'page' : undefined}
				data-project-drop={p.id && p.id > 0 && !p.is_archived && (p.max_permission ?? 0) >= 1
					? p.id
					: undefined}
				{href}
				onclick={(e) => go(e, href)}
			>
				<span>{p.identifier || '#' + p.id}</span>{p.title}
			</a>
		{/each}
	</div>
</section>

<style>
	.shortcuts a:global([data-dropping]) {
		outline: 2px solid var(--ink);
		background: var(--accent);
		color: var(--hot);
	}
	section {
		margin: 8px 0;
		border-top: 1px solid var(--line);
		padding-top: 8px;
	}
	input {
		width: 100%;
		padding: 8px 10px;
		border: 1px solid var(--line);
		color: var(--ink);
		background: var(--surface);
		font-size: 1rem;
	}
	.pages {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font: 600 0.79rem var(--mono);
		color: var(--muted);
	}
	.pages button {
		width: 44px;
		height: 44px;
	}
	.pages [aria-disabled='true'] {
		opacity: 0.5;
	}
	a {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 10px;
		overflow-wrap: anywhere;
		line-height: 1.28;
		padding: 12px;
		min-height: 44px;
		text-decoration: none;
		font-size: 0.94rem;
		font-weight: 650;
	}
	a:hover,
	a[aria-current] {
		background: var(--dim);
	}
	a span {
		font: 500 0.68rem var(--mono);
		color: var(--muted);
	}
</style>
