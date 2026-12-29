<script lang="ts">
	import { untrack, tick } from 'svelte'
	import { Plus, ChevronDown } from '@lucide/svelte'
	import {
		calendarDateLabel,
		calendarTimeLabel,
		calendarHourHeight,
		layoutCalendarTimeline,
		type CalendarDay,
		type CalendarSegment,
	} from './calendar'
	import { calendarLunarLabel } from './calendarDisplay'
	import { eventTime, fullDay, horizontalDayStep, theme, type Display } from './model'
	import { zoned } from '../views/schedule'
	import {
		dayMinutes as duration,
		hourTicks,
		focusMinute,
		initialTimelineScroll,
		trackWidths,
		labelBudget,
		selectionRange,
		timelineColumnOffset,
		timelineInlineOffset,
		zoomScroll,
		type TimelinePositions,
	} from './timeline'
	let {
		display,
		days,
		zoom,
		now,
		at,
		positions,
		focusNow,
		filtered,
		landscape,
		show,
	}: {
		display: Display
		days: CalendarDay[]
		zoom: number
		now: number
		at: string
		positions: TimelinePositions
		focusNow: number
		filtered: boolean
		landscape: boolean
		show: (date: string, group?: CalendarSegment[], trigger?: HTMLButtonElement) => void
	} = $props()
	let zh = $derived(display.lang === 'zh-CN')
	let rtl = $derived(display.rtl)
	let zone = $derived(display.zone),
		lang = $derived(display.lang),
		compact = $derived(display.compact),
		segments = $derived(display.segments)
	let clock = $derived(zoned(zone))
	let px = $derived(calendarHourHeight(zoom) / 60)
	let scroller = $state<HTMLElement>()
	let width = $state(0),
		headHeight = $state(0)
	let rem = $state(16)
	let { gutter, col, columns } = $derived(trackWidths(width, days.length, compact, rem || 16))
	let visibleTrack = $derived(Math.max(0, width - gutter))
	let selecting = $state(false)
	let length = $derived(days.length ? Math.max(...days.map(duration)) : 1440)
	let ticks = $derived(days.map((day) => hourTicks(day, zone, lang)))
	let lunar = $derived(display.lunar)
	let singleShift = $derived(days.length === 1 && length !== 1440)
	let localScales = $derived(days.length > 1 && days.some((day) => duration(day) !== 1440))
	let positionKey = $derived([zone, days[0]?.date, days.length].join('/'))
	let step = $derived(px * 60 < 1.15 * rem ? 120 : 60)
	// The parent reads zoom from the current URL. Selecting a sibling date
	// also replaces that URL. Invalidate placement only for a scale change.
	let dense = $derived(zoom < 75 || (width >= 820 && compact))
	// A zero-width mount has no usable lane budget. Wait for the first
	// viewport measurement instead of building a narrow layout and immediately
	// discarding every column, slot and overlap group.
	let measured = $derived(width > 0)
	let data = $derived(
		(measured ? days : []).map((day, index) => {
			const list = segments.get(day.date) ?? []
			const minutes = duration(day)
			const holiday = list.filter((e) => e.kind === 'all_day')
			const budget = labelBudget(
				col / columns,
				rem,
				minutes !== 1440,
				dense,
				list.some((event) => event.kind === 'range'),
			)
			const layout = layoutCalendarTimeline(list, budget.min / px, columns)
			const slots = ticks[index]
			return { day, holiday, minutes, layout, slots, budget, count: list.length }
		}),
	)
	let haveAllDay = $derived(data.some((c) => c.holiday.length))
	let expandAllDay = $state(false)
	let nowAt = $derived(now)
	let currentTime = $derived.by(() => {
		if (days.length !== 1 && display.selected !== display.today) return
		const active = days.find((day) => day.date === display.today)
		if (!active) return
		const minute = (now - Date.parse(active.start_at)) / 60000
		if (minute < 0 || minute >= duration(active)) return
		return { minute, clock: calendarTimeLabel(new Date(now), zone, lang) }
	})
	// Use the very same elapsed minute for the location, label and guide.
	// A civil time can be missing or repeated on an offset transition.
	let requested = $derived(at ? display.selected + 'T' + at : '')
	let waypoint = $derived.by(() => {
		if (!requested) return
		const day = days.find((d) => d.date === display.selected)
		if (!day) return
		const minute = focusMinute(day, requested, zone)
		if (minute === undefined) return
		const stamp = new Date(Date.parse(day.start_at) + minute * 60000)
		return {
			minute,
			stamp: stamp.toISOString(),
			spoken: calendarTimeLabel(stamp, zone, lang, false, duration(day) !== 1440),
		}
	})
	function nearMarker(minute: number, mark?: { minute: number }) {
		return !!mark && Math.abs((minute - mark.minute) * px) < rem * 1.65
	}
	function markerTop(minute: number) {
		return 'clamp(0px,' + (minute * px - 0.58 * rem) + 'px,100% - 1.16rem)'
	}
	let drag = $state.raw<{ day: CalendarDay; top: number; end: number; id: number }>()
	let tap: { button: EventTarget; day: CalendarDay; from: number; to: number } | undefined
	let selectedRange = $derived(drag ? selectionRange(drag.top, drag.end, duration(drag.day)) : undefined)
	let cursor = $state({ date: '', hour: 8 })
	let keyboardDay = $derived(days.some((d) => d.date === cursor.date) ? cursor.date : display.selected)
	function cancel() {
		drag = undefined
		tap = undefined
		selecting = false
	}
	function escape(e: KeyboardEvent) {
		if (e.key === 'Escape' && (drag || selecting)) {
			e.preventDefault()
			cancel()
		}
	}
	let stamp = ''
	let previousPx = 0
	let activeWindow = ''
	let generation = 0
	const stampTime = (day: CalendarDay, t: number) => new Date(Date.parse(day.start_at) + t * 60000)
	const label = (day: CalendarDay, t: number, offset = false) =>
		calendarTimeLabel(stampTime(day, t), display.zone, display.lang, false, offset)
	function request(day: CalendarDay, start: number, end: number) {
		const toWall = (v: number) => clock.local(stampTime(day, v).toISOString()).slice(0, 16)
		display.create({ date: day.date, start: toWall(start), end: toWall(Math.min(duration(day), end)) })
	}
	function position(e: PointerEvent, day: CalendarDay) {
		const base = (e.currentTarget as HTMLElement).closest('.axis')!
		const y = e.clientY - base.getBoundingClientRect().top
		return Math.max(0, Math.min(duration(day) - 15, Math.floor(y / px / 15) * 15))
	}
	function begin(e: PointerEvent, day: CalendarDay) {
		if (e.button !== 0 || !e.isPrimary) return
		tap = undefined
		const top = position(e, day)
		;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
		drag = { day, top, end: top, id: e.pointerId }
	}
	function move(e: PointerEvent) {
		if (!drag || drag.id !== e.pointerId) return
		const next = position(e, drag.day)
		if (next !== drag.end) drag = { ...drag, end: next }
	}
	function finish(e: PointerEvent) {
		if (!drag || drag.id !== e.pointerId) return
		const { day, top } = drag
		const end = position(e, day)
		const touchRange = selecting || top !== end
		drag = undefined
		selecting = false
		const range = selectionRange(top, end, duration(day))
		if (e.pointerType !== 'touch') {
			request(day, range.from, range.to)
			return
		}
		const button = e.currentTarget as HTMLButtonElement
		if (!touchRange) {
			// A touch tap's click must land on the slot before the dialog is shown.
			tap = { button, day, ...range }
			return
		}
		// Dragging may finish without a click. Open after the gesture's event dispatch.
		const version = generation
		requestAnimationFrame(() => {
			if (button.isConnected && generation === version) request(day, range.from, range.to)
		})
	}
	function activate(e: MouseEvent, day: CalendarDay, minute: number) {
		const selected = tap
		tap = undefined
		if (!e.detail) request(day, minute, minute + 30)
		else if (selected?.button === e.currentTarget) request(selected.day, selected.from, selected.to)
	}
	function keys(e: KeyboardEvent, d: number, h: number) {
		if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
		e.preventDefault()
		const day = Math.min(data.length - 1, Math.max(0, d + horizontalDayStep(e.key, rtl)))
		const limit = data[day].slots.length - 1
		const hour =
			e.key === 'Home'
				? 0
				: e.key === 'End'
					? limit
					: Math.min(limit, Math.max(0, h + Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')))
		cursor = { date: data[day].day.date, hour }
		scroller?.querySelector<HTMLButtonElement>('[data-cell="' + day + '-' + hour + '"]')?.focus()
	}
	// Preserve the zoom target when the full day temporarily fits. A scroll
	// by the user makes the newly visible time the next zoom target.
	let anchor: number | undefined
	let expectedScroll = 0
	let columnAnchor = 0
	let expectedLeft = 0
	let layoutWidth = 0
	let layoutColumn = 0
	let layoutRTL = false
	function remember(viewport: HTMLElement) {
		if (Math.abs(expectedScroll - viewport.scrollTop) > 1) anchor = undefined
		const inlineOffset = timelineInlineOffset(
			viewport.scrollLeft,
			viewport.scrollWidth - viewport.clientWidth,
			rtl,
		)
		// A resize can clamp the scroll offset before the new grid fits.
		// Keep the previously visible date when that wider grid is temporary.
		if (
			viewport.clientWidth === layoutWidth &&
			col === layoutColumn &&
			rtl === layoutRTL &&
			viewport.scrollWidth > layoutWidth &&
			Math.abs(expectedLeft - inlineOffset) > 1
		) {
			expectedLeft = inlineOffset
			columnAnchor = (expectedLeft + Math.max(0, layoutWidth - gutter - col) / 2) / col
		}
		if (activeWindow === positionKey) positions.save(activeWindow, viewport.scrollTop / px, columnAnchor)
	}
	// Keep time stable while zooming. A voice-control ?at= location is applied
	// only once per explicit destination, never after ordinary task refreshes.
	$effect.pre(() => {
		const factor = px,
			viewport = scroller,
			range = days,
			availableWidth = width,
			dayWidth = col,
			rightToLeft = rtl
		const targetStamp = requested,
			destination = waypoint
		if (!viewport || !range.length || !measured) return
		const key = positionKey,
			focus = focusNow
		untrack(() => {
			cancel()
			const selected = range.find((d) => d.date === display.selected)
			const seek = focus !== positions.focusedToday && selected?.date === display.today
			const middle = Math.max(0, viewport.clientHeight - headHeight) / 2
			const center = anchor ?? (viewport.scrollTop + middle) / (previousPx || factor)
			const prev = previousPx
			previousPx = factor
			const locate = seek || (destination && targetStamp !== stamp)
			// A route can change before the dates have finished loading.
			// Consume a location only once it can actually be displayed.
			stamp = destination ? targetStamp : ''
			const first = activeWindow !== key
			const saved = positions.get(key)
			const resized = availableWidth !== layoutWidth || dayWidth !== layoutColumn || rightToLeft !== layoutRTL
			const next =
				locate && selected
					? seek
						? (now - Date.parse(selected.start_at)) / 60000
						: destination?.minute
					: undefined
			const current = range.find((d) => d.date === display.today)
			const version = ++generation
			tick().then(() => {
				if (!viewport.isConnected || version !== generation) return
				activeWindow = key
				if (first || locate) {
					const selectedColumn = selected ? range.indexOf(selected) : 0
					columnAnchor = !locate && saved ? saved.columns : selectedColumn
				}
				if (first || locate || resized) {
					layoutWidth = viewport.clientWidth
					layoutColumn = dayWidth
					layoutRTL = rightToLeft
					const offset = timelineColumnOffset(columnAnchor, dayWidth, layoutWidth, gutter)
					viewport.scrollLeft = rightToLeft ? -offset : offset
					expectedLeft = timelineInlineOffset(
						viewport.scrollLeft,
						viewport.scrollWidth - layoutWidth,
						rightToLeft,
					)
				}
				const available =
					viewport.clientHeight - (viewport.querySelector('.heads')?.clientHeight ?? headHeight)
				if (next !== undefined) {
					if (seek) positions.focusedToday = focus
					anchor = next
					// Prefer a complete hour row at the top if there is still
					// room for the requested time and a short event below it.
					const target = next * factor
					const ideal = target - Math.max(0, available) * 0.3
					const row = Math.round(ideal / (60 * factor)) * 60 * factor
					viewport.scrollTop = Math.max(0, row <= target && target + 50 <= row + available ? row : ideal)
				} else if (first) {
					anchor = undefined
					if (saved) viewport.scrollTop = saved.minutes * factor
					else {
						const minutes = current ? (now - Date.parse(current.start_at)) / 60000 - 60 : 8 * 60
						const from = Math.round(expectedLeft / col)
						const count = Math.max(1, Math.round((viewport.clientWidth - gutter) / col))
						viewport.scrollTop = initialTimelineScroll(
							data.slice(from, from + count),
							minutes,
							factor,
							available,
							length,
						)
					}
				} else if (prev && prev !== factor) {
					anchor = center
					viewport.scrollTop = zoomScroll(center, factor, middle * 2, rem)
				}
				expectedScroll = viewport.scrollTop
				// A target near midnight can already be visible at scrollTop 0.
				// In that case the browser will never dispatch a scroll event.
				remember(viewport)
			})
		})
	})
</script>

<svelte:window onkeydown={escape} onblur={cancel} />
<span class="measure" bind:offsetHeight={rem} aria-hidden="true"></span>
<div
	class={['viewport', { selecting, narrow: col < 110, shaded: zoom >= 85, detailed: zoom >= 170 }]}
	data-voice-scroll="timeline"
	bind:this={scroller}
	bind:clientWidth={width}
	onscroll={(e) => remember(e.currentTarget)}
>
	<div
		class="grid"
		style:--col={col + 'px'}
		style:--count={days.length}
		style:--gutter={gutter + 'px'}
		style:--visible-track={visibleTrack + 'px'}
		style:--head={headHeight + 'px'}
		style:--scale={px * 60 + 'px'}
	>
		<div class="heads" bind:offsetHeight={headHeight}>
			{#if landscape}
				<button
					class="corner toggle"
					aria-expanded={expandAllDay}
					onclick={() => (expandAllDay = !expandAllDay)}
				>
					{zh ? '全天' : 'All day'}<ChevronDown size={14} />
				</button>
			{:else}
				<button
					class="corner range-toggle"
					aria-pressed={selecting}
					title={zh
						? '按住空白处拖动选择时段，按 Esc 取消'
						: 'Drag on an empty slot to select a range. Esc cancels.'}
					aria-label={zh ? '拖动选择时段' : 'Drag to select a range'}
					onclick={() => {
						selecting = !selecting
						drag = undefined
					}}
				>
					<span>{selecting ? (zh ? '取消' : 'Cancel') : zh ? '选时段' : 'Select'}</span>
					<small class="digits">{Math.round(zoom)}%</small>
				</button>
			{/if}
			{#each data as { day, holiday, count } (day.date)}
				<button
					class={[
						'heading',
						{
							today: day.date === display.today,
							current: day.date === display.selected,
							flagged: landscape && !expandAllDay && holiday.length > 0,
						},
					]}
					aria-label={fullDay(day.date, lang) +
						(landscape && !expandAllDay && holiday.length
							? ' · ' + (zh ? '全天 ' : 'All day ') + holiday.length
							: '')}
					aria-pressed={day.date === display.selected}
					onclick={() => display.choose(day.date)}
					ondblclick={(e) => show(day.date, undefined, e.currentTarget)}
				>
					<b>{Number(day.date.slice(8))}</b>
					<span>{calendarDateLabel(day.date, lang, { weekday: 'short' })}</span>
					{#if lunar && col > rem * 9.5}<small>{calendarLunarLabel(day.date, lang)}</small>{/if}
					{#if count && col > rem * 7.5}<em class="digits">{count}</em>{/if}
				</button>
			{/each}
			{#if !landscape || expandAllDay}
				<div class="corner all">{zh ? '全天' : 'All day'}</div>
				{#each data as { day, holiday } (day.date)}
					<div class={['all-day', { filled: haveAllDay }]}>
						{#if holiday.length}
							{const first = $derived(holiday[0])}
							<button
								class={['pill', { before: first.continuesBefore, after: first.continuesAfter }]}
								style:--swatch={theme(first.item)}
								onclick={(event) => display.inspect(first.taskId, event.currentTarget)}
								title={first.item.title}
							>
								<span>{first.item.title}</span>
							</button>
							{#if holiday.length > 1}<button
									class="others"
									onclick={(e) => show(day.date, undefined, e.currentTarget)}
								>
									+{holiday.length - 1}
								</button>{/if}
						{/if}
						<button
							class="add"
							aria-label={(zh ? '新建全天安排' : 'Add all-day event') + ' · ' + day.date}
							onclick={() => display.create({ date: day.date, allDay: true })}
						>
							<Plus size={14} />
						</button>
					</div>
				{/each}
			{/if}
		</div>
		<div class="tracks" style:height={length * px + 'px'}>
			<div class="hours">
				{#if !localScales}
					{#each Array.from({ length: Math.ceil(length / step) }, (_, i) => i * step) as minute}
						<span
							class="digits"
							aria-hidden="true"
							hidden={nearMarker(minute, currentTime) || nearMarker(minute, waypoint)}
							style:top={minute * px + 'px'}
						>
							{#if singleShift}
								{const hour = $derived(ticks[0][minute / 60])}
								{hour.time}{#if px * 60 >= 2 * rem}<small>{hour.offset}</small>{/if}
							{:else}{String(Math.floor(minute / 60)).padStart(2, '0')}:00{/if}
						</span>
					{/each}
				{/if}
				{#if waypoint}
					<time
						class="clock digits destination"
						data-voice-time
						datetime={waypoint.stamp}
						aria-label={(zh ? '定位时间 ' : 'Selected time ') + waypoint.spoken}
						title={waypoint.spoken}
						style:top={markerTop(waypoint.minute)}
					>
						{at}
					</time>
				{/if}
				{#if currentTime && !nearMarker(currentTime.minute, waypoint)}
					<time class="clock digits" aria-hidden="true" style:top={markerTop(currentTime.minute)}>
						{currentTime.clock}
					</time>
				{/if}
			</div>
			{#each data as { day, minutes, layout, slots, budget }, d (day.date)}
				{const line = $derived((nowAt - Date.parse(day.start_at)) / 60000)}
				{const shift = $derived(minutes !== 1440)}
				<div
					class={[
						'axis',
						{ today: day.date === display.today, chosen: day.date === display.selected, shift },
					]}
					data-timeline-date={day.date}
					style:height={minutes * px + 'px'}
				>
					{#each slots as { minute, spoken }, h}
						<button
							class="slot"
							data-cell={d + '-' + h}
							aria-label={(zh ? '新建安排' : 'Schedule') + ' · ' + day.date + ' ' + spoken}
							style:top={minute * px + 'px'}
							style:height={Math.min(60, minutes - minute) * px + 'px'}
							tabindex={keyboardDay === day.date && Math.min(cursor.hour, slots.length - 1) === h ? 0 : -1}
							onkeydown={(e) => keys(e, d, h)}
							onpointerdown={(e) => begin(e, day)}
							onpointermove={move}
							onpointerup={finish}
							onpointercancel={() => (drag = undefined)}
							onlostpointercapture={() => (drag = undefined)}
							onclick={(e) => activate(e, day, minute)}
						>
							{#if localScales && minute % step === 0}<small>{spoken}</small>{/if}
						</button>
					{/each}
					{#if waypoint && day.date === display.selected}
						<div class="locator" aria-hidden="true" style:top={waypoint.minute * px + 'px'}></div>
					{/if}
					{#each layout.events as event (event.id)}
						{const desc = $derived(eventTime(event, zone, lang))}
						{const height = $derived(event.visualDurationMinutes * px - 2)}
						{const lane = $derived(col / event.columnCount)}
						{const text = $derived(labelBudget(lane, rem, shift, dense, event.kind === 'range'))}
						{const split = $derived(
							event.kind === 'range' && text.clockLines > 1 ? desc.split('–') : undefined,
						)}
						{const row = $derived(
							(text.row || (lane >= 16 * rem && !shift && event.durationMinutes * px < 32)) &&
								height < rem * 3.2,
						)}
						{const lanes = $derived(Math.floor((height - 6 - rem * text.clockLines) / (1.125 * rem)))}
						{const project = $derived(!filtered && !row && lanes >= 3)}
						{const lines = $derived(Math.max(1, Math.min(lane < 11 * rem ? 5 : 3, lanes - Number(project))))}
						{const wide = $derived(event.columnCount === 1 && col > visibleTrack)}
						{#snippet caption()}
							<b dir="auto">{event.item.title}</b><small dir={event.kind === 'range' ? 'ltr' : undefined}>
								{#if split}<time>{split[0]}–</time><wbr /><time>{split[1]}</time>{:else}{desc}{/if}
							</small>
							{#if project}<span class="project-label">{event.item.project_title}</span>{/if}
						{/snippet}
						<button
							class={[
								'event',
								{
									point: event.kind !== 'range',
									deadline: event.kind === 'due',
									done: event.item.done,
									row,
									wide,
									multi: !row && lines > 1,
									marked: event.durationMinutes > 0 && event.durationMinutes < event.visualDurationMinutes,
								},
							]}
							data-event={event.id}
							title={desc + ' · ' + event.item.title + ' · ' + event.item.project_title}
							aria-label={desc + ' · ' + event.item.title}
							style:--swatch={theme(event.item)}
							style:top={event.visualTopMinutes * px + 'px'}
							style:height={height + 'px'}
							style:--lines={lines}
							style:--tick={(event.topMinutes - event.visualTopMinutes) * px + 'px'}
							style:--mark={Math.max(3, event.durationMinutes * px) + 'px'}
							style:inset-inline-start={'calc(' + (event.column / event.columnCount) * 100 + '% + 2px)'}
							style:width={'calc(' + 100 / event.columnCount + '% - 4px)'}
							onclick={(e) => display.inspect(event.taskId, e.currentTarget)}
						>
							{#if wide}<span class="event-caption">{@render caption()}</span>{:else}{@render caption()}{/if}
						</button>
					{/each}
					{#each layout.overflow as group (group.id)}
						<button
							class={[
								'overflow',
								{
									row: budget.row && group.visualDurationMinutes * px < rem * 2.7,
									wide: group.columnCount === 1 && col > visibleTrack,
								},
							]}
							title={group.segments[0].item.title}
							style:--swatch={theme(group.segments[0].item)}
							aria-label={(zh ? '展开同时段安排' : 'View overlapping events') + ' · ' + group.segments.length}
							style:top={group.visualTopMinutes * px + 'px'}
							style:height={group.visualDurationMinutes * px - 2 + 'px'}
							style:inset-inline-start={'calc(' + (group.column / group.columnCount) * 100 + '% + 2px)'}
							style:width={'calc(' + 100 / group.columnCount + '% - 4px)'}
							onclick={(e) => show(day.date, group.segments, e.currentTarget)}
						>
							<span class="group-label">
								<b dir="auto">{group.segments[0].item.title}</b>
								<small>{group.segments.length}{zh ? ' 项 · 展开' : ' events'}</small>
							</span>
						</button>
					{/each}
					{#if line >= 0 && line < minutes}<div
							class="now"
							style:top={line * px + 'px'}
							aria-hidden="true"
						></div>{/if}
					{#if drag?.day.date === day.date && selectedRange}
						<span
							class="preview"
							style:top={selectedRange.from * px + 'px'}
							style:height={(selectedRange.to - selectedRange.from) * px + 'px'}
						>
							<strong dir="ltr" class={{ above: selectedRange.from > minutes / 2 }}>
								{label(day, selectedRange.from, shift)}–{selectedRange.to === minutes
									? '24:00'
									: label(day, selectedRange.to, shift)}
							</strong>
						</span>
					{/if}
				</div>
			{/each}
		</div>
	</div>
</div>

<style>
	.measure {
		position: absolute;
		width: 0;
		height: 1rem;
		pointer-events: none;
		visibility: hidden;
	}
	.viewport {
		height: 100%;
		overflow: auto;
		position: relative;
		overscroll-behavior: contain;
		isolation: isolate;
		scrollbar-gutter: stable;
		border: 1px solid var(--line);
		background: var(--surface);
	}
	.grid {
		width: 100%;
		min-width: calc(var(--gutter) + var(--count) * var(--col));
		position: relative;
	}
	.tracks,
	.heads {
		display: grid;
		grid-template-columns: var(--gutter) repeat(var(--count), minmax(var(--col), 1fr));
	}
	.heads {
		position: sticky;
		top: 0;
		z-index: 5;
		background: var(--surface);
		box-shadow: 0 1px 0 var(--ink);
	}
	.heading,
	.all-day,
	.axis {
		border-inline-start: 1px solid var(--line);
	}
	.corner,
	.hours {
		position: sticky;
		inset-inline-start: 0;
		z-index: 3;
		border-inline-end: 1px solid var(--line);
		background: var(--paper);
		color: var(--muted);
	}
	.corner {
		display: grid;
		place-items: center;
		font-size: 0.75rem;
	}
	.range-toggle {
		min-height: 44px;
		align-content: center;
		gap: 2px;
		color: var(--blue);
		line-height: 1.15;
		font-weight: 650;
	}
	.range-toggle small {
		font-size: 0.625rem;
		color: var(--muted);
	}
	.range-toggle:hover {
		background: var(--dim);
	}
	.range-toggle[aria-pressed='true'] {
		background: var(--accent);
		color: var(--hot);
	}
	.range-toggle[aria-pressed='true'] small {
		color: inherit;
	}
	.toggle {
		display: flex;
		justify-content: center;
		align-items: center;
		color: var(--blue);
		min-height: 44px;
		font-size: 0.75rem;
	}
	.toggle[aria-expanded='true'] :global(svg) {
		transform: rotate(180deg);
	}
	.flagged::after {
		content: '';
		width: 6px;
		height: 6px;
		background: var(--blue);
		border-radius: 50%;
	}
	.heading {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-height: 44px;
		font-size: 0.775rem;
	}
	.heading em {
		color: var(--blue);
		padding-inline-start: 6px;
		border-inline-start: 1px solid var(--line);
		font-size: 0.65rem;
	}
	.heading b {
		display: grid;
		place-items: center;
		min-width: max(28px, 1.625rem);
		min-height: max(28px, 1.625rem);
		font: 760 1.15rem/1 var(--display);
		font-variant-numeric: tabular-nums;
	}
	.heading small {
		font-size: 0.7rem;
		color: var(--muted);
	}
	.heading.today b {
		background: var(--ink);
		color: var(--surface);
	}
	.heading.current b {
		background: var(--accent);
		color: var(--hot);
	}
	.heading.current {
		box-shadow: inset 0 3px 0 var(--ink);
	}
	.heading:hover {
		background: var(--dim);
	}
	.all-day,
	.all {
		border-top: 1px solid var(--dim);
	}
	.all-day {
		display: flex;
		gap: 2px;
		align-items: center;
		padding: 1px 4px;
	}
	.add,
	.others,
	.pill {
		min-height: 30px;
		font-size: 0.75rem;
	}
	.others,
	.add {
		color: var(--blue);
		min-width: 22px;
	}
	.add {
		margin-inline-start: auto;
	}
	.all-day:not(.filled) .add {
		width: 100%;
		color: var(--muted);
	}
	.pill {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-align: start;
		border-inline-start: 3px solid var(--swatch);
		padding-inline: 6px;
		background: color-mix(in srgb, var(--swatch) 15%, var(--surface));
		font-weight: 620;
	}
	.pill.before {
		border-inline-start-style: dashed;
	}
	.pill.after {
		border-inline-end: 3px dashed var(--swatch);
	}
	.hours span {
		position: absolute;
		inset-inline-end: max(5px, 0.25rem);
		margin-top: 3px;
		font-size: 0.64rem;
	}
	.clock {
		position: absolute;
		inset-inline: 0;
		text-align: center;
		background: var(--error);
		color: var(--surface);
		font-size: 0.64rem;
		line-height: 1.16rem;
	}
	.hours small {
		display: block;
		margin-top: 2px;
		text-align: end;
		font: 500 0.65rem var(--font);
		color: var(--blue);
	}
	.destination {
		background: var(--ink);
		color: var(--surface);
		box-shadow: inset 3px 0 var(--accent);
		font-weight: 720;
	}
	.locator {
		pointer-events: none;
		position: absolute;
		inset-inline: 0;
		border-block-start: 1px dashed var(--blue);
	}
	.axis {
		position: relative;
		border-bottom: 1px solid var(--line);
	}
	.axis.chosen:not(:only-of-type) {
		background: color-mix(in srgb, var(--blue) 2%, var(--surface));
	}
	.axis.today {
		background: color-mix(in srgb, var(--blue) 3%, var(--surface));
	}
	.slot,
	.event,
	.overflow,
	.preview,
	.now {
		position: absolute;
		scroll-margin-block-start: calc(var(--head) + 10px);
	}
	.slot {
		inset-inline-start: 0;
		width: 100%;
		text-align: start;
		border-top: 1px solid var(--dim);
		touch-action: pan-x pan-y;
		-webkit-tap-highlight-color: transparent;
		user-select: none;
		outline-offset: -2px;
	}
	.shaded .slot::before,
	.detailed .slot::after {
		content: '';
		position: absolute;
		top: 50%;
		inset-inline: 0;
		border-top: 1px dashed color-mix(in srgb, var(--line) 54%, transparent);
		pointer-events: none;
	}
	.detailed .slot::after {
		top: 25%;
		width: 8px;
		height: 50%;
		border-block: 1px solid var(--line);
	}
	.selecting .slot {
		cursor: crosshair;
		touch-action: none;
		box-shadow: inset 2px 0 var(--blue);
		-webkit-touch-callout: none;
	}
	.slot small {
		position: absolute;
		top: 1px;
		inset-inline-start: 4px;
		color: var(--muted);
		font-size: 0.65rem;
	}
	.slot:focus-visible,
	.add:hover,
	.others:hover {
		background: var(--dim);
	}
	@media (hover: hover) {
		.slot:hover {
			background: color-mix(in srgb, var(--blue) 7%, transparent);
		}
	}
	.event,
	.overflow {
		z-index: 1;
		display: flex;
		flex-direction: column;
		justify-content: flex-start;
		align-items: stretch;
		text-align: left;
		overflow: hidden;
		font-size: 0.8rem;
		line-height: 1.125rem;
		padding: 3px 6px;
		gap: 0;
		transition: box-shadow 0.12s;
	}
	.event {
		background: color-mix(in srgb, var(--swatch) 12%, var(--surface));
		border-inline-start: 3px solid var(--swatch);
		padding-inline-start: max(6px, 0.25rem);
	}
	.event b,
	.event small,
	.project-label {
		display: block;
		flex: none;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		unicode-bidi: isolate;
	}
	.event.marked {
		border-color: transparent;
	}
	.marked::before {
		content: '';
		position: absolute;
		top: clamp(0px, var(--tick), calc(100% - 3px));
		inset-inline-start: 0;
		background: var(--swatch);
		height: var(--mark);
		width: 3px;
	}
	.event.multi b {
		white-space: normal;
		text-wrap: balance;
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: var(--lines);
		line-clamp: var(--lines);
	}
	.event small,
	.project-label {
		line-height: 1rem;
		font-size: 0.745rem;
		font-variant-numeric: tabular-nums;
	}
	.event small {
		white-space: normal;
		overflow-wrap: anywhere;
		font-weight: 530;
	}
	.event small time {
		display: inline-block;
		max-width: 100%;
	}
	.project-label {
		color: var(--muted);
	}
	.event.wide {
		overflow: clip;
	}
	.event-caption {
		position: sticky;
		display: flex;
		flex-direction: column;
	}
	.event-caption,
	.overflow.wide .group-label {
		inset-inline-start: calc(var(--gutter) + 4px);
		inline-size: clamp(0px, calc(var(--visible-track) - 13px - max(6px, 0.25rem)), 100%);
	}
	.event:hover,
	.event:focus-visible,
	.overflow:hover {
		box-shadow: inset 0 0 0 1px var(--ink);
		z-index: 2;
	}
	.event.point {
		border-inline-start-style: dashed;
	}
	.event.deadline {
		border-inline-start-color: var(--error);
	}
	.event.deadline small {
		color: var(--error);
	}
	.event.done b {
		text-decoration: line-through;
	}
	.overflow {
		display: block;
		overflow: clip;
		background:
			repeating-linear-gradient(
				-45deg,
				color-mix(in srgb, var(--blue) 5%, transparent) 0 3px,
				transparent 3px 6px
			),
			var(--paper);
		border: 1px solid var(--line);
		border-inline-start: 3px solid var(--swatch);
		font-size: 0.8rem;
		font-weight: 650;
		color: var(--blue);
	}
	.group-label {
		position: sticky;
		top: calc(var(--head) + 4px);
		display: flex;
		flex-direction: column;
	}
	.overflow b,
	.overflow small {
		display: block;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.overflow b {
		color: var(--ink);
	}
	.overflow small {
		font-size: 0.73rem;
	}
	.event.row,
	.event.row .event-caption,
	.overflow.row .group-label {
		flex-direction: row;
		align-items: center;
		gap: 6px;
	}
	.row b {
		flex: 1;
		min-width: 0;
	}
	.row small {
		flex: none;
	}
	.narrow :is(.event, .overflow) {
		font-size: 0.765rem;
		padding-inline: 3px;
	}
	.narrow :is(.event, .overflow) small {
		font-size: 0.705rem;
	}
	.overflow small {
		font-size: 0.71rem;
		line-height: 1rem;
	}
	.preview {
		pointer-events: none;
		background: color-mix(in srgb, var(--blue) 18%, transparent);
		border-top: 2px solid var(--blue);
		color: var(--blue);
		font-size: 0.75rem;
		inset-inline: 0;
		z-index: 2;
	}
	.preview strong {
		position: absolute;
		top: 0;
		inset-inline-start: 0;
		display: block;
		max-width: 100%;
		overflow-wrap: anywhere;
		font-variant-numeric: tabular-nums;
		padding: 3px;
		background: var(--blue);
		color: var(--surface);
	}
	.preview strong.above {
		top: auto;
		bottom: 0;
	}
	.now {
		inset-inline: 0;
		pointer-events: none;
		height: 2px;
		background: var(--error);
		z-index: 2;
	}
	.now::before {
		content: '';
		position: absolute;
		top: -3px;
		inset-inline-start: -1px;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--error);
	}
	@media (pointer: coarse) {
		.add,
		.others,
		.pill {
			min-height: 42px;
		}
		.add,
		.others {
			min-width: 38px;
		}
		.narrow .all-day {
			padding-inline: 1px;
			gap: 0;
		}
		.narrow .pill {
			padding-inline: 1px;
			border-inline-width: 2px;
			font-size: 0.705rem;
			line-height: 1rem;
		}
		.narrow .pill span {
			display: -webkit-box;
			overflow: hidden;
			max-height: 2rem;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 2;
			line-clamp: 2;
			text-align: center;
			white-space: normal;
			text-wrap: balance;
			overflow-wrap: anywhere;
		}
		.narrow .add,
		.narrow .others {
			min-width: 28px;
		}
	}
	@media (forced-colors: active) {
		.event,
		.overflow,
		.pill {
			outline: 1px solid ButtonText;
			outline-offset: -2px;
		}
		.range-toggle[aria-pressed='true'],
		.heading.current {
			forced-color-adjust: none;
			background: Highlight;
			color: HighlightText;
			text-decoration: underline;
		}
		.heading.current :is(b, small, em),
		.range-toggle[aria-pressed='true'] small {
			color: inherit;
		}
		.heading.current b {
			background: transparent;
		}
		.heading:focus-visible,
		.range-toggle:focus-visible {
			outline: 2px solid CanvasText;
			outline-offset: -3px;
		}
		.heading.current:focus-visible,
		.range-toggle[aria-pressed='true']:focus-visible {
			outline-color: HighlightText;
		}
	}
</style>
