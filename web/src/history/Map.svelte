<script lang="ts">
	import { tick } from 'svelte'
	import { ChevronLeft, ChevronRight } from '@lucide/svelte'
	import { calendar, daySummary, monthNumber } from './dates'
	import type { ProjectTimelineDay } from '@sdk/types.gen'
	import type { Lang } from '../board/types'

	let {
		year,
		days,
		lang,
		lifecycle,
		month,
		selected,
		today,
		onday,
		onmonth,
	}: {
		year: number
		days: Record<string, number | ProjectTimelineDay>
		lang: Lang
		lifecycle: boolean
		month?: number
		selected?: string
		today: string
		onday: (date: string) => void
		onmonth: (month?: number) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let all = $derived(calendar(year, days))
	let active = $derived(
		selected ||
			all.find((c) => c.date === today)?.date ||
			all.find((c) => c.count || c.due)?.date ||
			all[0].date,
	)
	let view = $state<HTMLElement>()
	let layout = $state<'month' | 'year'>()
	let narrow = $derived(layout === 'month')
	let hovered = $state<string>()
	let cursor = $state<string>()
	let focusedMonth = $derived(cursor?.startsWith(year + '-') ? monthNumber(cursor) : monthNumber(active))
	let period = $derived(month ?? (narrow ? focusedMonth : undefined))
	let cells = $derived(period ? all.filter((c) => c.month === period) : all)
	let target = $derived(
		cells.find((c) => c.date === cursor) ?? cells.find((c) => c.date === active) ?? cells[0],
	)
	let touched = $derived(cells.find((c) => c.date === hovered) ?? target)
	let fmt = $derived(new Intl.DateTimeFormat(lang, { month: 'short', timeZone: 'UTC' }))
	let weekday = $derived(new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' }))
	let names = $derived(Array.from({ length: 7 }, (_, i) => weekday.format(Date.UTC(2024, 0, i + 1))))
	let choices = $derived(
		Array.from({ length: 12 }, (_, i) => ({
			id: i + 1,
			name: fmt.format(Date.UTC(year, i, 1)),
			occupied: all.some((c) => c.month === i + 1 && (c.count || c.due)),
		})),
	)
	let columns = $derived(period ? 7 : all.at(-1)!.week + 1)

	function watchMap(map: HTMLElement) {
		const measure = () => {
			const width = map.clientWidth
			return width > 0 ? (width < 762 ? 'month' : 'year') : undefined
		}
		let frame = 0
		const observer = new ResizeObserver(() => {
			if (frame || measure() === layout) return
			// Changing the number of grid rows can resize the observed element again.
			frame = requestAnimationFrame(async () => {
				frame = 0
				const next = measure()
				if (next === layout) return
				const focused = document.activeElement
				const date =
					focused instanceof HTMLButtonElement && map.contains(focused) ? focused.dataset.day : undefined
				layout = next
				if (!date) return
				await tick()
				if (map.isConnected && document.activeElement === document.body)
					map.querySelector<HTMLButtonElement>('[data-day="' + date + '"]')?.focus({ preventScroll: true })
			})
		})
		observer.observe(map)
		return () => {
			observer.disconnect()
			cancelAnimationFrame(frame)
		}
	}

	async function move(event: KeyboardEvent, date: string) {
		if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
		const i = cells.findIndex((c) => c.date === date)
		if (i < 0) return
		const indexes: Record<string, number> = {
			ArrowUp: i - (period ? 7 : 1),
			ArrowDown: i + (period ? 7 : 1),
			ArrowLeft: i - (period ? 1 : 7),
			ArrowRight: i + (period ? 1 : 7),
			Home: 0,
			End: cells.length - 1,
		}
		if (event.key === 'PageUp' || event.key === 'PageDown') {
			event.preventDefault()
			const month = monthNumber(date) + (event.key === 'PageUp' ? -1 : 1)
			if (month < 1 || month > 12) return
			const slice = all.filter((c) => c.month === month)
			cursor = slice[Math.min(cells[i].day, slice.length) - 1].date
			if (period) onmonth(month)
		} else if (Object.hasOwn(indexes, event.key)) {
			event.preventDefault()
			cursor = cells[Math.max(0, Math.min(cells.length - 1, indexes[event.key]))].date
		} else return
		await tick()
		view?.querySelector<HTMLButtonElement>('[data-day="' + cursor + '"]')?.focus()
	}

	$effect(() => {
		if (selected) cursor = selected
	})
</script>

<section
	bind:this={view}
	{@attach watchMap}
	class={['chart', { short: !!period }]}
	aria-label={zh ? '年度日期图' : 'Year calendar'}
>
	<div class="months">
		{#each choices as item}
			<button
				class={{ marked: item.occupied }}
				aria-pressed={period === item.id}
				onclick={() => onmonth(item.id === period && !narrow ? undefined : item.id)}
			>
				{item.name}
			</button>
		{/each}
	</div>
	{#if period}
		<div class="period">
			<button
				class="icon-key"
				disabled={period === 1}
				aria-label={zh ? '上月' : 'Previous month'}
				onclick={() => onmonth(period! - 1)}
			>
				<ChevronLeft size={17} />
			</button>
			<strong>{year} · {choices[period - 1].name}</strong>
			<button
				class="icon-key"
				disabled={period === 12}
				aria-label={zh ? '下月' : 'Next month'}
				onclick={() => onmonth(period! + 1)}
			>
				<ChevronRight size={17} />
			</button>
			{#if month}<button class="action" onclick={() => onmonth()}>
					{zh ? '全年区间' : 'Full year'}
				</button>{/if}
		</div>
	{/if}
	<div
		class="calendar"
		role="group"
		aria-label={zh ? '选择日期筛选下方记录' : 'Select a day to filter the records below'}
		style:--columns={columns}
		onpointerleave={() => (hovered = undefined)}
	>
		{#each names as label, i}
			<span style:grid-column={period ? i + 1 : 1} style:grid-row={period ? 1 : i + 1}>{label}</span>
		{/each}
		<!-- Measuring the actual slot prevents a phone from mounting a full
		     year of keyboard targets and immediately discarding eleven months. -->
		{#each layout ? cells : [] as cell (cell.date)}
			{const info = $derived(cell.date + ' · ' + daySummary(cell, lang, lifecycle))}
			<button
				class={[
					'cell',
					'shade-' + cell.level,
					{
						due: !!cell.due,
						planned: !lifecycle && cell.count && cell.date > today,
						early: !lifecycle && cell.count && !cell.elapsed && cell.date <= today,
					},
				]}
				style:grid-column={period ? cell.weekday + 1 : cell.week + 2}
				style:grid-row={period ? cell.week - cells[0].week + 2 : cell.weekday + 1}
				tabindex={target.date === cell.date ? 0 : -1}
				title={info}
				aria-label={info}
				data-day={cell.date}
				aria-current={cell.date === today ? 'date' : undefined}
				aria-pressed={cell.date === selected}
				onkeydown={(e) => move(e, cell.date)}
				onpointerenter={() => (hovered = cell.date)}
				onfocus={() => {
					cursor = cell.date
					hovered = undefined
				}}
				onclick={() => onday(cell.date)}
			>
				{#if period}{cell.day}{/if}
			</button>
		{/each}
	</div>
	<div class="bottom">
		<span class="probe"><b>{touched.date}</b>{daySummary(touched, lang, lifecycle)}</span>
		<div class="legend">
			<span>{lifecycle ? (zh ? '事件少' : 'Fewer events') : zh ? '项目少' : 'Fewer projects'}</span>
			{#each [0, 1, 2, 3, 4] as n}<i class={'shade-' + n}></i>{/each}
			<span>{zh ? '多' : 'More'}</span>
			{#if !lifecycle}<b></b><span>{zh ? '有截止任务' : 'Due dates'}</span>{/if}
		</div>
	</div>
</section>

<style>
	.chart {
		container-type: inline-size;
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}
	.months,
	.calendar {
		display: grid;
		align-items: stretch;
		gap: 3px;
	}
	.months {
		grid-template-columns: repeat(12, minmax(0, 1fr));
		padding-inline-start: 44px;
	}
	.months button {
		min-height: 31px;
		font-size: 0.81rem;
		font-weight: 650;
		color: var(--muted);
		background: var(--paper);
	}
	.months .marked {
		color: var(--ink);
		box-shadow: inset 0 -2px 0 var(--muted);
	}
	.months button[aria-pressed='true'] {
		color: var(--hot);
		background: var(--accent);
		box-shadow: inset 0 -2px 0 var(--hot);
	}
	.months button:hover {
		outline: 1px solid var(--ink);
	}
	.period {
		display: flex;
		align-items: center;
		gap: 4px;
		justify-content: center;
		flex-wrap: wrap;
		font-size: 0.875rem;
	}
	.calendar {
		grid-template-columns: 41px repeat(var(--columns), minmax(0, 1fr));
	}
	.calendar span {
		display: grid;
		place-items: center;
		min-height: 12px;
		color: var(--muted);
		font-size: 0.73rem;
		font-weight: 550;
		line-height: 1;
	}
	.cell {
		height: clamp(14px, 1.3vw, 20px);
		position: relative;
		font-size: 0.875rem;
		font-weight: 655;
	}
	.shade-0 {
		background: var(--dim);
	}
	.shade-1 {
		background: color-mix(in srgb, var(--blue) 23%, var(--surface));
	}
	.shade-2 {
		background: color-mix(in srgb, var(--blue) 45%, var(--surface));
	}
	.shade-3 {
		background: color-mix(in srgb, var(--blue) 78%, var(--surface));
		color: var(--surface);
	}
	.shade-4 {
		background: var(--blue);
		color: var(--surface);
	}
	.early {
		border: 1px dashed var(--blue);
		background: var(--dim);
		color: var(--ink);
	}
	.planned {
		background-image: repeating-linear-gradient(
			-50deg,
			transparent 0 3px,
			color-mix(in srgb, var(--ink) 25%, transparent) 3px 4px
		);
	}
	.due::after,
	.legend b {
		content: '';
		width: 5px;
		height: 5px;
		background: var(--ink);
		box-shadow: 0 0 0 1px var(--surface);
		border-radius: 50%;
	}
	.due:after {
		position: absolute;
		inset: auto 2px 2px auto;
	}
	.calendar button:is(:hover, :focus-visible) {
		z-index: 2;
		outline: 2px solid var(--ink);
		outline-offset: 0;
	}
	.cell[aria-current] {
		box-shadow: inset 0 0 0 2px var(--ink);
	}
	.cell[aria-pressed='true'] {
		background: var(--accent);
		color: var(--hot);
		outline: 2px solid var(--hot);
		outline-offset: 0;
	}
	.short .calendar {
		grid-template-columns: repeat(7, minmax(0, 1fr));
		max-width: 780px;
		width: 100%;
		margin: auto;
	}
	.short .cell {
		height: 40px;
		font-size: min(0.875rem, 7.5cqi);
	}
	.short .calendar span {
		font-size: min(0.73rem, 5.4cqi);
	}
	.short .due:after {
		right: 6px;
		bottom: 6px;
	}
	.short .months {
		grid-template-columns: repeat(auto-fit, minmax(min(100%, max(2rem, (100% - 15px) / 6)), 1fr));
		padding: 0;
	}
	.short .months button {
		min-height: 44px;
	}
	.bottom,
	.legend,
	.probe {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		font-size: 0.8125rem;
		gap: 4px;
		color: var(--muted);
	}
	.bottom {
		justify-content: space-between;
		margin-top: 8px;
		gap: 8px;
	}
	.probe b {
		font: 650 0.78rem var(--mono);
		color: var(--ink);
		margin-inline-end: 6px;
	}
	.legend i {
		width: 12px;
		height: 12px;
	}
	.legend b {
		margin-inline: 9px 3px;
	}
	@media (forced-colors: active) {
		.months .marked {
			text-decoration: underline;
			text-underline-offset: 0.18em;
		}
		.shade-1 {
			--density: 2px;
		}
		.shade-2 {
			--density: 3px;
		}
		.shade-3 {
			--density: 4px;
		}
		.shade-4 {
			--density: 5px;
		}
		.cell,
		.legend i {
			border-block-end: var(--density, 0px) solid CanvasText;
		}
		.legend i {
			outline: 1px solid CanvasText;
			outline-offset: -1px;
		}
		.planned {
			border-inline-start: 2px dashed CanvasText;
		}
		.early {
			border: 1px dashed CanvasText;
		}
		.due::after,
		.legend b {
			background: CanvasText;
			border: 1px solid CanvasText;
		}
		.cell[aria-current] {
			outline: 2px dashed CanvasText;
			outline-offset: -2px;
		}
		.months button[aria-pressed='true'],
		.cell[aria-pressed='true'] {
			/* Use the system palette without an automatic text backplate over the selected fill. */
			forced-color-adjust: none;
			background: Highlight;
			color: HighlightText;
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
		.cell[aria-pressed='true'] {
			border-color: HighlightText;
		}
		.cell[aria-pressed='true'].due::after {
			background: HighlightText;
			border-color: HighlightText;
		}
		.months button:focus-visible,
		.calendar button:focus-visible {
			outline: 2px solid CanvasText;
			outline-offset: 1px;
		}
	}
	@media (pointer: coarse), (max-width: 600px) {
		.short .cell,
		.months button {
			min-height: 44px;
		}
	}
</style>
