<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { ArrowUpRight, Crosshair, Flag, AlertTriangle } from '@lucide/svelte'
	import { SvelteSet } from 'svelte/reactivity'
	import { windowOf } from './dates'
	import { safeColor } from '../board/cards'
	import type { ProjectTimelineItem } from '@sdk/types.gen'
	import type { Lang } from '../board/types'

	let {
		items,
		year,
		month,
		today,
		selected,
		project,
		lang,
		onday,
		onfocus,
		link,
		go,
	}: {
		items: ProjectTimelineItem[]
		year: number
		month?: number
		selected?: string
		project?: number
		today: string
		lang: Lang
		onday: (date: string) => void
		onfocus: (id?: number) => void
		link: (id: number) => string
		go: (event: MouseEvent, url: string) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let period = $derived(windowOf(year, month))
	let now = $derived(period.left(today))
	let cursor = $derived(period.left(selected))
	let lanes = $derived(
		items.map((item) => {
			const due = (item.deadline_days ?? []).flatMap((d) => {
				const at = period.left(d.date)
				if (at === undefined || !d.date) return []
				const kind = !d.open ? 'done' : d.date < today ? 'late' : 'open'
				return [{ ...d, at, date: d.date, kind }]
			})
			const planned = period.spans(item.scheduled_spans)
			const elapsed = period.spans(item.elapsed_spans)
			return {
				item,
				planned,
				elapsed,
				due,
				ratio: Math.round(Math.max(0, Math.min(item.progress ?? 0, 1)) * 100),
			}
		}),
	)
	const expanded = new SvelteSet<number>()
	let hover = $state<{ id: number; date: string }>()
	function probe(event: PointerEvent | MouseEvent, id: number) {
		const el = event.currentTarget as HTMLElement
		const x = (event.clientX - el.getBoundingClientRect().left) / el.clientWidth
		const date = period.cell(Math.floor(x * period.length))
		if (hover?.id !== id || hover.date !== date) hover = { id, date }
	}
	function click(event: MouseEvent, id: number) {
		if (event.detail > 0) probe(event, id)
		if (hover?.id === id) onday(hover.date)
		else
			onday(
				period.left(selected) !== undefined
					? selected!
					: period.left(today) !== undefined
						? today
						: period.cell(0),
			)
	}
	function keys(event: KeyboardEvent, id: number) {
		const at = period.left(hover?.id === id ? hover.date : (selected ?? today))
		const index = at === undefined ? 0 : Math.floor((at * period.length) / 100)
		const next: Record<string, number> = {
			ArrowLeft: index - 1,
			ArrowRight: index + 1,
			Home: 0,
			End: period.length - 1,
			ArrowDown: index + 7,
			ArrowUp: index - 7,
		}
		if (!Object.hasOwn(next, event.key) || event.altKey || event.metaKey || event.ctrlKey) return
		event.preventDefault()
		hover = { id, date: period.cell(next[event.key]) }
	}
	function range(a?: string, b?: string) {
		return a && b ? (a === b ? a : a + ' – ' + b) : ''
	}
	function describe(item: ProjectTimelineItem, date: string) {
		const due = item.deadline_days?.find((d) => d.date === date)
		const covered = item.scheduled_spans?.some((d) => d.start && d.end && date >= d.start && date <= d.end)
		return (
			date +
			' · ' +
			(covered ? (zh ? '有排期' : 'Scheduled') : zh ? '无排期' : 'Unscheduled') +
			(due
				? zh
					? ' · 截止 ' + due.count + '，未完成 ' + due.open
					: ' · ' + due.count + ' due, ' + due.open + ' open'
				: '')
		)
	}
</script>

<div class="key">
	<span><i class="scheduled"></i>{zh ? '计划区间' : 'Scheduled'}</span>
	<span><i class="elapsed"></i>{zh ? '已过日期' : 'Elapsed'}</span>
	<span><i class="mark open"></i>{zh ? '截止' : 'Due'}</span>
	<span><i class="mark done"></i>{zh ? '已完成' : 'Done'}</span>
	<span><i class="mark late"></i>{zh ? '逾期' : 'Overdue'}</span>
</div>
{#each lanes as lane (lane.item.id)}
	{const item = $derived(lane.item)}
	{const url = $derived(link(item.id!))}
	{const date = $derived(
		hover?.id === item.id && period.left(hover?.date) !== undefined ? hover?.date : undefined,
	)}
	<article
		style:--swatch={safeColor(item.hex_color)}
		data-history-row={'schedule-' + item.id}
		data-history-project={item.id}
	>
		<div class="title">
			<a href={url} onclick={(e) => go(e, url)}>{item.title}<ArrowUpRight size={14} /></a>
			<div>
				{#if item.is_completed}<span>{zh ? '已完成' : 'Completed'}</span>{/if}
				{#if item.is_archived}<span>{localize('project.archived', zh ? '已归档' : 'Archived')}</span>{/if}
				{#if item.overdue_tasks}<span class="overdue">
						<AlertTriangle size={13} />
						{zh ? '逾期' : 'Overdue'}
						{item.overdue_tasks}
					</span>{/if}
			</div>
			<span>
				{zh ? '任务完成' : 'Tasks done'}
				{item.done_tasks}/{item.task_count} · {zh ? '当前进度' : 'Progress'}
				{lane.ratio}%
			</span>
			<progress max="100" value={lane.ratio} aria-label={zh ? '当前进度' : 'Current progress'}></progress>
		</div>
		<div class="interval">
			<button
				class={['track', { annual: !month }]}
				aria-label={(item.title ?? '') +
					' · ' +
					(zh ? '用方向键选日期，按回车筛选' : 'Use arrows to pick a day, then Enter to filter')}
				onpointermove={(e) => probe(e, item.id!)}
				onpointerleave={() => (hover = undefined)}
				onblur={() => (hover = undefined)}
				onclick={(e) => click(e, item.id!)}
				onkeydown={(e) => keys(e, item.id!)}
			>
				{#each period.ticks as tick}
					<i class={['tick', { edge: month && tick.at > 87 }]} style:left={tick.at + '%'}>
						<span>{tick.text}</span>
					</i>
				{/each}
				{#each lane.planned as bar}
					<i class="bar scheduled" style:left={bar.left + '%'} style:width={bar.width + '%'}></i>
				{/each}
				{#each lane.elapsed as bar}
					<i class="bar elapsed" style:left={bar.left + '%'} style:width={bar.width + '%'}></i>
				{/each}
				{#if now !== undefined}<i class="today" style:left={now + '%'}></i>{/if}
				{#if cursor !== undefined}<i class="chosen" style:left={cursor + '%'}></i>{/if}
				{#each lane.due as d}
					<i
						class={['mark', d.kind]}
						style:left={d.at + '%'}
						title={d.date +
							' · ' +
							(zh ? '截止 ' + d.count + '，未完成 ' + d.open : d.count + ' due, ' + d.open + ' open')}
					></i>
				{/each}
				{#if date}<i class="pin" style:left={period.left(date) + '%'}></i>{/if}
			</button>
			<div class="caption">
				{#if date}
					<span role="status">{describe(item, date)}</span>
				{:else if !lane.due.length && !lane.planned.length}
					<span>{zh ? '本月没有排期或截止日期' : 'No dates in this month'}</span>
				{:else if !item.ranged_tasks}
					<span>{zh ? '本年仅有截止日期，无有效区间' : 'Due dates only this year'}</span>
				{:else}
					<span>
						{range(item.start_date, item.end_date)} · {zh ? '已过 / 排期' : 'Elapsed / scheduled'}
						{item.elapsed_days}/{item.scheduled_days}
						{zh ? '天' : 'days'}
					</span>
				{/if}
				{#if item.next_deadline}<span>
						<Flag size={12} />
						{zh ? '最近截止' : 'Next due'}
						{item.next_deadline}
					</span>{/if}
			</div>
		</div>
		<button
			class="icon-key"
			aria-label={project ? (zh ? '显示所有项目' : 'All projects') : (zh ? '只看 ' : 'Only ') + item.title}
			title={project ? (zh ? '显示所有项目' : 'All projects') : zh ? '只看此项目' : 'Only this project'}
			aria-pressed={project === item.id}
			onclick={() => onfocus(project ? undefined : item.id)}
		>
			<Crosshair size={17} />
		</button>
		<details ontoggle={(e) => (e.currentTarget.open ? expanded.add(item.id!) : expanded.delete(item.id!))}>
			<summary>
				{zh ? '全年明细' : 'Annual details'} · {zh ? '有区间' : 'Ranged'}
				{item.ranged_tasks} · {zh ? '仅截止' : 'Due only'}
				{item.deadline_only_tasks}
			</summary>
			{#if expanded.has(item.id!)}
				<dl>
					{#if item.overdue_since}<dt>{zh ? '最早逾期' : 'Overdue since'}</dt>
						<dd>{item.overdue_since}</dd>{/if}
					{#if item.last_deadline}<dt>{zh ? '最晚截止' : 'Last due'}</dt>
						<dd>{item.last_deadline}</dd>{/if}
					{#if item.scheduled_spans?.length}
						<dt>{zh ? '计划区间' : 'Scheduled'}</dt>
						<dd>
							{#each item.scheduled_spans as span}<span>{range(span.start, span.end)}</span>{/each}
						</dd>
					{/if}
					{#if item.elapsed_spans?.length}
						<dt>{zh ? '已过日期' : 'Elapsed'}</dt>
						<dd>
							{#each item.elapsed_spans as span}<span>{range(span.start, span.end)}</span>{/each}
						</dd>
					{/if}
					{#if item.deadline_days?.length}
						<dt>{zh ? '截止任务' : 'Tasks due'}</dt>
						<dd>
							{#each item.deadline_days as d}<button onclick={() => d.date && onday(d.date)}>
									{d.date} · {zh ? '完成' : 'Done'}
									{d.done}/{d.count}
								</button>{/each}
						</dd>
					{/if}
				</dl>
			{/if}
		</details>
	</article>
{/each}

<style>
	.key,
	.caption,
	.title div {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		color: var(--muted);
		font-size: 0.8125rem;
	}
	.key {
		margin: 8px 0 12px;
	}
	.key span {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		margin-right: 6px;
	}
	article {
		display: grid;
		grid-template-columns: clamp(195px, 22%, 350px) minmax(0, 1fr) auto;
		column-gap: 18px;
		align-items: center;
		padding: 15px 0 9px;
		border-top: 1px solid var(--line);
		overflow-wrap: anywhere;
	}
	article:hover {
		background: color-mix(in srgb, var(--surface) 44%, transparent);
	}
	.title {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 5px;
		font-size: 0.81rem;
		padding: 0 0 0 10px;
		border-inline-start: 4px solid var(--swatch, var(--line));
		color: var(--muted);
	}
	.title div:empty {
		display: none;
	}
	a {
		font-size: 0.975rem;
		font-weight: 720;
		line-height: 1.35;
		color: var(--ink);
		text-decoration: none;
	}
	a:hover {
		text-decoration: underline;
	}
	progress {
		width: min(90%, 12rem);
		height: 5px;
		accent-color: var(--blue);
	}
	.overdue {
		color: var(--error);
	}
	.interval {
		padding-inline: 6px;
		min-width: 0;
		container: ruler / inline-size;
	}
	.track {
		--ruler-label-height: max(18px, 1rem);
		height: calc(var(--ruler-label-height) + 34px);
		display: block;
		width: 100%;
		position: relative;
		text-align: start;
	}
	.track:before {
		content: '';
		position: absolute;
		inset: var(--ruler-label-height) 0 0;
		background: var(--surface);
		border: 1px solid var(--line);
	}
	.tick,
	.today,
	.pin,
	.chosen {
		position: absolute;
		top: 0;
		bottom: 0;
		border-inline-start: 1px solid var(--line);
		font: 500 0.69rem var(--mono);
		color: var(--muted);
	}
	.tick {
		border: 0;
	}
	.tick::after {
		content: '';
		position: absolute;
		inset: var(--ruler-label-height) 0 0;
		border-inline-start: 1px solid var(--line);
	}
	.tick span {
		position: absolute;
		inset-inline-start: 3px;
		white-space: nowrap;
	}
	.tick.edge span {
		inset-inline-start: 0;
		transform: translateX(-75%);
	}
	.today {
		top: calc(var(--ruler-label-height) - 6px);
		border-color: var(--ink);
		border-inline-start-width: 2px;
	}
	.chosen {
		top: calc(var(--ruler-label-height) - 4px);
		background: var(--accent);
		border-color: #171819;
	}
	.pin {
		border-color: var(--blue);
		border-style: dashed;
		border-width: 0 0 0 1px;
	}
	.bar {
		position: absolute;
		top: calc(var(--ruler-label-height) + 9px);
		height: 15px;
		min-width: 1px;
	}
	.scheduled {
		background: repeating-linear-gradient(
			-50deg,
			color-mix(in srgb, var(--blue) 23%, var(--surface)) 0 2px,
			color-mix(in srgb, var(--blue) 44%, var(--surface)) 2px 4px
		);
		border: 1px solid var(--blue);
	}
	.elapsed {
		background: var(--blue);
	}
	.key .scheduled,
	.key .elapsed {
		width: 24px;
		height: 10px;
	}
	.mark {
		display: inline-block;
		width: 9px;
		height: 9px;
		background: var(--ink);
		transform: rotate(45deg);
		border: 1px solid var(--surface);
	}
	.track .mark {
		position: absolute;
		top: calc(var(--ruler-label-height) + 12px);
		margin-inline-start: -4.5px;
	}
	.mark.done {
		border: 2px solid var(--ink);
		background: var(--surface);
	}
	.mark.late {
		background: var(--error);
		box-shadow: 0 0 0 1px var(--error);
	}
	.caption {
		padding: 5px 0;
		justify-content: space-between;
	}
	.icon-key[aria-pressed='true'] {
		color: var(--hot);
		background: var(--accent);
	}
	details {
		grid-column: 2/-1;
		color: var(--muted);
		font-size: 0.8125rem;
		padding-inline: 6px;
	}
	summary {
		cursor: pointer;
		line-height: 2;
	}
	dl {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		gap: 10px;
	}
	dd {
		margin: 0;
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		color: var(--ink);
	}
	dd span,
	dd button {
		display: inline-block;
		padding: 6px;
		background: var(--surface);
	}
	dd button {
		text-decoration: underline;
		text-underline-offset: 3px;
		min-height: 36px;
	}
	@media (forced-colors: active) {
		.scheduled {
			background: Canvas;
			border: 1px dashed CanvasText;
		}
		.elapsed {
			background: CanvasText;
			border: 1px solid CanvasText;
		}
		.track .elapsed {
			top: calc(var(--ruler-label-height) + 13px);
			height: 7px;
		}
		.chosen {
			border-inline-start: 2px solid Highlight;
		}
		.mark {
			background: CanvasText;
			border-color: CanvasText;
		}
		.mark.done {
			background: Canvas;
		}
		.mark.late {
			outline: 1px solid CanvasText;
			outline-offset: 2px;
		}
	}
	@container ruler (max-width: 14rem) {
		.annual .tick:not(:nth-child(3n + 1)) span {
			display: none;
		}
	}
	@container history (max-width:760px) {
		article {
			grid-template-columns: minmax(0, 1fr) auto;
			padding-top: 14px;
			gap: 12px 4px;
		}
		.interval,
		details {
			grid-column: 1/-1;
		}
		.icon-key {
			grid-row: 1;
			grid-column: 2;
		}
		.tick {
			font-size: 0.66rem;
		}
		dl {
			grid-template-columns: minmax(0, 1fr);
		}
		dd button,
		summary {
			min-height: 44px;
		}
	}
</style>
