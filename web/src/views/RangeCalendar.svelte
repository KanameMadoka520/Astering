<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { ChevronLeft, ChevronRight } from '@lucide/svelte'
	import { tick } from 'svelte'
	import { monthGrid, otherMonth } from '../tasks/due'
	import { dateShift, isDay } from './schedule'

	let {
		lang,
		weekStart,
		today,
		from,
		to,
		onfrom,
		onto,
	}: {
		lang: 'en' | 'zh-CN'
		weekStart: number
		today: string
		from: string
		to: string
		onfrom: (value: string) => void
		onto: (value: string) => void
	} = $props()
	let grid: HTMLElement
	let end = $state(false)
	let month = $state('')
	let focus = $state('')
	let zh = $derived(lang === 'zh-CN')
	let selected = $derived(end ? to : from)
	let cursor = $derived(month || (isDay(selected) ? selected : today))
	let week = $derived(weekStart >= 0 && weekStart <= 6 ? weekStart : 1)
	let formatter = $derived(new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' }))
	let weekdays = $derived(
		Array.from({ length: 7 }, (_, index) =>
			formatter.format(new Date(Date.UTC(2024, 8, 1 + ((week + index) % 7)))),
		),
	)
	let days = $derived(monthGrid(cursor, week))
	let initial = $derived(days.includes(focus) ? focus : cursor)

	function choose(day: string) {
		if (end) onto(day)
		else {
			onfrom(day)
			end = true
		}
		month = day
		focus = day
	}
	function selectEnd(value: boolean) {
		end = value
		month = ''
		focus = ''
	}
	function page(direction: number) {
		month = otherMonth(cursor, direction)
		focus = month
	}
	async function move(event: KeyboardEvent, day: string) {
		const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
		const target = Object.hasOwn(offsets, event.key)
			? dateShift(day, offsets[event.key])
			: event.key === 'PageUp' || event.key === 'PageDown'
				? otherMonth(day, event.key === 'PageUp' ? -1 : 1)
				: ''
		if (!isDay(target)) return
		event.preventDefault()
		event.stopPropagation()
		month = target
		focus = target
		await tick()
		grid.querySelector<HTMLButtonElement>('[data-day="' + target + '"]')?.focus()
	}
</script>

<section aria-label={zh ? '日期范围日历' : 'Date range calendar'}>
	<div class="dates">
		<button type="button" class="ba-control" aria-pressed={!end} onclick={() => selectEnd(false)}>
			{zh ? '选择开始日期' : 'Choose start date'}
		</button>
		<button type="button" class="ba-control" aria-pressed={end} onclick={() => selectEnd(true)}>
			{zh ? '选择结束日期' : 'Choose end date'}
		</button>
	</div>
	<div class="month">
		<button
			type="button"
			class="ba-control"
			aria-label={localize('input.datepicker.previousMonth', zh ? '上个月' : 'Previous month')}
			aria-disabled={otherMonth(cursor, -1) === cursor}
			onclick={() => page(-1)}
		>
			<ChevronLeft size={17} />
		</button>
		<strong aria-live="polite">{cursor.slice(0, 7)}</strong>
		<button
			type="button"
			class="ba-control"
			aria-label={localize('input.datepicker.nextMonth', zh ? '下个月' : 'Next month')}
			aria-disabled={otherMonth(cursor, 1) === cursor}
			onclick={() => page(1)}
		>
			<ChevronRight size={17} />
		</button>
	</div>
	<div class="days" bind:this={grid}>
		{#each weekdays as name, i (i)}<span class="weekday">{name}</span>{/each}
		{#each days as day (day)}
			<button
				type="button"
				data-day={day}
				class={['day', { other: !day.startsWith(cursor.slice(0, 7)), range: day >= from && day <= to }]}
				aria-label={day}
				aria-current={day === today ? 'date' : undefined}
				aria-pressed={day === from || day === to}
				tabindex={initial === day ? 0 : -1}
				disabled={!isDay(day)}
				onkeydown={(event) => move(event, day)}
				onclick={() => choose(day)}
			>
				{Number(day.slice(-2))}
			</button>
		{/each}
	</div>
</section>

<style>
	section {
		margin-block: 4px;
		max-width: 24rem;
	}
	.dates,
	.month {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-block: 6px;
	}
	.month {
		justify-content: space-between;
	}
	.days {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		gap: 2px;
		text-align: center;
		font-size: 0.875rem;
	}
	.weekday {
		color: var(--muted);
	}
	.day {
		min-height: 34px;
		border: 1px solid var(--line);
		background: var(--surface);
		color: var(--ink);
		cursor: pointer;
	}
	.day.other {
		color: var(--muted);
	}
	.day.range {
		background: var(--dim);
	}
	button[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	button:focus-visible {
		outline: 2px solid var(--blue);
		outline-offset: 1px;
	}
	@media (pointer: coarse) {
		.day,
		.ba-control {
			min-height: 44px;
		}
	}
</style>
