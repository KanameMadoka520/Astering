<script lang="ts">
	import { ChevronLeft, ChevronRight } from '@lucide/svelte'
	import { type PublicDay } from './timetable'
	import { display, timezone, type Context } from './model'
	let {
		lang,
		days,
		value,
		onchange,
		anchor,
	}: Pick<Context, 'lang'> & {
		days: PublicDay[]
		value?: PublicDay
		onchange: (day?: PublicDay) => void
		anchor?: string
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let date = $derived(display(lang))
	let dayLabel = $derived(
		new Intl.DateTimeFormat(lang, { timeZone: timezone, day: 'numeric', month: 'numeric' }),
	)
	let weekday = $derived(new Intl.DateTimeFormat(lang, { timeZone: timezone, weekday: 'short' }))
	let offset = $state(0),
		last = $derived(Math.floor((days.length - 1) / 7) * 7)
	let page = $derived(Math.min(offset, last)),
		visible = $derived(days.slice(page, page + 7))
	function turn(next: number) {
		offset = next
		if (value) onchange(days[next])
	}
	function label(day: PublicDay) {
		const stamp = date.day(day.start)
		return zh
			? `${stamp}，${day.activities} 项日程，${day.deadlines} 项截止，${day.hours} 段可联系时间`
			: `${stamp}, events: ${day.activities}, deadlines: ${day.deadlines}, available windows: ${day.hours}`
	}
</script>

<section class="calendar" id={anchor} tabindex="-1" aria-label={zh ? '按日查看' : 'Browse by day'}>
	<div class="top">
		<strong>{zh ? '按日查看' : 'Browse by day'}</strong>
		<div class="legend">
			<span>{zh ? '日程' : 'Events'}</span><span>{zh ? '截止' : 'Due'}</span><span>
				{zh ? '可联系' : 'Available'}
			</span>
		</div>
		{#if last > 0}
			<div class="pages">
				<button
					class="icon-key"
					aria-label={zh ? '前七天' : 'Previous seven days'}
					disabled={page === 0}
					onclick={() => turn(page - 7)}
				>
					<ChevronLeft size={17} />
				</button>
				<span class="digits">{Math.floor(page / 7) + 1} / {Math.ceil(days.length / 7)}</span>
				<button
					class="icon-key"
					aria-label={zh ? '后七天' : 'Next seven days'}
					disabled={page === last}
					onclick={() => turn(page + 7)}
				>
					<ChevronRight size={17} />
				</button>
			</div>
		{/if}
	</div>
	<div class="days">
		<button class="all" aria-pressed={!value} onclick={() => onchange()}>{zh ? '全部' : 'All'}</button>
		{#each visible as day}
			<button
				class="tile"
				data-day={day.start}
				aria-label={label(day)}
				title={label(day)}
				aria-pressed={value?.start === day.start}
				onclick={() => onchange(value?.start === day.start ? undefined : day)}
			>
				<span><b>{dayLabel.format(day.start)}</b><small>{weekday.format(day.start)}</small></span>
				<svg viewBox="0 0 96 20" preserveAspectRatio="none" aria-hidden="true">
					<path class="tick" d="M0 0V20 M24 0V20 M48 0V20 M72 0V20 M96 0V20" />
					<path class="axis" d="M0 6H96M0 16H96" />
					<path class="busy" d={day.busyPath || undefined} />
					<path class="window" d={day.freePath || undefined} />
					<path class="due" d={day.duePath || undefined} />
				</svg>
			</button>
		{/each}
	</div>
	<p aria-live="polite">
		<b>
			{value
				? date.day(value.start)
				: date.day(visible[0].start) + ' – ' + date.day(visible[visible.length - 1].start)}
		</b>
		· {zh
			? '色条概览每日 0 至 24 时的分布，准确时间见下方。'
			: 'Bars show the 24-hour day. See the exact times below.'}
	</p>
</section>

<style>
	.calendar {
		padding: 10px clamp(14px, 4cqi, 50px) 15px;
		border-bottom: 1px solid var(--line);
		background: var(--paper);
	}
	.calendar:focus-visible {
		outline-offset: -2px;
	}
	.top,
	.legend,
	.legend span,
	.pages,
	.tile span {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.top {
		gap: 4px 24px;
		min-height: 44px;
	}
	.top strong {
		font: 740 1rem var(--display);
	}
	.legend {
		gap: 8px 14px;
	}
	.legend,
	.tile small,
	p {
		font: 0.77rem/1.45 var(--font);
		color: var(--muted);
	}
	.legend span {
		gap: 5px;
	}
	.legend span::before {
		content: '';
		height: 7px;
		width: 10px;
		background: var(--blue);
	}
	.legend span:nth-child(2)::before {
		background: var(--warn);
		width: 6px;
		transform: rotate(45deg);
		margin-right: 2px;
	}
	.legend span:nth-child(3)::before {
		background: var(--success);
		border-radius: 8px;
	}
	.pages {
		margin-left: auto;
	}
	.pages button {
		width: 44px;
		height: 44px;
	}
	.pages button:disabled {
		opacity: 0.42;
		cursor: default;
	}
	.days {
		display: grid;
		grid-template-columns: repeat(8, minmax(0, 1fr));
		border: 1px solid var(--line);
		gap: 1px;
		background: var(--line);
	}
	.days button {
		display: grid;
		gap: 6px;
		padding: 8px 10px 11px;
		background: var(--surface);
		text-align: left;
		color: var(--ink);
		border: 0;
		min-height: 62px;
		align-content: space-between;
	}
	.days button:focus-visible {
		outline-offset: -3px;
	}
	.days .all {
		font-weight: 680;
		place-content: center;
	}
	.days button[aria-pressed='true'] {
		box-shadow: inset 0 -4px 0 var(--ink);
		background: color-mix(in srgb, var(--accent) 21%, var(--surface));
	}
	.days button:hover {
		box-shadow: inset 0 -4px 0 var(--blue);
	}
	.tile span {
		gap: 0 6px;
		justify-content: space-between;
	}
	.tile b {
		font: 650 0.85rem/1.4 var(--mono);
	}
	svg {
		width: 100%;
		height: 19px;
		display: block;
		fill: none;
		stroke-width: 6;
	}
	.tick {
		stroke: var(--line);
		stroke-width: 1;
	}
	.axis {
		stroke: var(--dim);
	}
	.busy {
		stroke: var(--blue);
	}
	.window {
		stroke: var(--success);
	}
	.due {
		stroke: var(--warn);
		stroke-linecap: round;
		stroke-width: 5;
	}
	p {
		margin: 8px 0 0;
	}
	p b {
		color: var(--ink);
		font-weight: 600;
	}
	@container publication (max-width:780px) {
		.days {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
		.days button {
			padding: 8px;
		}
		.top {
			gap: 0 10px;
			padding-bottom: 5px;
		}
		.legend {
			gap: 8px 12px;
		}
	}
	@container publication (max-width:390px) {
		.days button {
			padding: 7px 5px;
		}
		.tile small,
		.legend,
		p {
			font-size: 0.72rem;
		}
		.tile b {
			font-size: 0.78rem;
		}
		.top strong {
			font-size: 0.9rem;
		}
	}
	@container publication (max-width:680px) and (max-width:24rem) {
		.days {
			grid-template-columns: repeat(auto-fill, minmax(min(100%, max(2.75rem, calc(25% - 1px))), 1fr));
		}
		.tile b {
			font-family: var(--font);
			font-variant-numeric: tabular-nums;
		}
		.tile b,
		.days .all {
			white-space: nowrap;
		}
	}
</style>
