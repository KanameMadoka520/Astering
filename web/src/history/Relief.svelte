<script lang="ts">
	import { Crosshair } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import ReliefArtwork from './ReliefArtwork.svelte'
	import { daySummary, windowOf, type Response } from './dates'
	import {
		dayIndex,
		eventDate,
		projectSpans,
		reliefDays,
		reliefProjects,
		scheduleLayers,
		track,
	} from './relief'
	import type { ReliefLayer } from './relief'

	let {
		response,
		month,
		selected,
		today,
		zone,
		lang,
		project,
		layer = $bindable('all'),
		onday,
		onmonth,
		onproject,
		onlocate,
	}: {
		response: Response
		month?: number
		selected?: string
		today: string
		zone: string
		lang: Lang
		project?: number
		layer?: ReliefLayer
		onday: (date: string) => void
		onmonth: (month?: number) => void
		onproject: (id?: number) => void
		onlocate: (id: number) => void
	} = $props()

	let zh = $derived(lang === 'zh-CN')
	let year = $derived(response.criteria.year)
	let events = $derived(response.history)
	let source = $derived(reliefDays(response, month))
	let period = $derived(windowOf(year, month))
	let monthFormat = $derived(new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }))
	let months = $derived(
		Array.from({ length: 12 }, (_, i) => monthFormat.format(new Date(Date.UTC(year, i, 1)))),
	)
	let plot = $derived({
		planned: track(source, 'count', 114, 9),
		elapsed: track(source, 'elapsed', 137, 9),
		due: track(source, 'due', 156, 10),
	})
	const labels = $derived(
		zh
			? { all: '全部', scheduled: '排期', elapsed: '已过日期', due: '截止' }
			: { all: 'All', scheduled: 'Scheduled', elapsed: 'Elapsed', due: 'Due' },
	)
	const layers = ['all', ...scheduleLayers] as const
	let choices = $derived(reliefProjects(response))
	let current = $derived(choices.some((option) => option.id === project) ? project : undefined)
	let selectedItem = $derived(response.timeline?.items?.find((item) => current && item.id === current))
	let spans = $derived(projectSpans(selectedItem, period))
	let eventPoints = $derived.by(() => {
		if (!current || !events) return []
		const matching = (events.items ?? []).filter((item) => item.project_id === current)
		return [
			...new Set(
				matching.flatMap((item) => {
					const at = period.left(eventDate(item, zone))
					return at === undefined ? [] : [at]
				}),
			),
		]
	})
	let preview = $state<{ date: string; scope: string }>()
	let scope = $derived([year, month, selected].join('/'))
	let showPlanned = $derived(
		(events || layer === 'all' || layer === 'scheduled') &&
			!!(plot.planned || spans.scheduled.length || eventPoints.length),
	)
	let showElapsed = $derived(
		!events && (layer === 'all' || layer === 'elapsed') && !!(plot.elapsed || spans.elapsed.length),
	)
	let showDue = $derived(!events && (layer === 'all' || layer === 'due') && !!(plot.due || spans.due.length))
	let drawn = $derived(showPlanned || showElapsed || showDue)
	let index = $derived(dayIndex(source, preview?.scope === scope ? preview.date : selected, today))
	let cursor = $derived(source[index])
	let marked = $derived(period.left(selected))
	let markedDue = $derived(showDue && source.some((day) => day.date === selected && day.due > 0))
	let x = $derived(period.left(cursor.date)! * 10)
	let summary = $derived(daySummary(cursor, lang, !!events))
	let showCursor = $derived((drawn || preview?.scope === scope) && selected !== cursor.date)
	let tickMarks = $derived(
		period.ticks.filter((tick) => month || tick.text === 1 || (tick.text - 1) % 3 === 0),
	)
	function browse(event: Event & { currentTarget: HTMLInputElement }) {
		preview = { date: source[event.currentTarget.valueAsNumber].date, scope }
	}
	function selectDate(event: KeyboardEvent) {
		if (event.key !== 'Enter' || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
		event.preventDefault()
		onday(cursor.date)
	}
</script>

<section
	class="relief-panel"
	aria-label={zh ? '时间线地形' : 'Timeline terrain'}
	style:--half-step={50 / period.length + '%'}
>
	<div class="survey-tools">
		<label>
			<span>{zh ? '显示范围' : 'Visible period'}</span>
			<select
				aria-label={zh ? '地形月份' : 'Terrain month'}
				value={month ?? 0}
				onchange={(event) => onmonth(Number(event.currentTarget.value) || undefined)}
			>
				<option value={0}>{year} {zh ? '全年' : 'whole year'}</option>
				{#each months as name, i}<option value={i + 1}>{name}</option>{/each}
			</select>
		</label>
		{#if !events}
			<div class="layers" role="group" aria-label={zh ? '地形图层' : 'Terrain layers'}>
				{#each layers as option}
					<button
						class={option}
						aria-pressed={layer === option}
						aria-label={option === 'all' ? (zh ? '全部图层' : 'All layers') : undefined}
						onclick={() => (layer = option)}
					>
						{labels[option]}
					</button>
				{/each}
			</div>
		{/if}
	</div>

	<div class="survey">
		<ReliefArtwork />
		<div class="plot">
			<svg viewBox="0 0 1000 178" preserveAspectRatio="none" aria-hidden="true">
				{#if drawn}<rect class="track-stock" x="0" y="95" width="1000" height="72" />{/if}
				{#each tickMarks as tick}
					<path class="rule" d={'M' + tick.at * 10 + ',19V170'} vector-effect="non-scaling-stroke" />
				{/each}
				{#if marked !== undefined}
					<path class="chosen" d={'M' + marked * 10 + ',24V172'} vector-effect="non-scaling-stroke" />
				{/if}
				{#if showPlanned}
					<path class="baseline" d="M0 114H1000" vector-effect="non-scaling-stroke" />
					{#if plot.planned}<path class="planned" d={plot.planned} />{/if}
					{#each spans.scheduled as span}
						<rect class="project-planned" x={span.left * 10} y="111" width={span.width * 10} height="5" />
					{/each}
				{/if}
				{#if showElapsed}
					<path class="baseline" d="M0 137H1000" vector-effect="non-scaling-stroke" />
					{#if plot.elapsed}<path class="elapsed-data" d={plot.elapsed} />{/if}
					{#each spans.elapsed as span}
						<rect class="project-elapsed" x={span.left * 10} y="134" width={span.width * 10} height="5" />
					{/each}
				{/if}
				{#if showDue}
					<path class="baseline" d="M0 156H1000" vector-effect="non-scaling-stroke" />
					{#if plot.due}<path class="due-data" d={plot.due} vector-effect="non-scaling-stroke" />{/if}
					{#each spans.due as at}
						<path class="project-due" d={'M' + at * 10 + ',141v19'} vector-effect="non-scaling-stroke" />
					{/each}
				{/if}
				{#each eventPoints as at}
					<path class="project-due" d={'M' + at * 10 + ',89v27'} vector-effect="non-scaling-stroke" />
				{/each}
				{#if showCursor}<path
						class="needle"
						d={'M' + x + ',23V171'}
						vector-effect="non-scaling-stroke"
					/>{/if}
			</svg>
			{#if marked !== undefined && markedDue}
				<span class="marked-due" style:left={marked + '%'} aria-hidden="true"></span>
			{/if}
			{#each tickMarks as tick}
				<span class="tick" style:left={tick.at + '%'} aria-hidden="true">
					{tick.text.toString().padStart(2, '0')}
				</span>
			{/each}
		</div>
		{#if !drawn}
			<p class="empty-track" role="status">
				{zh ? '此范围内没有对应日期记录' : 'No matching dates in this period'}
			</p>
		{/if}
	</div>

	<div class="survey-controls">
		<input
			data-terrain-control="slider"
			type="range"
			min="0"
			max={period.length - 1}
			value={index}
			oninput={browse}
			onkeydown={selectDate}
			aria-label={zh ? '在地形上选择日期' : 'Choose a date on the terrain'}
			aria-valuetext={cursor.date + ' · ' + summary}
		/>
		<div class="reading" aria-live="polite">
			<time datetime={cursor.date}>{cursor.date}</time><span>{summary}</span>
		</div>
		<button
			data-terrain-control="apply"
			class="apply"
			aria-pressed={selected === cursor.date}
			onclick={() => onday(cursor.date)}
		>
			{selected === cursor.date ? (zh ? '清除日期' : 'Clear date') : zh ? '查看这一天' : 'View this day'}
		</button>
	</div>

	{#if choices.length}
		<div class="locator">
			<select
				aria-label={zh ? '本页地图项目' : 'Projects on this page'}
				value={current ?? 0}
				onchange={(event) => onproject(Number(event.currentTarget.value) || undefined)}
			>
				<option value={0}>{zh ? '选择本页的项目' : 'Choose a project on this page'}</option>
				{#each choices as item (item.id)}<option value={item.id}>{item.title}</option>{/each}
			</select>
			<button class="locate" aria-disabled={!current} onclick={() => current && onlocate(current)}>
				<Crosshair size={16} />{zh ? '定位记录' : 'Find record'}
			</button>
		</div>
	{/if}
</section>

<style>
	.relief-panel {
		--survey-stock: color-mix(in srgb, var(--surface) 93%, var(--blue));
		--survey-land: color-mix(in srgb, var(--muted) 28%, var(--surface));
		--survey-light: var(--surface);
		--survey-rule: color-mix(in srgb, var(--muted) 55%, var(--line));
		--planned-ink: color-mix(in srgb, var(--blue) 78%, var(--ink));
		--elapsed-ink: var(--ink);
		--due-ink: var(--warn);
		--plot-inset: clamp(11px, 2cqi, 24px);
		min-width: 0;
		container-type: inline-size;
	}
	.survey-tools,
	.survey-controls,
	.survey-tools label,
	.layers,
	.locator {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.survey-tools {
		justify-content: space-between;
		flex-wrap: wrap;
		margin-bottom: 8px;
	}
	.survey-tools label span {
		font-size: 0.8rem;
		color: var(--muted);
	}
	.layers {
		gap: 0;
		flex-wrap: wrap;
		background: var(--surface);
	}
	.layers button,
	.apply,
	.locate,
	select {
		background: var(--surface);
		border: 1px solid var(--line);
		border-radius: 0;
		color: var(--ink);
		min-block-size: 38px;
		font-size: 0.825rem;
		padding-inline: 9px;
		min-width: 0;
	}
	.layers button + button {
		margin-inline-start: -1px;
	}
	.layers button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		white-space: nowrap;
	}
	.layers button[aria-pressed='true'],
	.apply[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
		border-color: var(--ink);
		position: relative;
	}
	.layers button:focus-visible {
		z-index: 1;
	}
	.layers button:not(.all)::before {
		content: '';
		display: inline-block;
		width: 7px;
		height: 7px;
		flex: none;
		margin-inline-end: 4px;
		background: var(--planned-ink);
		border: 1px solid currentColor;
	}
	.layers button.elapsed::before {
		background: var(--elapsed-ink);
	}
	.layers button.due::before {
		background: var(--due-ink);
		transform: rotate(45deg);
	}
	.survey {
		position: relative;
		height: clamp(126px, 14cqi, 180px);
		background: linear-gradient(var(--surface), var(--survey-stock) 60%);
		border: 1px solid var(--line);
		isolation: isolate;
	}
	.plot {
		position: absolute;
		inset: 0 var(--plot-inset);
	}
	.plot svg {
		width: 100%;
		height: 100%;
		display: block;
		overflow: visible;
	}
	.rule,
	.baseline {
		fill: none;
		stroke: var(--survey-rule);
		stroke-width: 1;
	}
	.rule,
	.needle {
		stroke-dasharray: 2 3;
	}
	.track-stock {
		fill: var(--surface);
		fill-opacity: 0.69;
	}
	.planned {
		fill: var(--planned-ink);
		fill-opacity: 0.7;
	}
	.elapsed-data {
		fill: var(--elapsed-ink);
		fill-opacity: 0.7;
	}
	.due-data {
		stroke: var(--due-ink);
		stroke-width: 1.8;
	}
	.project-planned,
	.project-elapsed {
		fill: var(--accent);
		stroke: var(--ink);
		stroke-width: 0.5;
	}
	.project-due {
		stroke: var(--ink);
		stroke-width: 3;
	}
	.marked-due {
		position: absolute;
		top: calc(151 / 178 * 100%);
		width: 9px;
		height: 9px;
		border: 1px solid var(--surface);
		outline: 1px solid var(--ink);
		background: var(--due-ink);
		transform: translate(-50%, -50%) rotate(45deg);
		pointer-events: none;
	}
	.needle,
	.chosen {
		stroke: var(--ink);
		stroke-width: 1.25;
	}
	.chosen {
		stroke: var(--planned-ink);
		stroke-width: 3;
	}
	.tick {
		position: absolute;
		top: 2px;
		padding: 0 2px;
		background: var(--survey-stock);
		color: var(--ink);
		font: 600 0.69rem var(--mono);
	}
	.empty-track {
		position: absolute;
		inset: 44% 15% auto;
		margin: 0;
		padding: 6px;
		text-align: center;
		background: var(--surface);
		border-block: 1px solid var(--line);
		color: var(--ink);
		font-size: 0.825rem;
	}
	.survey-controls {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 0 8px;
		margin-bottom: 10px;
	}
	input[type='range'] {
		--track-inset: calc(var(--plot-inset) - 7px + var(--half-step));
		grid-column: 1 / -1;
		width: calc(100% - 2 * var(--track-inset));
		min-width: 0;
		min-height: 34px;
		margin: 0 var(--track-inset);
		appearance: none;
		background: transparent;
	}
	input[type='range']::-webkit-slider-runnable-track {
		height: 2px;
		background: var(--survey-rule);
	}
	input[type='range']::-moz-range-track {
		height: 2px;
		background: var(--survey-rule);
	}
	input[type='range']::-webkit-slider-thumb {
		appearance: none;
		width: 14px;
		height: 14px;
		margin-top: -6px;
		border: 1px solid var(--ink);
		background: var(--accent);
		border-radius: 0;
	}
	input[type='range']::-moz-range-thumb {
		width: 14px;
		height: 14px;
		border: 1px solid var(--ink);
		background: var(--accent);
		border-radius: 0;
	}
	.reading {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 3px 8px;
		font-size: 0.8rem;
		color: var(--muted);
	}
	time {
		font: 700 0.85rem var(--mono);
		color: var(--ink);
	}
	.locator select {
		flex: 1;
		max-width: 22rem;
	}
	.locate {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		white-space: nowrap;
	}
	.locate[aria-disabled='true'] {
		color: var(--muted);
	}
	@container (max-width: 34rem) {
		.layers button {
			flex: 1 1 auto;
			padding-inline: 5px;
		}
		.layers {
			width: 100%;
		}
		.survey {
			height: 120px;
		}
	}
	@media (pointer: coarse) {
		.layers button,
		select,
		.apply,
		.locate,
		input[type='range'] {
			min-height: 44px;
		}
	}
	@media (forced-colors: active) {
		input[type='range'] {
			appearance: auto;
		}
		.planned,
		.elapsed-data {
			fill: CanvasText;
		}
		.due-data,
		.needle,
		.project-due {
			stroke: CanvasText;
		}
		.chosen,
		.project-planned,
		.project-elapsed {
			stroke: Highlight;
		}
		.layers button[aria-pressed='true'],
		.apply[aria-pressed='true'] {
			border-inline-start-width: 4px;
		}
	}
</style>
