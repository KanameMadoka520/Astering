<script lang="ts">
	import { ArrowUpRight, ChevronLeft, ChevronRight, LayoutGrid, FileText } from '@lucide/svelte'
	import { COMPASS_KINDS } from './constants'
	import { kindName, pad, type Entry, type Book } from './model'
	import { untrack } from 'svelte'

	let {
		zh,
		selected,
		total,
		choose,
		change,
		rows,
		scope,
		resume,
		read,
		failed,
	}: {
		zh: boolean
		selected: Book['kind']
		total?: number
		choose: (i: number) => void
		change: (kind: Book['kind']) => void
		rows: Entry[]
		scope: string
		resume?: number
		read: (id: number) => void
		failed: boolean
	} = $props()
	const title = $props.id()
	let marked = $state(untrack(() => ({ scope, id: resume })))
	let index = $derived(
		marked.scope === scope
			? Math.max(
					0,
					rows.findIndex((row) => row.id === marked.id),
				)
			: 0,
	)
	let current = $derived(rows[index])
	// Use a three-entry window around the current preview. These buttons
	// are page-local, so changing the selection never fetches an article.
	let nearby = $derived.by(() => {
		const start = Math.max(0, Math.min(index - 1, rows.length - 3))
		return rows
			.slice(start, start + 3)
			.map((row, offset) => ({ row, at: start + offset }))
			.filter((item) => item.at !== index)
	})
	let group = $state<HTMLDivElement>()
	let readButton = $state<HTMLButtonElement>()
	const returning = untrack(() => ({ scope, id: resume }))
	let restored = false
	$effect(() => {
		if (restored || !returning.id) return
		if (scope !== returning.scope) {
			restored = true
			return
		}
		if (returning.id !== current?.id || !readButton) return
		restored = true
		if (document.activeElement === document.body) {
			readButton.focus({ preventScroll: true })
			readButton.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
		}
	})
	const step = (n: number) => {
		const row = rows[index + n]
		if (row) marked = { scope, id: row.id }
	}
	function navigate(event: KeyboardEvent, i: number) {
		if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || !group) return
		const next = event.key === 'ArrowRight' ? i + 1 : event.key === 'ArrowLeft' ? i - 1 : undefined
		if (next === undefined) return
		event.preventDefault()
		const buttons = group.querySelectorAll('button')
		buttons[(next + buttons.length) % buttons.length]?.focus()
	}
</script>

<div class="key">
	<div class="heading">
		<h2>{zh ? '星轨索引' : 'Orbit index'}</h2>
		<span class="digits">{total ?? '…'} {zh ? '篇匹配' : 'matching'}</span>
	</div>
	<div class="selectors" bind:this={group}>
		{#each COMPASS_KINDS as k, i}
			<button aria-pressed={selected === k} onclick={() => choose(i)} onkeydown={(e) => navigate(e, i)}>
				<i>{pad(i + 1)}</i>{kindName(k, zh)}
			</button>
		{/each}
		<button
			aria-pressed={!selected}
			onclick={() => change('')}
			onkeydown={(e) => navigate(e, COMPASS_KINDS.length)}
		>
			<LayoutGrid size={14} />{zh ? '全部' : 'All'}
		</button>
	</div>
	<div class="preview">
		<div class="read" data-lens-entry={current?.id}>
			<div class="copy" aria-live="polite" aria-atomic="true">
				{#if current}
					<small>
						<i>{pad(COMPASS_KINDS.indexOf(current.kind) + 1)}</i>{kindName(
							current.kind,
							zh,
						)}{#if current.category}<span> / {current.category}</span>{/if}
					</small>
					<strong id={title} dir="auto">{current.title}</strong>
					{#if current.excerpt || current.quote || current.subtitle}<span class="excerpt" dir="auto">
							{current.excerpt || current.quote || current.subtitle}
						</span>
					{:else if current.image_count}<span class="excerpt">
							{current.image_count}
							{zh ? '张图片' : 'images'}
						</span>{/if}
				{:else}
					<p>
						{failed
							? zh
								? '读取失败，请在书库重试。'
								: 'Could not load. Retry in the library.'
							: total === undefined
								? zh
									? '正在读取书库…'
									: 'Loading writings…'
								: zh
									? '没有匹配的条目。'
									: 'No entries match this view.'}
					</p>
				{/if}
			</div>
			{#if current}
				<button class="full" bind:this={readButton} aria-describedby={title} onclick={() => read(current.id)}>
					{zh ? '阅读全文' : 'Read entry'}<ArrowUpRight size={17} aria-hidden="true" />
				</button>
			{/if}
		</div>
	</div>
	{#if current && rows.length > 1}
		{#if nearby.length}
			<div class="nearby">
				{#each nearby as item}
					<button
						data-lens-option={item.row.id}
						aria-label={(zh ? '预览 ' : 'Preview ') + item.row.title}
						title={item.row.title}
						onclick={() => step(item.at - index)}
					>
						<FileText size={14} />
						<span dir="auto">{item.row.title}</span>
					</button>
				{/each}
			</div>
		{/if}
		<div class="steps">
			<button
				class="jump"
				aria-label={zh ? '上一篇预览' : 'Previous preview'}
				aria-disabled={index === 0}
				onclick={() => step(-1)}
			>
				<ChevronLeft size={17} />
			</button>
			<span class="digits" title={zh ? '当前页预览' : 'Preview on this page'}>
				{pad(index + 1)} / {pad(rows.length)}
			</span>
			<button
				class="jump"
				aria-label={zh ? '下一篇预览' : 'Next preview'}
				aria-disabled={index === rows.length - 1}
				onclick={() => step(1)}
			>
				<ChevronRight size={17} />
			</button>
		</div>
	{/if}
</div>

<style>
	.key {
		container: reading / inline-size;
		position: relative;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 13px;
		padding: clamp(16px, 1.9cqw, 30px);
		color: var(--ink);
		background: var(--surface);
		border-inline-start: 5px solid var(--cs-hot);
	}
	.key::after {
		content: '';
		position: absolute;
		left: -5px;
		bottom: 9%;
		width: 5px;
		height: 20%;
		background: repeating-linear-gradient(130deg, var(--cs-deep) 0 2px, transparent 2px 6px);
	}
	.heading,
	.steps,
	.selectors button,
	.read small,
	.full,
	.jump {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.heading {
		justify-content: space-between;
		flex-wrap: wrap;
		border-top: 3px solid var(--ink);
		padding-top: 9px;
	}
	h2 {
		margin: 0;
		letter-spacing: -0.02em;
		font-size: 1.32rem;
	}
	.digits {
		font: 550 0.77rem var(--mono);
		color: var(--muted);
	}
	.selectors {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 4px;
	}
	button {
		text-align: start;
	}
	button:focus-visible {
		outline-offset: -3px;
	}
	.selectors button,
	.jump {
		padding: 6px 12px;
		font-size: 0.84rem;
		font-weight: 650;
		border: 1px solid var(--line);
		min-height: 38px;
		min-width: 0;
	}
	i {
		flex: none;
		font: 650 0.75rem var(--mono);
		white-space: nowrap;
	}
	.selectors button[aria-pressed='true'] {
		background: var(--cs-deep);
		color: var(--cs-hot);
		border-color: var(--cs-deep);
	}
	.selectors button:hover,
	.jump:hover {
		border-color: var(--ink);
	}
	.preview {
		flex: 1;
		display: flex;
		border-top: 1px solid var(--line);
		padding-top: 12px;
		min-width: 0;
	}
	.read {
		width: 100%;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: start;
		gap: 10px;
	}
	.copy {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.read small {
		white-space: nowrap;
		color: var(--muted);
		font-size: 0.76rem;
		font-weight: 600;
	}
	.read small span {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.read strong,
	.excerpt {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.read strong {
		font: 740 clamp(1.13rem, 1.5cqw, 1.45rem)/1.4 var(--book);
		line-clamp: 2;
		-webkit-line-clamp: 2;
	}
	.excerpt {
		font: 400 0.9rem/1.66 var(--book);
		line-clamp: 3;
		-webkit-line-clamp: 3;
		color: var(--muted);
	}
	.nearby {
		display: flex;
		gap: 10px;
	}
	.nearby button {
		display: flex;
		align-items: center;
		gap: 5px;
		flex: 1;
		min-width: 0;
		min-height: 36px;
		padding: 4px 0;
		border-top: 1px solid var(--line);
		font-size: 0.81rem;
		font-weight: 550;
	}
	.nearby button:hover {
		border-color: var(--ink);
		text-decoration: underline;
	}
	.nearby :global(svg) {
		flex: none;
		color: var(--muted);
	}
	.nearby span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	@container reading (width < 17rem) {
		.nearby {
			display: none;
		}
	}
	.steps {
		gap: 5px;
		flex-wrap: wrap;
	}
	.steps button {
		justify-content: center;
		min-height: 40px;
	}
	.jump {
		width: 40px;
		padding: 0;
	}
	.jump[aria-disabled='true'] {
		color: var(--muted);
		border-color: var(--line);
		cursor: default;
	}
	.full {
		font-weight: 700;
		padding: 6px 12px;
		min-height: 44px;
		min-width: 44px;
		justify-self: start;
		color: var(--cs-deep);
		background: var(--cs-hot);
	}
	.full :global(svg) {
		flex: none;
	}
	.full:hover {
		text-decoration: underline;
	}
	@media (pointer: coarse) {
		.nearby button,
		.steps button,
		.selectors button {
			min-height: 44px;
		}
		.jump {
			width: 44px;
		}
	}
	@container compass (max-width:820px) {
		.nearby {
			display: none;
		}
		.key {
			border-inline-start: 0;
			border-top: 3px solid var(--cs-hot);
			padding: 10px 12px 12px;
			gap: 8px;
		}
		.key::after {
			content: none;
		}
		.heading {
			border: 0;
			padding: 0;
		}
		h2 {
			font-size: 1rem;
		}
		.selectors {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 3px;
		}
		.selectors button {
			padding-inline: 5px;
			font-size: 0.81rem;
			min-height: 44px;
			gap: 5px;
		}
		.preview {
			padding-top: 7px;
		}
		.copy {
			gap: 4px;
		}
		.read small {
			display: none;
		}
		.read strong {
			font-size: 1.06rem;
		}
		.excerpt {
			font-size: 0.83rem;
			line-height: 1.45;
			line-clamp: 2;
			-webkit-line-clamp: 2;
		}
	}
	@container reading (width < 21rem) {
		.selectors {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.steps {
			gap: 4px;
		}
		.full {
			font-size: 0.84rem;
			padding-inline: 8px;
		}
		.steps .digits {
			font-size: 0.72rem;
		}
	}
	@container reading (width < 15rem) {
		.selectors {
			grid-template-columns: minmax(0, 1fr);
		}
		.read {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (forced-colors: active) {
		.selectors button[aria-pressed='true'] {
			border: 2px solid Highlight;
			text-decoration: underline;
		}
	}
</style>
