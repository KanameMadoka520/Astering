<script lang="ts">
	import { tick } from 'svelte'
	import { calendarDateLabel, addCalendarMonths, calendarTimeLabel, calendarRange } from './calendar'
	import { calendarLunarLabel } from './calendarDisplay'
	import { fullDay, monthKey, theme, type Display } from './model'
	let {
		display,
		week,
		month,
		landscape = false,
		fold = false,
		mini = false,
		compact = false,
	}: {
		display: Display
		week: number
		month: string
		landscape?: boolean
		fold?: boolean
		mini?: boolean
		compact?: boolean
	} = $props()
	let zh = $derived(display.lang === 'zh-CN')
	let dates = $derived(
		fold ? calendarRange('week', display.selected, week, 7).dates : calendarRange('month', month, week).dates,
	)
	let grid = $state<HTMLElement>()
	$effect(() => {
		if (!landscape || fold || !grid) return
		grid.querySelector('[data-day="' + display.selected + '"]')?.scrollIntoView({ block: 'nearest' })
	})
	async function keydown(e: KeyboardEvent, date: string) {
		const next =
			monthKey(date, e.key, week) ??
			(e.key === 'PageUp'
				? addCalendarMonths(date, -1)
				: e.key === 'PageDown'
					? addCalendarMonths(date, 1)
					: null)
		if (!next) return
		e.preventDefault()
		display.choose(next)
		await tick()
		grid?.querySelector<HTMLButtonElement>('[data-day="' + next + '"]')?.focus()
	}
</script>

<div class={['dates', { mini, fold, compact, landscape }]} bind:this={grid}>
	{#each dates.slice(0, 7) as day}
		<span class="weekday">{calendarDateLabel(day, display.lang, { weekday: 'short' })}</span>
	{/each}
	{#each dates as day (day)}
		{const events = $derived(display.segments.get(day) ?? [])}
		{const current = $derived(day === display.selected)}
		<button
			class={[
				'day',
				{ current, outside: !fold && day.slice(0, 7) !== month.slice(0, 7), today: display.today === day },
			]}
			data-day={day}
			aria-label={fullDay(day, display.lang) + ' · ' + events.length + (zh ? '条安排' : ' events')}
			aria-pressed={current}
			tabindex={current ? 0 : -1}
			onclick={() => display.choose(day)}
			ondblclick={() => display.create({ date: day })}
			onkeydown={(e) => keydown(e, day)}
		>
			<span class="number">
				<time datetime={day}>{Number(day.slice(8))}</time>
				{#if display.lunar}<small>{calendarLunarLabel(day, display.lang)}</small>{/if}
			</span>
			{#if events.length}
				<span class="dots" aria-hidden="true">
					{#each events.slice(0, events.length > 3 ? 1 : 3) as event}<i style:--pigment={theme(event.item)}
						></i>{/each}{#if events.length > 3}<b>{events.length > 99 ? '99+' : events.length}</b>{/if}
				</span>
				{#if !mini}
					<span class="marks" aria-hidden="true">
						{#each events.slice(0, compact ? 1 : 2) as event}
							<span class={['band', { done: event.item.done }]} style:--pigment={theme(event.item)}>
								{#if event.kind !== 'all_day'}<b>
										{calendarTimeLabel(new Date(event.startMs), display.zone, display.lang)}
									</b>{/if}
								{event.item.title}
							</span>
						{/each}
						{#if events.length > (compact ? 1 : 2)}<span class="more">
								+ {events.length - (compact ? 1 : 2)}
							</span>{/if}
					</span>
				{/if}
			{/if}
		</button>
	{/each}
</div>

<style>
	.dates {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		grid-auto-rows: minmax(min-content, 1fr);
		grid-template-rows: auto;
		gap: 1px;
		background: var(--line);
		border: 1px solid var(--line);
		container-type: inline-size;
	}
	.weekday {
		background: var(--paper);
		text-align: center;
		padding: 6px 0;
		color: var(--muted);
		font-size: 0.78rem;
	}
	.landscape .weekday {
		position: sticky;
		top: 0;
		box-shadow: 0 1px 0 var(--line);
	}
	.landscape .day {
		scroll-margin-top: 30px;
	}
	.day {
		display: flex;
		align-items: stretch;
		flex-direction: column;
		min-height: 112px;
		gap: 2px;
		background: var(--surface);
		padding: 4px;
		text-align: left;
		overflow: hidden;
	}
	.day:hover {
		background: var(--paper);
	}
	.day:focus-visible {
		outline-offset: -3px;
	}
	.day.outside {
		color: var(--muted);
		background: var(--paper);
	}
	.number {
		display: flex;
		gap: 5px;
		align-items: center;
		flex-wrap: wrap;
	}
	time {
		display: grid;
		place-items: center;
		min-height: 26px;
		min-width: 26px;
		padding: 2px;
		font: 700 0.94rem var(--font);
		font-variant-numeric: tabular-nums;
	}
	.today time {
		background: var(--ink);
		color: var(--surface);
	}
	.current {
		box-shadow: inset 0 0 0 2px var(--ink);
	}
	.current time {
		background: var(--accent);
		color: var(--hot);
	}
	small {
		font-size: 0.685rem;
		color: var(--muted);
	}
	.marks {
		display: grid;
		gap: 3px;
		grid-template-columns: minmax(0, 1fr);
		font-size: 0.75rem;
	}
	.band {
		display: block;
		position: relative;
		background: color-mix(in srgb, var(--pigment) 10%, var(--surface));
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		border-inline-start: 3px solid var(--pigment);
		padding: 3px 4px;
		line-height: 1.4;
	}
	.band b {
		font-size: 0.68rem;
		margin-right: 2px;
	}
	.done {
		text-decoration: line-through;
	}
	.more {
		padding-inline: 6px;
		font-size: 0.7rem;
		color: var(--blue);
		font-weight: 650;
	}
	.dots {
		display: none;
		align-items: center;
		justify-content: center;
		gap: 3px;
		height: 7px;
		line-height: 0.7;
	}
	.dots i {
		display: block;
		width: 6px;
		height: 4px;
		background: var(--pigment);
	}
	.dots b {
		font: 600 0.64rem/1 var(--mono);
		color: var(--blue);
	}
	.mini .dots {
		display: flex;
	}
	.compact .day {
		min-height: 84px;
	}
	.mini .day {
		min-height: 48px;
		align-items: center;
	}
	@container (max-width:660px) {
		.day,
		.compact .day,
		.mini .day {
			min-height: 47px;
			align-items: center;
			padding: 3px 0;
			gap: 3px;
		}
		.number {
			justify-content: center;
			gap: 1px;
		}
		.marks {
			display: none;
		}
		.dots {
			display: flex;
		}
		.weekday {
			padding: 4px 0;
		}
		.number small {
			display: none;
		}
		.weekday {
			font-size: min(0.78rem, 3.5cqw);
		}
		.day time {
			font-size: min(1rem, 5cqw);
		}
		.dots b {
			font-size: min(0.7rem, 3.7cqw);
		}
	}
</style>
