<script lang="ts">
	import { onMount } from 'svelte'
	import { Eye, ListFilter } from '@lucide/svelte'
	import type { Lang } from './types'

	let {
		lang,
		kind,
		dismiss,
	}: {
		lang: Lang
		kind: 'kanban' | 'list' | 'table' | 'gantt'
		dismiss: () => void
	} = $props()
	let dialog: HTMLDialogElement
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(zh ? '隐私截图预览' : 'Private screenshot preview')
	let samples = $derived(
		zh ? ['示例任务', '整理材料', '检查进度'] : ['Example task', 'Gather materials', 'Review progress'],
	)
	let stages = $derived(zh ? ['待办', '进行中', '已完成'] : ['To do', 'In progress', 'Done'])

	onMount(() => {
		dialog.showModal()
		return () => dialog.close()
	})
</script>

<dialog
	bind:this={dialog}
	aria-label={title}
	oncancel={(event) => {
		event.preventDefault()
		dismiss()
	}}
	onkeydown={(event) => event.stopPropagation()}
>
	<header>
		<p>{title}</p>
		<button class="ba-control ba-solid" onclick={dismiss}>
			<Eye size={16} />{zh ? '恢复真实内容' : 'Restore real content'}
		</button>
	</header>
	<div class="sample">
		<div class="sample-heading">
			<h2>{zh ? '示例项目' : 'Example project'}</h2>
			<span><ListFilter size={16} />{zh ? '排序' : 'Sort'}</span>
		</div>
		{#if kind === 'kanban'}
			<div class="lanes">
				{#each samples as sample, i}
					<section>
						<h3>{stages[i]}</h3>
						<p>{sample}</p>
					</section>
				{/each}
			</div>
		{:else if kind === 'table'}
			<table>
				<thead>
					<tr>
						<th scope="col">{zh ? '任务' : 'Task'}</th>
						<th scope="col">{zh ? '状态' : 'Status'}</th>
					</tr>
				</thead>
				<tbody>
					{#each samples as sample, i}
						<tr><td>{sample}</td><td>{stages[i]}</td></tr>
					{/each}
				</tbody>
			</table>
		{:else}
			<ul class={{ gantt: kind === 'gantt' }}>
				{#each samples as sample}
					<li>
						{sample}{#if kind === 'gantt'}<span aria-hidden="true"></span>{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</dialog>

<style>
	dialog {
		position: fixed;
		inset: 0;
		margin: 0;
		padding: 0;
		width: 100%;
		height: 100dvh;
		max-width: none;
		max-height: none;
		border: 0;
		color: var(--ink);
		background: var(--paper);
		opacity: 1;
		animation: none;
		transition: none;
	}
	dialog::backdrop {
		background: var(--paper);
	}
	header,
	.sample-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
	}
	header {
		position: sticky;
		top: 0;
		z-index: 1;
		padding: 0.75rem clamp(0.75rem, 3vw, 2rem);
		border-bottom: 1px solid var(--line);
		background: var(--surface);
	}
	header p {
		margin: 0;
		font-weight: 650;
	}
	header button {
		flex-shrink: 0;
		min-height: 44px;
	}
	.sample {
		max-width: 76rem;
		margin: 0 auto;
		padding: clamp(0.75rem, 3vw, 2rem);
	}
	.sample-heading {
		margin-bottom: 1rem;
	}
	.sample-heading h2 {
		margin: 0;
		font-size: clamp(1.25rem, 3vw, 2rem);
	}
	.sample-heading span {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.4rem 0.65rem;
		border: 1px solid var(--line);
	}
	.lanes {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(13rem, 100%), 1fr));
		gap: 0.75rem;
	}
	.lanes section {
		padding: 0.65rem;
		border: 1px solid var(--line);
	}
	.lanes h3 {
		margin: 0 0 0.65rem;
		font-size: 1rem;
	}
	.lanes p,
	li,
	td,
	th {
		margin: 0;
		padding: 0.75rem;
		background: var(--surface);
		border-bottom: 1px solid var(--line);
		text-align: start;
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	table {
		width: 100%;
		border-collapse: collapse;
	}
	.gantt li {
		display: grid;
		grid-template-columns: minmax(7.5rem, 1fr) 2fr;
		align-items: center;
		gap: 0.75rem;
	}
	.gantt li span {
		width: 50%;
		height: 0.8rem;
		background: var(--accent);
	}
	.gantt li:nth-child(2) span {
		margin-inline-start: 20%;
	}
	.gantt li:nth-child(3) span {
		margin-inline-start: 45%;
	}
</style>
