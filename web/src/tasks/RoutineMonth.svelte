<script lang="ts">
	import { Check } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import { calendarDateLabel } from '../calendar/calendar'
	import { monthGrid } from './due'

	let {
		month,
		today,
		weekStart,
		checked,
		lang,
	}: {
		month: string
		today: string
		weekStart: number
		checked: Set<string>
		lang: Lang
	} = $props()
	const zh = $derived(lang === 'zh-CN')
	const days = $derived(monthGrid(month + '-01', weekStart))
	const weekdays = $derived(
		days.slice(0, 7).map((day) => ({
			short: calendarDateLabel(day, lang, { weekday: 'short' }),
			long: calendarDateLabel(day, lang, { weekday: 'long' }),
		})),
	)
	const weeks = $derived(
		Array.from({ length: 6 }, (_, index) => days.slice(index * 7, index * 7 + 7)).filter((week) =>
			week.some((day) => day.startsWith(month + '-')),
		),
	)
	const monthLabel = $derived(calendarDateLabel(month + '-01', lang, { month: 'long', year: 'numeric' }))
	function describe(day: string) {
		const parts = [calendarDateLabel(day, lang)]
		if (day === today) parts.push(zh ? '今天' : 'today')
		if (checked.has(day)) parts.push(zh ? '已打卡' : 'checked in')
		else if (day > today) parts.push(zh ? '尚未到来' : 'upcoming')
		else parts.push(zh ? '未达标' : 'no completed check-in')
		return parts.join(zh ? '，' : ', ')
	}
</script>

<table>
	<caption class="sr">{zh ? monthLabel + '打卡日历' : 'Check-in calendar for ' + monthLabel}</caption>
	<thead>
		<tr>
			{#each weekdays as weekday (weekday.long)}
				<th scope="col" aria-label={weekday.long}>{weekday.short}</th>
			{/each}
		</tr>
	</thead>
	<tbody>
		{#each weeks as week (week[0])}
			<tr>
				{#each week as day (day)}
					<td>
						{#if day.startsWith(month + '-')}
							<div class={['day', { checked: checked.has(day), future: day > today }]}>
								<time datetime={day} aria-current={day === today ? 'date' : undefined}>
									<span aria-hidden="true">{Number(day.slice(8))}</span>
									<span class="sr">{describe(day)}</span>
								</time>
								{#if checked.has(day)}<Check size={12} aria-hidden="true" />{/if}
							</div>
						{/if}
					</td>
				{/each}
			</tr>
		{/each}
	</tbody>
</table>

<style>
	table {
		table-layout: fixed;
		border-spacing: 3px;
		width: 100%;
		margin-block: 12px;
		font-variant-numeric: tabular-nums;
	}
	th {
		color: var(--muted);
		font-size: 0.75rem;
		font-weight: 500;
	}
	td {
		padding: 0;
	}
	.day {
		min-height: 36px;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 2px;
		border: 1px solid var(--line);
		border-radius: 4px;
		font-size: 0.8rem;
	}
	.checked,
	.day:has([aria-current='date']) {
		color: var(--blue);
	}
	.day:has([aria-current='date']) {
		border-color: var(--blue);
		font-weight: 700;
	}
	.future {
		color: var(--muted);
	}
	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
