<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import {
		ChartGantt,
		Check,
		Clock3,
		Eye,
		GitBranch,
		GripVertical,
		Kanban,
		ListChecks,
		ListFilter,
		ShieldCheck,
		Table2,
	} from '@lucide/svelte'
	import { exampleTasks } from './exampleTasks'
	import Survey from './Survey.svelte'
	import type { Lang } from './types'

	// Do not accept a session, board, task, theme image or user-defined label.
	// Even the number of columns and rows belongs to this fictional project.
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
	let viewName = $derived(
		{
			kanban: zh ? '看板' : 'Board',
			list: zh ? '列表' : 'List',
			table: zh ? '表格' : 'Table',
			gantt: zh ? '甘特图' : 'Gantt',
		}[kind],
	)
	const icon = { kanban: Kanban, list: ListChecks, table: Table2, gantt: ChartGantt }
	const ViewIcon = $derived(icon[kind])
	const stages = $derived(
		zh ? ['待办', '进行中', '待复核', '已完成'] : ['To do', 'In progress', 'In review', 'Done'],
	)
	const days = $derived(
		zh
			? ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
			: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
	)
	const labels = $derived(zh ? ['野外观测', '制图', '资料'] : ['Fieldwork', 'Mapping', 'Archive'])
	const tasks = $derived(exampleTasks(zh))
	const lanes = $derived(
		stages.map((name, i) => ({ name, items: tasks.filter((task) => task.status === i) })),
	)
	type Sample = (typeof tasks)[number]

	onMount(() => {
		dialog.showModal()
		return () => dialog.close()
	})
</script>

{#snippet tick(task: Sample)}
	<span class={['tick', { checked: task.status === 3 }]} aria-hidden="true">
		{#if task.status === 3}<Check size={14} strokeWidth={3} />{/if}
	</span>
{/snippet}
{#snippet due(task: Sample)}
	<span class="due"><Clock3 size={13} />{days[task.end - 1]} {task.time}</span>
{/snippet}
{#snippet tag(task: Sample)}
	<span class={['tag', { blue: task.label === 1, gold: task.label === 0 }]}>{labels[task.label]}</span>
{/snippet}
{#snippet meter(percent: number)}
	<span class="meter"><i aria-hidden="true" style:--value={percent + '%'}></i>{percent}%</span>
{/snippet}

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
		<p><ShieldCheck size={18} />{title}</p>
		<span>{zh ? '仅展示示例数据' : 'Sample data only'}</span>
		<button class="ba-control ba-solid" onclick={dismiss}>
			<Eye size={16} />{zh ? '恢复真实内容' : 'Restore real content'}
		</button>
	</header>
	<div class="sample-heading">
		<div class="identity">
			<h2 class="ba-project">{zh ? '示例项目' : 'Example project'}</h2>
			<b>RIG</b>
		</div>
		<span class="mode"><ViewIcon size={16} />{viewName}</span>
		<span class="summary">{zh ? '已完成' : 'Completed'} <b>{lanes[3].items.length} / {tasks.length}</b></span>
		<span class="order"><ListFilter size={16} />{localize('project.list.sort', zh ? '排序' : 'Sort')}</span>
	</div>
	<div class="ba-layout sample" data-example-view={kind}>
		<Survey />
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users need a focus target for native scrolling) -->
		<div
			class={['pan', { sheet: kind === 'table' || kind === 'gantt' }]}
			aria-label={viewName}
			role="region"
			tabindex="0"
		>
			{#if kind === 'kanban'}
				<div class="lanes">
					{#each lanes as lane, i}
						<section>
							<div class="route" aria-hidden="true"><i></i><b>0{i + 1}</b>{lane.name}</div>
							<h3><b>0{i + 1}</b>{lane.name}<small>{lane.items.length}</small></h3>
							{#each lane.items as task}
								<article>
									{#if task === tasks[0]}
										<div class="print" aria-hidden="true">
											<svg viewBox="0 0 320 96" preserveAspectRatio="xMidYMid slice">
												<path d="M0 75 84 21 115 38 181 7 280 60 320 49V96H0Z" fill="#cad2d5" />
												<path d="M0 93 96 42 110 56 181 7 144 54 192 42 320 79V96H0Z" fill="#89979c" />
												<path d="M0 64 77 80 165 51 215 68 268 49 320 68V96H0Z" fill="#344349" />
												<path d="M0 84 117 64 185 85 320 56V96H0Z" fill="#192327" />
												<path
													d="M8 87 85 70 127 72 165 51 196 58 256 35"
													stroke="white"
													fill="none"
													stroke-dasharray="3 3"
												/>
												<path d="M256 12V58M233 35H279" stroke="#17191c" />
												<path d="M256 25 266 35 256 45 246 35Z" fill="var(--accent)" stroke="#17191c" />
											</svg>
											<strong>RIG / 01</strong>
										</div>
									{/if}
									<div class="body">
										<div class="subject">
											{@render tick(task)}<strong class={{ done: i === 3 }}>{task.title}</strong><GripVertical
												size={15}
											/>
										</div>
										{#if task === tasks[3]}
											<span class="parent"><GitBranch size={13} />{tasks[2].title}</span>
										{/if}
										<div class="facts"><b>{task.id}</b>{@render due(task)}</div>
										<div class="facts">
											{@render tag(task)}{#if task.progress > 0 && task.progress < 100}{@render meter(
													task.progress,
												)}{/if}
										</div>
									</div>
								</article>
							{/each}
						</section>
					{/each}
				</div>
			{:else if kind === 'list'}
				<ul>
					{#each tasks as task}
						<li>
							{@render tick(task)}
							<div>
								<strong class={{ done: task.status === 3 }}>{task.title}</strong>
								<div class="facts"><b>{task.id}</b>{stages[task.status]}</div>
							</div>
							{@render tag(task)}
							{@render due(task)}
						</li>
					{/each}
				</ul>
			{:else}
				<table class={{ gantt: kind === 'gantt' }}>
					<thead>
						<tr>
							<th scope="col">{zh ? '任务' : 'Task'}</th>
							{#if kind === 'gantt'}
								{#each days as day}<th scope="col">{day}</th>{/each}
							{:else}
								<th scope="col">{zh ? '状态' : 'Status'}</th>
								<th scope="col">{localize('quickActions.labels', zh ? '标签' : 'Labels')}</th>
								<th scope="col">{localize('task.attributes.dueDate', zh ? '截止时间' : 'Due date')}</th>
								<th scope="col">{zh ? '进度' : 'Progress'}</th>
							{/if}
						</tr>
					</thead>
					<tbody>
						{#each tasks as task}
							<tr>
								<th scope="row"><b>{task.id}</b>{task.title}</th>
								{#if kind === 'gantt'}
									{#each days as day, i}
										<td class={['day', { weekend: i > 4 }]}>
											{#if i >= task.start && i < task.end}
												<span
													class={[
														'bar',
														{ start: i === task.start, end: i === task.end - 1, finished: task.status === 3 },
													]}
													role="img"
													aria-label={day}
												></span>
											{/if}
										</td>
									{/each}
								{:else}
									<td>{stages[task.status]}</td><td>{@render tag(task)}</td><td>{@render due(task)}</td><td>
										{@render meter(task.progress)}
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</div>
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
		overflow: auto;
		overscroll-behavior: contain;
		--edge: max(var(--ba-edge), env(safe-area-inset-left), env(safe-area-inset-right));
	}
	dialog[open] {
		display: flex;
		flex-direction: column;
	}
	/* Measure the inner rows. Chromium can keep an open top-layer dialog's
	   original font metrics when the user changes the text size. */
	header,
	.sample-heading,
	.sample {
		container: preview / inline-size;
	}
	dialog::backdrop {
		background: var(--paper);
	}
	header,
	header p,
	.sample-heading,
	.mode,
	.order,
	.summary,
	.route,
	h3,
	.subject,
	.due,
	.tag,
	.meter,
	.parent,
	.facts {
		display: flex;
		align-items: center;
		gap: 0.45rem;
	}
	header,
	.sample-heading {
		padding: 0.32rem var(--edge);
		background: var(--surface);
		border-bottom: 1px solid var(--line);
		flex: none;
	}
	header {
		position: sticky;
		top: 0;
		z-index: 3;
		gap: 0.9rem;
		padding-top: calc(0.25rem + env(safe-area-inset-top));
	}
	header p {
		margin: 0;
		font-size: 0.95rem;
		font-weight: 720;
		line-height: 1.2;
	}
	header :global(svg) {
		flex: none;
	}
	header span {
		font-size: 0.875rem;
		color: var(--muted);
		border-inline-start: 1px solid var(--line);
		padding-inline-start: 0.85rem;
	}
	header button {
		margin-inline-start: auto;
		min-height: 44px;
	}
	.sample-heading {
		gap: 1rem;
		padding-block: 0.56rem;
	}
	.identity {
		min-width: 0;
		line-height: 1.15;
	}
	h2.ba-project {
		min-height: 0;
		padding: 0;
		display: flex;
		align-items: center;
		gap: 0.3rem;
		margin: 0;
		overflow-wrap: anywhere;
	}
	b,
	.meter {
		font: 680 0.8125rem var(--ba-mono);
	}
	.identity b {
		color: var(--muted);
		padding-inline-start: 0.38rem;
		margin-inline-start: 1.35rem;
		border-left: 2px solid var(--accent);
	}
	.mode,
	.order {
		font-size: 0.875rem;
		font-weight: 680;
		flex-shrink: 0;
	}
	.mode {
		background: var(--ink);
		color: var(--surface);
		padding: 0.38rem 0.7rem;
	}
	.summary {
		flex-wrap: wrap;
		gap: 0.2rem 0.55rem;
		font-size: 0.8125rem;
		color: var(--muted);
		font-weight: 620;
	}
	.summary b {
		color: var(--ink);
		font-size: 0.9rem;
	}
	.order {
		margin-inline-start: auto;
	}
	.sample {
		position: relative;
		min-height: 12rem;
	}
	.pan {
		position: relative;
		overflow: auto;
		overscroll-behavior: contain;
		flex: 1;
		padding: 0 var(--edge) max(0.6rem, env(safe-area-inset-bottom));
		scroll-padding-inline: var(--edge);
	}
	.lanes {
		display: grid;
		grid-template-columns: repeat(4, minmax(18rem, 1fr));
		gap: var(--ba-gap);
		max-width: 94rem;
		margin-inline: auto;
	}
	/* Confine sticky table cells and their moving neighbours to the same
	   viewport. No text should slide through the left page margin. */
	.sheet {
		margin-inline: var(--edge);
		padding-inline: 0;
		scroll-padding-inline: 0;
	}
	section {
		min-width: 0;
		scroll-snap-align: start;
	}
	.route {
		position: relative;
		height: 2.4rem;
		gap: 0.25rem;
		font-size: 0.8125rem;
		font-weight: 730;
		color: var(--muted);
	}
	.route::after {
		content: '';
		flex: 1;
		height: 6px;
		background:
			linear-gradient(var(--line), var(--line)) center/100% 1px no-repeat,
			repeating-linear-gradient(90deg, var(--line) 0 1px, transparent 1px 6px);
	}
	.route i {
		width: 0.56rem;
		height: 0.56rem;
		border: 1px solid var(--muted);
		transform: rotate(45deg);
		margin: 0 0.25rem 0 0.16rem;
	}
	.route b {
		padding: 0 0.14rem;
	}
	section:first-child .route :is(i, b),
	section:first-child h3 b {
		background: var(--accent);
		color: var(--ba-hot);
	}
	h3 {
		height: 2.62rem;
		font-weight: 760;
		font-size: 1rem;
		margin: 0 0 0.63rem;
		background: var(--surface);
		border-bottom: 2px solid var(--ink);
	}
	h3 small {
		margin-inline-start: auto;
		margin-inline-end: 0.8rem;
		font: 600 0.85rem var(--ba-mono);
	}
	h3 b {
		display: grid;
		place-items: center;
		font-size: 1.2rem;
		width: 2.65rem;
		height: 100%;
	}
	h3 b,
	section:first-child h3 {
		background: var(--ink);
		color: var(--surface);
	}
	article {
		position: relative;
		background: var(--surface);
		border: 1px solid var(--line);
		box-shadow: 0 2px 3px #0000000a;
		margin-bottom: 0.6rem;
	}
	article:before {
		content: '';
		position: absolute;
		inset: 0 auto auto 0;
		border-left: 2px solid var(--line);
		height: 0.94rem;
	}
	.print {
		position: relative;
		background: #e2e8e8;
		color: #1b2225;
	}
	.print svg {
		display: block;
		width: 100%;
		height: clamp(5.5rem, 7vw, 7.25rem);
	}
	.print strong {
		position: absolute;
		top: 0.6rem;
		left: 0.72rem;
		font: 720 0.75rem var(--ba-mono);
		background: var(--accent);
		padding: 0.07rem 0.3rem;
	}
	.body {
		padding: 0.68rem 0.82rem;
	}
	.subject {
		align-items: flex-start;
		gap: 0.65rem;
	}
	.subject strong,
	li strong {
		font-weight: 710;
		line-height: 1.4;
		overflow-wrap: anywhere;
	}
	.subject :global(svg) {
		margin-top: 0.25rem;
		flex: none;
		color: var(--muted);
		margin-inline-start: auto;
	}
	.tick {
		width: 1rem;
		height: 1rem;
		border: 1px solid var(--muted);
		border-radius: 2px;
		flex: none;
		display: grid;
		place-items: center;
	}
	.subject .tick {
		margin-top: 0.2rem;
	}
	.checked {
		background: var(--ink);
		color: var(--surface);
	}
	.checked :global(svg) {
		color: inherit;
		margin: 0;
	}
	.done {
		text-decoration: line-through;
		color: var(--muted);
	}
	.parent,
	.facts,
	.due {
		font-size: 0.825rem;
		color: var(--muted);
	}
	.parent,
	.facts {
		margin-top: 0.65rem;
		flex-wrap: wrap;
		gap: 0.45rem 0.68rem;
	}
	.parent {
		padding-left: 1.62rem;
		gap: 0.32rem;
	}
	.facts b,
	tbody b {
		padding-inline: 0.25rem;
		border-inline-start: 2px solid var(--line);
		color: var(--muted);
		background: var(--paper);
	}
	.due {
		gap: 0.27rem;
		font-variant-numeric: tabular-nums;
	}
	.tag {
		width: fit-content;
		font-size: 0.75rem;
		padding: 0.1rem 0.42rem;
		font-weight: 650;
		background: var(--paper);
	}
	.tag.blue {
		background: color-mix(in srgb, var(--blue) 14%, var(--surface));
	}
	.tag.gold {
		background: color-mix(in srgb, var(--accent) 30%, var(--surface));
	}
	.meter {
		margin-inline-start: auto;
		gap: 0.55rem;
		width: 7.6rem;
		max-width: 100%;
	}
	.meter i {
		height: 0.38rem;
		flex: auto;
		background: linear-gradient(90deg, var(--ink) var(--value), var(--line) var(--value));
	}
	ul,
	table {
		margin: 1rem auto 0;
		padding: 0;
		border: 1px solid var(--line);
		background: var(--surface);
		max-width: 88rem;
	}
	li {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) 8rem 9rem;
		align-items: center;
		column-gap: 1rem;
		row-gap: 0.3rem;
		padding: 0.75rem 1rem;
	}
	li + li {
		border-top: 1px solid var(--line);
	}
	li .facts {
		margin-top: 0.25rem;
	}
	table {
		width: 100%;
		border-spacing: 0;
		border-right: none;
		border-bottom: none;
		text-align: start;
	}
	th,
	td {
		font-size: 0.9rem;
		text-align: start;
		padding: 0.55rem 0.8rem;
		border-inline-end: 1px solid var(--line);
		border-bottom: 1px solid var(--line);
		min-width: 9rem;
	}
	th:first-child {
		width: 33%;
		min-width: min(16rem, 54vw);
		position: sticky;
		left: 0;
		z-index: 1;
		background: var(--surface);
		overflow-wrap: anywhere;
	}
	tbody b {
		display: table;
		margin-bottom: 0.18rem;
	}
	thead th,
	thead th:first-child {
		background: var(--ink);
		color: var(--surface);
	}
	.gantt th:not(:first-child),
	.day {
		width: 10%;
		min-width: 4rem;
		text-align: center;
		padding: 0;
	}
	.weekend {
		background: var(--paper);
	}
	.bar {
		display: block;
		background: color-mix(in srgb, var(--blue) 65%, var(--ink));
		height: 0.86rem;
		margin-right: -1px;
	}
	.bar.start {
		border-left: 3px solid var(--ink);
		margin-left: 0.5rem;
	}
	.bar.end {
		margin-right: 0.5rem;
	}
	.bar.finished {
		background: repeating-linear-gradient(-60deg, var(--muted) 0 3px, var(--paper) 3px 5px);
	}
	@media (max-width: 44rem) {
		header {
			gap: 0.4rem;
		}
		header span,
		.summary {
			display: none;
		}
		.identity b {
			margin-inline-start: 0;
		}
		.sample-heading h2 {
			font-size: 1.125rem;
		}
		.sample-heading {
			gap: 0.6rem;
		}
		.mode {
			padding: 0.37rem 0.5rem;
		}
		.lanes {
			grid-template-columns: repeat(4, min(22rem, calc(100% - 1.1rem)));
		}
		.pan:has(.lanes) {
			scroll-snap-type: x proximity;
		}
		th:first-child {
			min-width: min(13rem, 45vw);
			padding-inline: 0.5rem;
			word-break: keep-all;
			text-wrap: balance;
		}
		.gantt th:not(:first-child),
		.day {
			min-width: max(3.1rem, 12vw);
		}
		li {
			grid-template-columns: auto minmax(0, 1fr) auto;
			column-gap: 0.6rem;
			padding: 0.62rem;
		}
		li .tick {
			align-self: start;
			margin-top: 0.21rem;
		}
		li .due {
			grid-column: 2/-1;
		}
		li .tag {
			align-self: start;
		}
	}
	@media (max-width: 26rem) {
		header p {
			font-size: 0.8rem;
		}
		header button {
			min-width: 0;
			max-width: 58%;
			white-space: normal;
			line-height: 1.15;
			padding-inline: 0.55rem;
		}
		.mode,
		.order {
			font-size: 0.8rem;
		}
	}
	@media (max-width: 21rem) {
		header p :global(svg),
		.order :global(svg) {
			display: none;
		}
		.sample-heading {
			flex-wrap: wrap;
		}
		.mode {
			margin-inline-start: auto;
		}
		.order {
			margin-inline-start: 0;
		}
	}
	@media (max-height: 27rem) {
		header {
			position: relative;
		}
		.sample {
			min-height: 24rem;
		}
	}
	/* At large text sizes, pinning the first cell can hide most of the
	   remaining columns. Let the whole sheet move as a unit instead. */
	@container preview (max-width: 17em) {
		.order {
			display: none;
		}
		li {
			grid-template-columns: auto minmax(0, 1fr);
		}
		li .tag {
			grid-column: 2;
		}
		th:first-child {
			position: static;
			min-width: 70cqi;
		}
		th,
		td {
			min-width: 8rem;
			padding-inline: 0.35rem;
		}
		header button :global(svg),
		.subject :global(svg.lucide-grip-vertical) {
			display: none;
		}
		.mode {
			flex-shrink: 1;
			overflow-wrap: anywhere;
		}
	}
	@media (forced-colors: active) {
		.bar,
		.tick,
		.mode,
		.tag,
		.meter i {
			border: 1px solid CanvasText;
		}
		.bar {
			background: Highlight;
			forced-color-adjust: none;
		}
		.print {
			display: none;
		}
	}
</style>
