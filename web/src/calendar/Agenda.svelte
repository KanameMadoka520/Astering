<script lang="ts">
	import { Plus, ArrowUpRight, CalendarCheck2 } from '@lucide/svelte'
	import { calendarDateLabel, calendarTimeLabel, addCalendarDays } from './calendar'
	import { calendarLunarLabel } from './calendarDisplay'
	import { fullDay, eventTime, theme, occupied, elapsedText, type Display } from './model'
	let { display, dates, single = false }: { display: Display; dates: string[]; single?: boolean } = $props()
	const headingId = $props.id()
	let zh = $derived(display.lang === 'zh-CN')
	let expanded = $state<Record<string, number>>({})
	let days = $derived(
		dates.map((date) => {
			const events = display.segments.get(date) ?? []
			const { bands, minutes } = occupied(events)
			const range = events.find((event) => event.kind === 'range' && event.durationMinutes > 0)
			const day = range?.dayMinutes ?? 1440
			const clocks = range
				? [0, 0.25, 0.5, 0.75, 1].map((fraction) => {
						const instant = new Date(range.startMs + (day * fraction - range.topMinutes) * 60_000)
						return calendarTimeLabel(instant, display.zone, display.lang)
					})
				: []
			return { date, events, bands, minutes, day, clocks }
		}),
	)
	let calendar = $derived(days.filter((d) => single || d.events.length || d.date === display.selected))
	const limit = 40

	function keepFocusVisible({ target }: FocusEvent) {
		if (single || !(target instanceof HTMLButtonElement)) return
		const heading = target.closest('section')?.querySelector('header')
		const list = target.closest<HTMLElement>('.agenda-list')
		if (!list || !heading || heading.contains(target)) return
		requestAnimationFrame(() => {
			if (document.activeElement !== target) return
			// Landscape scrolls the list next to the picker. Portrait scrolls both together.
			const scroller = getComputedStyle(list).overflowY === 'auto' ? list : list.closest('.calendar-content')
			if (!scroller) return
			const label = heading.getBoundingClientRect()
			const event = target.getBoundingClientRect()
			const viewportTop = scroller.getBoundingClientRect().top + scroller.clientTop
			const sticky = getComputedStyle(heading).position === 'sticky'
			const top = Math.max(viewportTop, sticky && label.right > event.left ? label.bottom : viewportTop) + 4
			const bottom = viewportTop + scroller.clientHeight - 4
			const start = event.top - top
			const end = event.bottom - bottom
			if (start < 0 || end > 0) {
				const offset = start < 0 || event.height > bottom - top ? start : end
				scroller.scrollBy({ top: offset, behavior: 'instant' })
			}
		})
	}
</script>

<div class={['agenda', { single, compact: display.compact }]} onfocusin={keepFocusVisible}>
	{#each calendar as { date, events, bands, minutes, day, clocks } (date)}
		{const visible = $derived(expanded[date] ?? limit)}
		<section
			class={{ current: display.today === date }}
			data-agenda-date={date}
			aria-labelledby={`${headingId}-${date}`}
		>
			<header>
				<div>
					<h3 id={`${headingId}-${date}`}>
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
							<bdi dir="ltr">
								{events.length}
								{zh ? '条安排' : events.length === 1 ? 'event' : 'events'}
								{#if minutes > 0}
									· {zh ? '占用' : 'Busy'}
									{elapsedText(minutes, display.lang)}{/if}
							</bdi>
						</div>
						{#if minutes > 0}<div class="occupancy" dir="ltr" aria-hidden="true">
								<div class="ruler" style:--hour-step={100 / (day / 60) + '%'}>
									{#each bands as band}<i
											style:left={(100 * band.start) / day + '%'}
											style:width={(100 * (band.end - band.start)) / day + '%'}
										></i>{/each}
								</div>
								<div class="ruler-labels">
									{#each clocks as clock, index}<span style:--station={index * 25 + '%'}>{clock}</span>{/each}
								</div>
							</div>{/if}
					</div>
					{#each events.slice(0, visible) as event (event.id)}
						{const item = $derived(event.item)}
						<button
							class={['event', { done: item.done }]}
							style:--signal={theme(item)}
							onclick={(e) => display.inspect(event.taskId, single ? undefined : e.currentTarget)}
							data-task-id={event.taskId}
						>
							<time
								dir={event.kind === 'range' ? 'ltr' : undefined}
								class={{ deadline: event.kind === 'due' }}
							>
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
		align-self: start;
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 6px;
		padding: 12px 12px 12px 16px;
		border-bottom: 1px solid var(--line);
		background: linear-gradient(125deg, transparent 76%, var(--dim) 76% 77%, transparent 77.3%) var(--paper);
	}
	.agenda:not(.single) header {
		position: sticky;
		top: 0;
		z-index: 1;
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
		border-inline-start: 1px solid var(--line);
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
		display: grid;
		grid-template-columns: minmax(0, 1fr) min(50%, 22rem);
		min-height: 38px;
		border-bottom: 1px solid var(--dim);
	}
	.occupancy {
		min-width: 0;
		container: occupancy / inline-size;
	}
	.ruler {
		position: relative;
		height: 8px;
		overflow: hidden;
		background:
			repeating-linear-gradient(90deg, var(--line) 0 1px, transparent 1px var(--hour-step)), var(--paper);
	}
	.ruler i {
		position: absolute;
		height: 100%;
		min-width: 2px;
		background: var(--blue);
	}
	.ruler-labels {
		position: relative;
		min-height: 1lh;
		font: 600 0.65rem / 1.35 var(--mono);
	}
	.ruler-labels span {
		position: absolute;
		left: var(--station);
		transform: translateX(-50%);
	}
	.ruler-labels span:first-child {
		transform: none;
	}
	.ruler-labels span:last-child {
		transform: translateX(-100%);
	}
	@container occupancy (max-width: 15rem) {
		.ruler-labels span:nth-child(even) {
			display: none;
		}
	}
	@media (forced-colors: active) {
		.ruler {
			border: 1px solid ButtonBorder;
		}
		.ruler i {
			forced-color-adjust: none;
			background: Highlight;
		}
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
		.stack {
			border-inline-start: 0;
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
	@container (max-width: 36rem) {
		.stats {
			grid-template-columns: minmax(0, 1fr);
			gap: 4px;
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
	@media (max-height: 360px) {
		@container calendar (max-width: 32rem) {
			:global(.calendar-screen.landscape) .agenda:not(.single) header {
				position: static;
			}
			:global(.calendar-screen.landscape) .agenda:not(.single) .event {
				display: grid;
				grid-template-columns: max-content minmax(0, 1fr) auto;
				grid-template-areas: 'title title icon' 'time project icon';
				gap: 2px 8px;
				padding-block: 5px;
				line-height: 1.2;
				border-inline-start: 3px solid var(--signal);
			}
			:global(.calendar-screen.landscape) .agenda:not(.single) .subject {
				display: contents;
			}
			:global(.calendar-screen.landscape) .agenda:not(.single) .subject strong {
				grid-area: title;
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
			}
			:global(.calendar-screen.landscape) .agenda:not(.single) .subject small {
				grid-area: project;
			}
			:global(.calendar-screen.landscape) .agenda:not(.single) .event time {
				grid-area: time;
			}
			:global(.calendar-screen.landscape) .agenda:not(.single) .event :global(svg) {
				grid-area: icon;
			}
		}
	}
</style>
