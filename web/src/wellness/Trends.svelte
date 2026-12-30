<script lang="ts">
	import { ArrowUpRight, ChevronLeft, ChevronRight, Droplet, Flame, Utensils } from '@lucide/svelte'
	import { tick } from 'svelte'
	import { addCalendarDays, calendarDateLabel } from '../calendar/calendar'
	import type { DaySummary } from './types'
	import {
		estimateFor,
		indexSummaries,
		intensity,
		mealKinds,
		mondayIndex,
		scaleTop,
		summarize,
		trendDates,
		type TrendMetric,
		type TrendView,
	} from './trends'
	import { trendCopy } from './trends.copy'
	import './trends.css'

	let {
		zh,
		today,
		selected,
		days,
		waterGoal,
		view = $bindable('week'),
		onopen,
	}: {
		zh: boolean
		today: string
		selected: string
		days: DaySummary[]
		waterGoal: number
		view?: TrendView
		onopen: (day: string) => void
	} = $props()

	const views: TrendView[] = ['week', 'monthDays', 'calendar', 'year']
	const weekdays = Array.from({ length: 7 }, (_, index) => addCalendarDays('2024-01-01', index))
	const ticks = [1, 0.75, 0.5, 0.25, 0]
	const plotHeight = 120
	let metric = $state<TrendMetric>('water')
	let pick = $state<{ anchor: string; date: string } | null>(null)
	let heatScroll = $state<HTMLDivElement>()

	const copy = $derived(zh ? trendCopy.zh : trendCopy.en)
	const locale = $derived(zh ? 'zh-CN' : 'en')
	const number = $derived(new Intl.NumberFormat(locale))
	const decimals = $derived(new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }))
	const dates = $derived(trendDates(view, selected))
	const datesSet = $derived(new Set(dates))
	const first = $derived(dates[0])
	const last = $derived(dates[dates.length - 1])
	const active = $derived(pick?.anchor === selected && datesSet.has(pick.date) ? pick.date : selected)
	const byDay = $derived(indexSummaries(days))
	const stats = $derived(summarize(dates, byDay, waterGoal))
	const detail = $derived(byDay.get(active))
	const energy = $derived(estimateFor(detail))
	const slots = $derived(dates.map((date) => byDay.get(date)))
	const waterTop = $derived(
		scaleTop(
			slots.map((day) => day?.water_ml ?? 0),
			Math.max(waterGoal, 1000),
			400,
		),
	)
	const energyTop = $derived(
		scaleTop(
			slots.map((day) => estimateFor(day)?.high ?? 0),
			400,
			400,
		),
	)
	const weekPad = $derived(mondayIndex(first))
	const weekCount = $derived(Math.ceil((weekPad + dates.length) / 7))
	// A rolling year can start on December 31. Only label a partial first
	// month if it has enough space before the next printed month.
	const heatColumns = $derived(
		dates.flatMap((date, index) =>
			date.endsWith('-01') || (index === 0 && date.slice(-2) <= '08')
				? [{ date, col: 1 + Math.floor((index + weekPad) / 7) }]
				: [],
		),
	)
	const dateMarks = $derived(dates.map((_, index) => view === 'week' || [0, 7, 14, 21, 29].includes(index)))

	// A rolling year opens on the latest weeks, including when a parent date change moves the window.
	$effect(() => {
		const scroller = heatScroll
		if (!scroller || view !== 'year' || !selected) return
		void tick().then(() => {
			if (heatScroll === scroller) revealHeatDay(scroller, active)
		})
	})

	function fullDate(date: string) {
		return calendarDateLabel(date, locale, { dateStyle: 'full' })
	}

	function shortDate(date: string) {
		return calendarDateLabel(date, locale, { month: 'short', day: 'numeric' })
	}

	function estimateText(value: NonNullable<ReturnType<typeof estimateFor>>) {
		return value.low === value.high
			? number.format(value.low)
			: `${number.format(value.low)}–${number.format(value.high)}`
	}

	function labelFor(date: string, day: DaySummary | undefined) {
		if (!day) return `${fullDate(date)} · ${date > today ? copy.future : copy.none}`
		const estimate = estimateFor(day)
		return [
			fullDate(date),
			day.water_count ? `${number.format(day.water_ml)} ${copy.waterUnit}` : copy.noWater,
			day.meal_count ? `${number.format(day.meal_count)} ${copy.mealEntries}` : copy.noMeals,
			estimate ? `${copy.energy} ${estimateText(estimate)} ${copy.kcalUnit}` : copy.noEnergy,
		].join(' · ')
	}

	function revealHeatDay(scroller: HTMLDivElement, date: string) {
		const button = scroller.querySelector<HTMLButtonElement>(`[data-day="${date}"]`)
		if (!button) return
		const outer = scroller.getBoundingClientRect()
		const inner = button.getBoundingClientRect()
		if (inner.left < outer.left + 32) scroller.scrollLeft += inner.left - outer.left - 32
		if (inner.right > outer.right - 8) scroller.scrollLeft += inner.right - outer.right + 8
	}

	function choose(date: string, reveal = false) {
		if (!datesSet.has(date)) return
		pick = { anchor: selected, date }
		if (reveal && heatScroll) revealHeatDay(heatScroll, date)
	}

	async function move(event: KeyboardEvent, date: string, layout: 'linear' | 'month' | 'heat') {
		const offsets: Record<string, number> = {
			ArrowLeft: layout === 'heat' ? -7 : -1,
			ArrowRight: layout === 'heat' ? 7 : 1,
			ArrowUp: layout === 'month' ? -7 : -1,
			ArrowDown: layout === 'month' ? 7 : 1,
		}
		const offset = offsets[event.key]
		if (offset === undefined && event.key !== 'Home' && event.key !== 'End') return
		event.preventDefault()
		const group = (event.currentTarget as HTMLElement).closest('[data-day-group]')
		const candidate =
			event.key === 'Home' ? first : event.key === 'End' ? last : addCalendarDays(date, offset)
		const next = candidate < first ? first : candidate > last ? last : candidate
		choose(next, layout === 'heat')
		await tick()
		group?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus({ preventScroll: true })
	}
</script>

<section class="wellness-trends" aria-label={copy.heading}>
	<header class="trends-head">
		<div>
			<h2>{copy.heading}</h2>
			<p class="trends-period">
				{#if view === 'calendar'}
					{calendarDateLabel(first, locale, { year: 'numeric', month: 'long' })}
				{:else}
					{calendarDateLabel(first, locale, { dateStyle: 'medium' })} – {calendarDateLabel(last, locale, {
						dateStyle: 'medium',
					})}
				{/if}
			</p>
		</div>
		<div class="trends-switch" role="group" aria-label={copy.viewLabel}>
			{#each views as item, index (item)}
				<button type="button" aria-pressed={view === item} onclick={() => (view = item)}>
					{copy.views[index]}
				</button>
			{/each}
		</div>
	</header>

	<dl class="trends-stats">
		<div class="trends-stat trends-water">
			<dt>{copy.average}</dt>
			<dd>
				{stats.waterAverage === null ? '—' : number.format(stats.waterAverage)}
				{#if stats.waterAverage !== null}<small>{copy.waterUnit}</small>{/if}
			</dd>
			<dd class="trends-stat-note">{number.format(stats.waterDays)} {copy.waterDays}</dd>
		</div>
		<div class="trends-stat trends-water">
			<dt>{copy.goalDays}</dt>
			<dd>
				{stats.waterDays && waterGoal > 0
					? number.format(stats.goalDays)
					: '—'}{#if stats.waterDays && waterGoal > 0}<small> / {number.format(stats.waterDays)}</small>{/if}
			</dd>
			<dd class="trends-stat-note">{copy.goal} {number.format(waterGoal)} {copy.waterUnit}</dd>
		</div>
		<div class="trends-stat trends-meals">
			<dt>{copy.mealDays}</dt>
			<dd>
				{number.format(stats.mealDays)}{#if zh}<small> 天</small>{/if}
			</dd>
			<dd class="trends-stat-note">{number.format(stats.mealTotal)} {copy.mealEntries}</dd>
		</div>
		<div class="trends-stat trends-meals">
			<dt>{copy.energyCoverage}</dt>
			<dd>
				{stats.coverage === null ? '—' : number.format(stats.coverage)}{#if stats.coverage !== null}<small>
						%
					</small>{/if}
			</dd>
			<dd class="trends-stat-note">
				{stats.mealTotal
					? `${number.format(stats.estimated)} / ${number.format(stats.mealTotal)} ${copy.estimatedEntries}`
					: copy.noMeals}
			</dd>
		</div>
	</dl>

	<article class="trends-detail">
		<div class="trends-detail-date">
			<div class="trends-day-nav">
				<button
					type="button"
					aria-label={copy.previous}
					aria-disabled={active === first}
					onclick={() => active > first && choose(addCalendarDays(active, -1), true)}
				>
					<ChevronLeft size={17} />
				</button>
				<button
					type="button"
					aria-label={copy.next}
					aria-disabled={active === last}
					onclick={() => active < last && choose(addCalendarDays(active, 1), true)}
				>
					<ChevronRight size={17} />
				</button>
			</div>
			<div class="trends-active-date" aria-live="polite">
				<time datetime={active}>{fullDate(active)}</time>
				{#if !detail}<small>{active > today ? copy.future : copy.none}</small>{/if}
			</div>
			<button
				class="trends-open"
				type="button"
				disabled={active > today || active < '1900-01-01'}
				onclick={() => onopen(active)}
			>
				{copy.open}
				<ArrowUpRight size={14} />
			</button>
		</div>
		<dl class="trends-detail-values">
			<div>
				<dt><Droplet size={14} /> {copy.water}</dt>
				<dd>{detail?.water_count ? `${number.format(detail.water_ml)} ${copy.waterUnit}` : '—'}</dd>
				{#if detail?.water_count && waterGoal > 0}
					<dd class="trends-subvalue">{Math.round((detail.water_ml / waterGoal) * 100)}% · {copy.goal}</dd>
				{/if}
			</div>
			<div>
				<dt><Utensils size={14} /> {copy.meals}</dt>
				<dd>{detail?.meal_count ? number.format(detail.meal_count) : '—'}</dd>
				{#if detail?.meal_count}
					<dd class="trends-subvalue">
						{mealKinds
							.filter((kind) => detail && detail[kind])
							.map((kind) => `${copy[kind]}${detail && detail[kind] > 1 ? ` ×${detail[kind]}` : ''}`)
							.join(' · ')}
					</dd>
				{/if}
			</div>
			<div>
				<dt><Flame size={14} /> {copy.energy}</dt>
				<dd>{energy ? `${estimateText(energy)} ${copy.kcalUnit}` : '—'}</dd>
				{#if detail?.meal_count}
					<dd class="trends-subvalue">{detail.kcal_count} / {detail.meal_count} {copy.estimatedEntries}</dd>
				{/if}
			</div>
		</dl>
	</article>

	{#snippet dayHit(date: string, day: DaySummary | undefined)}
		<button
			class="trends-hit"
			type="button"
			data-day={date}
			tabindex={date === active ? 0 : -1}
			aria-label={labelFor(date, day)}
			aria-pressed={date === active}
			title={labelFor(date, day)}
			onclick={() => choose(date)}
			onkeydown={(event) => move(event, date, 'linear')}
		>
		</button>
	{/snippet}

	{#snippet dateAxis()}
		<div class="trends-chart-dates" style:--slots={dates.length} aria-hidden="true">
			{#each dates as date, index (date)}
				{#if dateMarks[index]}
					<span
						style:grid-column={index + 1}
						class={{ 'first-mark': index === 0, 'last-mark': index === dates.length - 1 }}
					>
						{view === 'week' ? date.slice(-2) : shortDate(date)}
					</span>
				{/if}
			{/each}
		</div>
	{/snippet}

	{#if view === 'week' || view === 'monthDays'}
		<div class="trends-charts">
			<article class="trends-chart trends-water" aria-label={copy.waterAmount}>
				<header class="trends-chart-head">
					<h3><Droplet size={17} /> {copy.waterAmount}</h3>
					{#if waterGoal > 0}
						<span class="trends-goal-key">{copy.goal} {number.format(waterGoal)} {copy.waterUnit}</span>
					{/if}
				</header>
				<div class="trends-plot" role="group" aria-label={copy.waterAmount} data-day-group>
					<div class="trends-scale" aria-hidden="true">
						{#each ticks as ratio (ratio)}
							<span>
								{decimals.format((waterTop * ratio) / 1000)}{ratio === 1 ? ` ${copy.literUnit}` : ''}
							</span>
						{/each}
					</div>
					<div class="trends-plot-area">
						<svg
							class="trends-bars"
							viewBox="0 0 {dates.length * 20} {plotHeight}"
							preserveAspectRatio="none"
							aria-hidden="true"
						>
							{#each ticks as ratio (ratio)}
								<line
									class="trends-grid-line"
									x1="0"
									x2={dates.length * 20}
									y1={(1 - ratio) * plotHeight}
									y2={(1 - ratio) * plotHeight}
									vector-effect="non-scaling-stroke"
								/>
							{/each}
							{#each dates as date, index (date)}
								{const day = $derived(slots[index])}
								{#if day?.water_count}
									{const height = $derived(Math.max(1, (day.water_ml / waterTop) * (plotHeight - 2)))}
									<rect
										class={['trends-water-bar', { met: waterGoal > 0 && day.water_ml >= waterGoal }]}
										x={index * 20 + 4}
										y={plotHeight - height}
										width="12"
										{height}
										rx="2"
									/>
								{/if}
							{/each}
							{#if waterGoal > 0}
								<line
									class="trends-goal-line"
									x1="0"
									x2={dates.length * 20}
									y1={plotHeight - (waterGoal / waterTop) * (plotHeight - 2)}
									y2={plotHeight - (waterGoal / waterTop) * (plotHeight - 2)}
									vector-effect="non-scaling-stroke"
								/>
							{/if}
						</svg>
						<div class="trends-hit-grid" style:--slots={dates.length}>
							{#each dates as date, index (date)}
								{@render dayHit(date, slots[index])}
							{/each}
						</div>
					</div>
					{@render dateAxis()}
				</div>
				<p class="trends-caption">{copy.waterHelp}</p>
			</article>

			<article class="trends-chart trends-meals" aria-label={copy.mealsLabel}>
				<header class="trends-chart-head">
					<h3><Utensils size={17} /> {copy.mealsLabel}</h3>
				</header>
				<div class="trends-plot trends-meal-plot" role="group" aria-label={copy.mealsLabel} data-day-group>
					<div class="trends-meal-labels" aria-hidden="true">
						{#each mealKinds as kind (kind)}<span>{copy[kind]}</span>{/each}
					</div>
					<div class="trends-meal-area">
						<div class="trends-meal-grid" style:--slots={dates.length} aria-hidden="true">
							{#each mealKinds as kind (kind)}
								{#each dates as date, index (date)}
									<i class={{ filled: Boolean(slots[index]?.[kind]) }}></i>
								{/each}
							{/each}
						</div>
						<div class="trends-hit-grid" style:--slots={dates.length}>
							{#each dates as date, index (date)}
								{@render dayHit(date, slots[index])}
							{/each}
						</div>
					</div>
					{@render dateAxis()}
				</div>
				<p class="trends-caption">{copy.mealHelp}</p>
			</article>

			<article class="trends-chart trends-meals" aria-label={copy.energy}>
				<header class="trends-chart-head">
					<h3><Flame size={17} /> {copy.energy}</h3>
					<span>{copy.kcalUnit}</span>
				</header>
				<div class="trends-plot" role="group" aria-label={copy.energy} data-day-group>
					<div class="trends-scale" aria-hidden="true">
						{#each ticks as ratio (ratio)}
							<span>{number.format(energyTop * ratio)}</span>
						{/each}
					</div>
					<div class="trends-plot-area">
						<svg
							class="trends-bars"
							viewBox="0 0 {dates.length * 20} {plotHeight}"
							preserveAspectRatio="none"
							aria-hidden="true"
						>
							{#each ticks as ratio (ratio)}
								<line
									class="trends-grid-line"
									x1="0"
									x2={dates.length * 20}
									y1={(1 - ratio) * plotHeight}
									y2={(1 - ratio) * plotHeight}
									vector-effect="non-scaling-stroke"
								/>
							{/each}
							{#each dates as date, index (date)}
								{const value = $derived(estimateFor(slots[index]))}
								{#if value}
									{const height = $derived(
										Math.max(3, ((value.high - value.low) / energyTop) * (plotHeight - 3)),
									)}
									<rect
										class="trends-energy-bar"
										x={index * 20 + 6}
										y={Math.min(
											plotHeight - height,
											plotHeight - 3 - (value.high / energyTop) * (plotHeight - 3),
										)}
										width="8"
										{height}
										rx="2"
									/>
								{/if}
							{/each}
						</svg>
						<div class="trends-hit-grid" style:--slots={dates.length}>
							{#each dates as date, index (date)}
								{@render dayHit(date, slots[index])}
							{/each}
						</div>
					</div>
					{@render dateAxis()}
				</div>
				<p class="trends-caption">{copy.energyHelp}</p>
			</article>
		</div>
	{:else if view === 'calendar'}
		<article class="trends-chart">
			<div class="trends-calendar" role="group" data-day-group aria-label={copy.views[2]}>
				{#each weekdays as weekday (weekday)}
					<span class="trends-week-label">{calendarDateLabel(weekday, locale, { weekday: 'short' })}</span>
				{/each}
				{#each dates as date, index (date)}
					{const day = $derived(slots[index])}
					<button
						class={['trends-cal-day', { future: date > today && !day }]}
						type="button"
						data-day={date}
						style:grid-column={mondayIndex(date) + 1}
						tabindex={date === active ? 0 : -1}
						aria-label={labelFor(date, day)}
						aria-pressed={date === active}
						title={labelFor(date, day)}
						onclick={() => choose(date)}
						onkeydown={(event) => move(event, date, 'month')}
					>
						<span class="trends-cal-date">{Number(date.slice(-2))}</span>
						<span class="trends-cal-water" aria-hidden="true">
							{#if day?.water_count && waterGoal > 0}
								<i
									class={{ met: day.water_ml >= waterGoal }}
									style:width={`${Math.min(100, (day.water_ml / waterGoal) * 100)}%`}
								></i>
							{/if}
						</span>
						<span class="trends-cal-meals" aria-hidden="true">
							{#each mealKinds as kind (kind)}<i class={{ filled: Boolean(day?.[kind]) }}></i>{/each}
						</span>
					</button>
				{/each}
			</div>
			<p class="trends-caption">{copy.monthHelp}</p>
		</article>
	{:else}
		<article class="trends-chart">
			<header class="trends-chart-head trends-heat-head">
				<div class="trends-switch" role="group" aria-label={copy.heatLabel}>
					<button type="button" aria-pressed={metric === 'water'} onclick={() => (metric = 'water')}>
						{copy.heatWater}
					</button>
					<button type="button" aria-pressed={metric === 'meals'} onclick={() => (metric = 'meals')}>
						{copy.heatMeals}
					</button>
				</div>
				<label class="trends-heat-input">
					<span>{copy.choose}</span>
					<input
						type="date"
						min={first}
						max={last}
						value={active}
						onchange={(event) => {
							const input = event.currentTarget
							if (datesSet.has(input.value)) choose(input.value, true)
							else input.value = active
						}}
					/>
				</label>
			</header>
			<div class="trends-heat-scroll" bind:this={heatScroll}>
				<div
					class={['trends-heat', metric === 'meals' ? 'trends-meals' : 'trends-water']}
					style:--weeks={weekCount}
					role="group"
					data-day-group
					aria-label={copy.views[3]}
				>
					{#each heatColumns as { date, col } (date)}
						<span
							class="trends-month-label"
							style:grid-column={col + 1}
							style:justify-self={col === weekCount ? 'end' : col === weekCount - 1 ? 'center' : 'start'}
						>
							{calendarDateLabel(date, locale, { month: 'short' })}
						</span>
					{/each}
					{#each weekdays as weekday, index (weekday)}
						{#if index % 2 === 0}
							<span class="trends-heat-weekday" style:grid-row={index + 2}>
								{calendarDateLabel(weekday, locale, { weekday: 'short' })}
							</span>
						{/if}
					{/each}
					{#each dates as date, index (date)}
						{const day = $derived(slots[index])}
						<button
							class={['trends-heat-day', { future: date > today && !day }]}
							type="button"
							data-day={date}
							data-level={intensity(day, metric, waterGoal)}
							tabindex={date === active ? 0 : -1}
							style:grid-column={Math.floor((weekPad + index) / 7) + 2}
							style:grid-row={mondayIndex(date) + 2}
							aria-label={labelFor(date, day)}
							aria-pressed={date === active}
							title={labelFor(date, day)}
							onclick={() => choose(date)}
							onkeydown={(event) => move(event, date, 'heat')}
						>
						</button>
					{/each}
				</div>
			</div>
			<div class={['trends-heat-key', metric === 'meals' ? 'trends-meals' : 'trends-water']}>
				{#each metric === 'water' ? copy.waterLevels : copy.mealLevels as label, level (label)}
					<span><i data-level={level}></i>{label}</span>
				{/each}
			</div>
			<p class="trends-caption">{copy.yearHelp}</p>
		</article>
	{/if}
</section>
