<script lang="ts">
	import { Plus, ArrowUpRight, CalendarCheck2 } from '@lucide/svelte'
	import { calendarDateLabel, addCalendarDays } from './calendar'
	import { calendarLunarLabel } from './calendarDisplay'
	import { fullDay, eventTime, theme, occupied, elapsedText, type Display } from './model'
	let { display, dates, single = false }: { display: Display; dates: string[]; single?: boolean } = $props()
	let zh = $derived(display.lang === 'zh-CN')
	let expanded = $state<Record<string, number>>({})
	let days = $derived(
		dates.map((date) => {
			const events = display.segments.get(date) ?? []
			const { bands, minutes } = occupied(events)
			const day = events[0]?.dayMinutes ?? 1440
			return { date, events, bands, minutes, day }
		}),
	)
	let calendar = $derived(days.filter((d) => single || d.events.length || d.date === display.selected))
	const limit = 40
</script>

<div class={['agenda', { single, compact: display.compact }]}>
	{#each calendar as { date, events, bands, minutes, day } (date)}
		{const visible = $derived(expanded[date] ?? limit)}
		<section class={{ current: display.today === date }} data-agenda-date={date}>
			<header>
				<div>
					<h3>
						<span>{calendarDateLabel(date, display.lang, { weekday: 'short' })}</span>
						<time datetime={date}>
							{calendarDateLabel(date, display.lang, { month: 'short', day: 'numeric' })}
						</time>
					</h3>
					{#if display.lunar}<span class="lunar">{calendarLunarLabel(date, display.lang)}</span>{/if}
				</div>
				<button
					class="icon-key"
					onclick={() => display.create({ date })}
					aria-label={(zh ? '新建安排' : 'Schedule') + ' · ' + fullDay(date, display.lang)}
				>
					<Plus size={18} />
				</button>
			</header>
			<div class="stack">
				{#if events.length}
					<div class="stats">
						<div>
							{events.length}
							{zh ? '条安排' : events.length === 1 ? 'event' : 'events'}
							{#if minutes > 0}
								· {zh ? '占用' : 'Busy'}
								{elapsedText(minutes, display.lang)}{/if}
						</div>
						{#if minutes > 0}<div class="ruler" aria-hidden="true">
								{#each bands as band}<i
										style:left={(100 * band.start) / day + '%'}
										style:width={(100 * (band.end - band.start)) / day + '%'}
									></i>{/each}
							</div>{/if}
					</div>
					{#each events.slice(0, visible) as event (event.id)}
						{const item = $derived(event.item)}
						<button
							class={['event', { done: item.done }]}
							style:--signal={theme(item)}
							onclick={() => display.inspect(event.taskId)}
							data-task-id={event.taskId}
						>
							<time class={{ deadline: event.kind === 'due' }}>
								{eventTime(event, display.zone, display.lang)}
								{#if event.kind === 'all_day' && item.all_day_start && item.all_day_end && (event.continuesBefore || event.continuesAfter)}
									<span class="span">
										{calendarDateLabel(item.all_day_start, display.lang, {
											month: 'short',
											day: 'numeric',
										})}–{calendarDateLabel(addCalendarDays(item.all_day_end, -1), display.lang, {
											month: 'short',
											day: 'numeric',
										})}
									</span>
								{/if}
							</time>
							<span class="subject">
								<strong dir="auto">{item.title}</strong><small>
									<span title={item.project_title}>{item.project_title}</span>
									{#if (item.priority ?? 0) >= 3}
										· P{item.priority}{/if}
								</small>
							</span>
							<ArrowUpRight size={16} />
						</button>
					{/each}
					{#if events.length > visible}<button
							class="action more"
							onclick={() => (expanded[date] = visible + limit)}
						>
							{zh ? '加载更多' : 'Show more'} · {events.length - visible}
						</button>{/if}
				{:else}
					<div class="empty">
						<CalendarCheck2 size={21} />{zh ? '这天没有符合条件的安排。' : 'No matching events this day.'}
					</div>
				{/if}
			</div>
		</section>
	{/each}
</div>

<style>
	.agenda {
		display: grid;
		align-content: start;
		gap: 14px;
		container-type: inline-size;
	}
	section {
		display: grid;
		grid-template-columns: 182px minmax(0, 1fr);
		background: var(--surface);
		border: 1px solid var(--line);
		border-top-color: var(--ink);
		scroll-margin-top: 12px;
	}
	header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 6px;
		padding: 12px 12px 12px 16px;
		border-inline-end: 1px solid var(--line);
		background: linear-gradient(125deg, transparent 76%, var(--dim) 76%, var(--dim) 77%, transparent 77.3%);
	}
	.current header {
		box-shadow: inset 4px 0 var(--accent);
	}
	.span {
		display: block;
		font-weight: 500;
		color: var(--muted);
		font-size: 0.75rem;
	}
	h3 {
		margin: 0;
		display: grid;
		gap: 2px;
		font: 750 1.4rem var(--display);
	}
	h3 span,
	.lunar,
	.stats,
	small {
		font: 500 0.788rem var(--font);
		color: var(--muted);
	}
	.stack {
		min-width: 0;
	}
	.stats,
	.event,
	.empty {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 16px;
	}
	.stats {
		justify-content: space-between;
		min-height: 38px;
		border-bottom: 1px solid var(--dim);
	}
	.ruler {
		position: relative;
		flex: 0 1 36%;
		height: 8px;
		background:
			repeating-linear-gradient(90deg, var(--line) 0 1px, transparent 1px calc(100% / 24)), var(--paper);
	}
	.ruler i {
		position: absolute;
		height: 100%;
		min-width: 2px;
		background: var(--blue);
	}
	.event {
		width: 100%;
		text-align: left;
		overflow-wrap: anywhere;
		line-height: 1.45;
		transition: background 0.15s;
	}
	.event:hover,
	.event:focus-visible {
		background: var(--paper);
	}
	.event + .event {
		border-top: 1px solid var(--dim);
	}
	.event time {
		flex: 0 0 7.5rem;
		font: 600 0.813rem var(--font);
		font-variant-numeric: tabular-nums;
	}
	.deadline {
		color: var(--warn);
	}
	.subject {
		display: grid;
		gap: 2px;
		padding-inline-start: 10px;
		border-inline-start: 3px solid var(--signal);
		flex: 1;
		min-width: 0;
	}
	.subject small {
		display: flex;
		min-width: 0;
		gap: 4px;
		white-space: nowrap;
	}
	.subject small span {
		min-width: 0;
		text-overflow: ellipsis;
		overflow: hidden;
		white-space: nowrap;
	}
	.event strong {
		font-size: 0.92rem;
		font-weight: 650;
	}
	.done strong {
		text-decoration: line-through;
		color: var(--muted);
	}
	.event :global(svg) {
		color: var(--muted);
	}
	.empty {
		color: var(--muted);
		font-size: 0.875rem;
		min-height: 92px;
	}
	.more {
		width: 100%;
		color: var(--blue);
	}
	.compact .event {
		padding-block: 6px;
	}
	.compact .subject {
		gap: 0;
	}
	@container (max-width:680px) {
		section {
			grid-template-columns: minmax(0, 1fr);
		}
		header {
			align-items: center;
			padding: 0 8px 0 13px;
			border: 0;
			border-bottom: 1px solid var(--dim);
			background: var(--paper);
		}
		header > div,
		h3 {
			display: flex;
			align-items: baseline;
			gap: 8px;
		}
		h3 {
			font-size: 1.05rem;
		}
		header > div,
		h3 {
			flex-wrap: wrap;
			row-gap: 2px;
		}
		.stats {
			flex-wrap: wrap;
		}
		.ruler {
			flex: 1;
			max-width: 38%;
		}
		.stats,
		.event,
		.empty {
			padding: 8px 12px;
		}
		.event {
			gap: 8px;
		}
		.event time {
			flex-basis: 5.7rem;
		}
	}
	@container (max-width:420px) {
		.event {
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			grid-template-areas: 'time icon' 'what icon';
			gap: 1px 5px;
			padding-block: 8px;
		}
		.event time {
			grid-area: time;
			padding-left: 13px;
			font-size: 0.775rem;
			color: var(--blue);
		}
		.event time.deadline {
			color: var(--warn);
		}
		.span {
			display: inline;
			margin-left: 6px;
		}
		.subject {
			grid-area: what;
		}
		.event :global(svg) {
			grid-area: icon;
		}
		.stats {
			min-height: 32px;
		}
	}
</style>
