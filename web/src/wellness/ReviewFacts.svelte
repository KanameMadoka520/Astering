<script lang="ts">
	import { GlassWater, MoonStar, Utensils, ArrowUpRight } from '@lucide/svelte'
	import type { WellnessSnapshot } from '@sdk/types.gen'
	import { calories } from './model'
	import { observed, measure, periodText, type Metric } from './reviews'
	let {
		facts,
		zh,
		open,
	}: { facts: WellnessSnapshot; zh: boolean; open: (day: string, metric: Metric) => void } = $props()
	let current = $derived(facts.current)
	let previous = $derived(facts.previous)
	let metrics = $derived.by(() => [
		{ key: 'meal' as const, label: zh ? '餐饮' : 'Meals', icon: Utensils },
		{ key: 'water' as const, label: zh ? '饮水' : 'Water', icon: GlassWater },
		...(facts.include_sleep ? [{ key: 'sleep' as const, label: zh ? '睡眠' : 'Sleep', icon: MoonStar }] : []),
	])
	let selection = $state<Metric>('meal')
	let metric = $derived(selection === 'sleep' && !facts.include_sleep ? 'meal' : selection)
	let series = $derived(facts.points.map((point) => ({ ...observed(point, metric), point })))
	let max = $derived(Math.max(1, ...series.map((col) => col.average ?? 0)))
	let index = $state<number>()
	let cursor = $derived(
		index === undefined || index >= series.length
			? series.reduce((last, d, i) => (d.count > 0 ? i : last), 0)
			: index,
	)
	let active = $derived(series[cursor])
	let heading = $derived(metrics.find((m) => m.key === metric)?.label)
</script>

<div class="wr-facts" data-review-facts>
	<div class="wr-overline">
		<strong>{periodText(current)}</strong>
		<span>
			{zh
				? `有记录 ${current.recorded_days} / ${current.days} 天`
				: `${current.recorded_days} / ${current.days} days logged`}
		</span>
	</div>
	<div class={['wr-metrics', { triple: facts.include_sleep }]}>
		{#each metrics as item}
			{const d = $derived(observed(current, item.key))}
			{const p = $derived(observed(previous, item.key))}
			<button
				class={['wr-metric', item.key]}
				aria-pressed={metric === item.key}
				data-review-metric={item.key}
				onclick={() => {
					selection = item.key
					index = undefined
				}}
			>
				<span><item.icon size={16} />{item.label} · {d.count}{zh ? ' 天' : ' d'}</span>
				<b>{measure(d.count ? d.total : null, item.key, zh)}</b>
				<small>{zh ? '记录日均' : 'Per logged day'} {measure(d.average, item.key, zh)}</small>
				<small>{zh ? '上期日均' : 'Prior avg'} {measure(p.average, item.key, zh)}</small>
			</button>
		{/each}
	</div>
	{#if current.meal_count}
		<div class="wr-meal-line">
			<span>
				{zh
					? `早 ${current.breakfast} · 午 ${current.lunch} · 晚 ${current.dinner} · 加餐 ${current.snack}`
					: `Breakfast ${current.breakfast} · Lunch ${current.lunch} · Dinner ${current.dinner} · Snacks ${current.snack}`}
			</span>
			<span>
				{#if current.kcal_count}
					{zh ? `其中 ${current.kcal_count} 餐合计` : `Across ${current.kcal_count} logged estimates`}
					<b>{calories(current.kcal_low, current.kcal_high)} kcal</b>
				{:else}{zh ? '未记录热量' : 'Calories not logged'}{/if}
			</span>
		</div>
	{/if}
	{#if current.days > 1 && active}
		<div class={['wr-series', metric]}>
			<div class="wr-overline">
				<span>{heading} · {zh ? '记录日均' : 'Per logged day'}</span>
				<span>{periodText(active.point)} <b>{measure(active.average, metric, zh)}</b></span>
			</div>
			<div class="wr-plot">
				{#each series as col, i}
					<div aria-hidden="true" class={{ here: cursor === i, missing: !col.count }}>
						<span style:height={((col.average ?? 0) * 100) / max + '%'}></span>
					</div>
				{/each}
				<input
					type="range"
					min="0"
					max={series.length - 1}
					step="1"
					value={cursor}
					aria-label={zh ? '滑动查看各时段' : 'Inspect intervals'}
					aria-valuetext={periodText(active.point) + ' ' + measure(active.average, metric, zh)}
					oninput={(e) => (index = Number(e.currentTarget.value))}
				/>
			</div>
			<div class="wr-overline">
				<small>{current.date_from}</small>
				<small>{zh ? '滑动查看 · 虚线表示没记录' : 'Slide to inspect · Dashes mark gaps'}</small>
				<small>{current.date_until}</small>
			</div>
			{#if active.point.days === 1}
				<button class="wj-link" onclick={() => open(active.point.date_from, metric)}>
					{zh ? '查看这一天' : 'Open this day'}<ArrowUpRight size={14} />
				</button>
			{/if}
		</div>
	{/if}
	<small>
		{zh ? '上期' : 'Previous period'}
		{periodText(previous)} · {zh ? '只对有记录的日期求平均。' : 'Averages exclude unlogged days.'}
	</small>
</div>
