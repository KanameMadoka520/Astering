<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowRight,
		BedDouble,
		LockKeyhole,
		MoonStar,
		Pencil,
		Plus,
		RefreshCw,
		Sun,
		Sunset,
		Trash2,
	} from '@lucide/svelte'
	import { onDestroy } from 'svelte'
	import { addCalendarDays, calendarDateLabel } from '../calendar/calendar'
	import Modal from '../drive/Modal.svelte'
	import { sleepPage, removeSleep } from './api'
	import { destination } from './model'
	import { duration, sleepLabel, sleepKinds, sleepTrend, sleepIssue } from './sleep'
	import SleepEditor from './SleepEditor.svelte'
	import type { Journal, SleepItem } from './types'

	let { journal, day }: { journal: Journal; day: string } = $props()
	let zh = $derived(journal.lang === 'zh-CN')
	let period = $state<7 | 30>(7)
	// Both periods share one bounded query. Only the selected wake date has individual records.
	const page = createQuery(() => sleepPage(journal.session, { start: addCalendarDays(day, -29), end: day }))
	let data = $derived(page.isError ? undefined : page.data)
	let current = $derived(data?.days.find((d) => d.day === day))
	let trend = $derived(sleepTrend(data?.days ?? [], day, period))
	let editor = $state.raw<{ item?: SleepItem }>()
	let deleting = $state.raw<SleepItem>()
	let busy = $state(false),
		error = $state('')
	let alive = true
	const icons = { night: MoonStar, nap: Sun, other: Sunset }
	let stale = $derived(
		!!deleting &&
			!data?.items.some((item) => item.id === deleting?.id && item.revision === deleting?.revision),
	)
	let route = $derived(journal.nav.url)
	$effect(() => {
		// Midnight can change today's date without a navigation. Keep an open draft in that case.
		void route
		editor = deleting = undefined
	})
	$effect(() => journal.nav.guard(() => !busy))
	onDestroy(() => (alive = false))

	function go(date: string) {
		if (date !== day) journal.nav.go(destination('sleep', date))
	}
	function saved(date: string) {
		const edit = !!editor?.item
		editor = undefined
		journal.refresh()
		go(date)
		journal.notice(
			edit ? (zh ? '睡眠记录已更新' : 'Sleep log updated') : zh ? '睡眠记录已保存' : 'Sleep logged',
		)
	}
	async function erase() {
		if (!deleting || busy || stale) return
		const target = deleting
		const { session, nav, refresh, notice } = journal
		const here = nav.url
		const current = () =>
			alive &&
			target === deleting &&
			session === journal.session &&
			!session.signal.aborted &&
			nav.url === here
		busy = true
		error = ''
		try {
			await removeSleep(session, target.id, target.revision)
			if (!current()) return
			deleting = undefined
			refresh()
			notice(zh ? '睡眠记录已删除' : 'Sleep log deleted')
		} catch (e) {
			if (!current()) return
			error = sleepIssue(e, zh)
			refresh()
		} finally {
			busy = false
		}
	}
	function pointLabel(point: (typeof trend.series)[number]) {
		return [
			point.day,
			point.minutes ? duration(point.minutes, zh) : zh ? '未记录' : 'Not logged',
			...sleepKinds
				.filter((kind) => point[kind])
				.map((kind) => sleepLabel(kind, zh) + ' ' + duration(point[kind], zh)),
		].join(' · ')
	}
	function showLatest(node: HTMLElement) {
		const resize = new ResizeObserver(() => (node.scrollLeft = node.scrollWidth))
		resize.observe(node)
		return () => resize.disconnect()
	}
</script>

{#snippet span(item: SleepItem)}
	<div class="range">
		<time datetime={item.start_local}>
			{#if item.start_local.slice(0, 10) !== item.local_day}
				<small>
					{calendarDateLabel(item.start_local.slice(0, 10), journal.lang, { month: 'short', day: 'numeric' })}
				</small>
			{/if}
			{item.start_local.slice(11)}
		</time>
		<ArrowRight size={15} />
		<time datetime={item.end_local}>{item.end_local.slice(11)}</time>
		<b>{duration(item.duration_minutes, zh)}</b>
	</div>
{/snippet}

<section class="sleep">
	{#if page.isError}
		<div class="wj-feedback error" role="alert">
			{sleepIssue(page.error, zh)}
			<button class="wj-btn" onclick={journal.refresh}><RefreshCw size={15} />{zh ? '重试' : 'Retry'}</button>
		</div>
	{:else if !data}
		<div class="wj-placeholder" role="status">{zh ? '正在读取睡眠记录…' : 'Loading sleep logs…'}</div>
	{:else}
		<div class="overview">
			<section class="wj-meter totals">
				<div class="wj-row">
					<h2><BedDouble size={18} />{zh ? '睡眠时长' : 'Sleep duration'}</h2>
					<small><LockKeyhole size={13} />{zh ? '仅自己可见' : 'Only me'}</small>
				</div>
				<div class="total">
					<div>
						<strong>{current ? duration(current.duration_minutes, zh) : '—'}</strong>
						<p>
							{#if current}
								{zh
									? `共 ${current.count} 段`
									: current.count === 1
										? '1 sleep period'
										: `${current.count} sleep periods`}
								{#if current.quality !== null}
									· {zh ? '平均质量' : 'Avg. quality'} {Number(current.quality.toFixed(1))}/5{/if}
							{:else}
								{zh ? '这一天还没有睡眠记录' : 'No sleep logged for this day'}
							{/if}
						</p>
					</div>
					<div class="moon" aria-hidden="true"><MoonStar size={47} strokeWidth={1.4} /></div>
				</div>
				<div class="wj-row breakdown">
					{#each sleepKinds as kind}
						{const minutes = $derived(trend.series.at(-1)?.[kind])}
						{#if minutes}
							<span><i class={kind}></i>{sleepLabel(kind, zh)} {duration(minutes, zh)}</span>
						{/if}
					{/each}
				</div>
				<button class="wj-btn solid" data-log-sleep onclick={() => (editor = {})}>
					<Plus size={17} />{zh ? '记睡眠' : 'Log sleep'}
				</button>
			</section>
			<section class="wj-card history">
				<div class="wj-row heading">
					<h2>{zh ? '睡眠趋势' : 'Sleep trend'}</h2>
					<div class="wj-row wj-filters">
						{#each [7, 30] as days}
							<button
								class="wj-chip"
								aria-pressed={days === period}
								data-sleep-period={days}
								onclick={() => (period = days === 7 ? 7 : 30)}
							>
								{zh ? `近 ${days} 天` : `${days} days`}
							</button>
						{/each}
					</div>
				</div>
				<div class="wj-row caption">
					{#if trend.average !== null}
						<b>{zh ? '日均' : 'Daily avg.'} {duration(trend.average, zh)}</b>
						<small>
							{zh
								? `仅统计有记录的 ${trend.logged} 天`
								: trend.logged === 1
									? 'Based on 1 logged day'
									: `Based on ${trend.logged} logged days`}
						</small>
					{:else}<small>{zh ? '这段时间暂无睡眠记录' : 'No sleep logged in this period'}</small>{/if}
				</div>
				<div class="chart">
					<div class="axis" aria-hidden="true">
						<span>{trend.ceiling / 60}h</span><span>{trend.ceiling / 120}h</span><span>0</span>
					</div>
					{#key period}
						<div class="plot" {@attach showLatest}>
							{#each trend.series as point, index (point.day)}
								{const text = $derived(pointLabel(point))}
								<button
									class="column"
									aria-label={text}
									title={text}
									aria-current={point.day === day ? 'date' : undefined}
									disabled={point.day < '1900-01-01'}
									onclick={() => go(point.day)}
								>
									<span class="bar" aria-hidden="true">
										{#each sleepKinds as kind}
											{#if point[kind]}<i
													class={kind}
													style:height={(point[kind] * 100) / trend.ceiling + '%'}
												></i>{/if}
										{/each}
										{#if !point.minutes}<span class="missing">–</span>{/if}
									</span>
									<span class="tick">
										{#if period === 7 || index % 5 === 0 || point.day === day}
											{Number(point.day.slice(8))}
										{/if}
									</span>
								</button>
							{/each}
						</div>
					{/key}
				</div>
				<div class="wj-row legend">
					{#each sleepKinds as kind}<span><i class={kind}></i>{sleepLabel(kind, zh)}</span>{/each}
					<small>{trend.series[0].day.slice(5)} – {day.slice(5)}</small>
				</div>
			</section>
		</div>
		<section class="wj-feed">
			<div class="wj-row heading">
				<h2>{zh ? '当天睡眠' : 'Sleep logs'}</h2>
				<small>{zh ? '按醒来的日期归档' : 'Grouped by wake date'}</small>
			</div>
			{#each data.items as item (item.id)}
				{const Icon = $derived(icons[item.kind])}
				<article class="wj-record" data-sleep-entry={item.id}>
					<div class="wj-entry-head">
						<div class="wj-row">
							<h3><Icon size={16} />{sleepLabel(item.kind, zh)}</h3>
							{#if item.quality !== null}
								<small>{zh ? '质量' : 'Quality'} {item.quality}/5</small>
							{/if}
						</div>
						<div class="wj-actions">
							<button
								class="wj-icon"
								aria-label={zh ? '编辑睡眠记录' : 'Edit sleep log'}
								data-edit-sleep
								onclick={() => (editor = { item })}
							>
								<Pencil size={16} />
							</button>
							<button
								class="wj-icon"
								aria-label={zh ? '删除睡眠记录' : 'Delete sleep log'}
								data-delete-sleep
								onclick={() => {
									error = ''
									deleting = item
								}}
							>
								<Trash2 size={16} />
							</button>
						</div>
					</div>
					{@render span(item)}
					{#if item.timezone !== journal.settings.timezone}<small>{item.timezone}</small>{/if}
					{#if item.description}<p class="note">{item.description}</p>{/if}
				</article>
			{:else}
				<div class="wj-empty">
					<BedDouble size={26} />
					<div>
						<h3>{zh ? '还没有记录' : 'No sleep logs yet'}</h3>
						<p>
							{zh
								? '记下入睡和醒来时间，跨夜睡眠只需记一次。'
								: 'Enter both times in one log, even when you sleep past midnight.'}
						</p>
					</div>
				</div>
			{/each}
		</section>
	{/if}

	{#if editor}
		<SleepEditor {journal} {day} entry={editor.item} {saved} close={() => (editor = undefined)} />
	{/if}
	{#if deleting}
		<Modal
			title={zh ? '删除睡眠记录' : 'Delete sleep log'}
			lang={journal.lang}
			kicker={deleting.local_day}
			close={() => (deleting = undefined)}
			locked={busy}
		>
			<div class="wj-form">
				{@render span(deleting)}
				{#if stale}
					<p class="wj-feedback error" role="alert">
						{zh
							? '记录已变化，关闭后请核对最新内容。'
							: 'This log changed. Close and check the latest version.'}
					</p>
				{:else}
					<p>
						{zh
							? '删除这段睡眠记录？删除后无法撤销。'
							: 'Permanently delete this sleep log? This cannot be undone.'}
					</p>
					{#if error}<p class="wj-feedback error" role="alert">{error}</p>{/if}
				{/if}
			</div>
			{#snippet footer()}
				<button class="wj-btn" disabled={busy} onclick={() => (deleting = undefined)}>
					{zh ? '取消' : 'Cancel'}
				</button>
				<button class="wj-btn danger" disabled={busy || stale} data-confirm-sleep-delete onclick={erase}>
					{#if busy}<RefreshCw size={15} class="wj-spin" />{zh ? '正在删除…' : 'Deleting…'}
					{:else}<Trash2 size={15} />{zh ? '确认删除' : 'Delete'}{/if}
				</button>
			{/snippet}
		</Modal>
	{/if}
</section>

<style>
	.sleep {
		--night: light-dark(#50489a, #b6b0ff);
		--nap: light-dark(#a85a16, #ffbd74);
		--other: var(--well-blue);
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--gap);
	}
	.overview {
		display: grid;
		grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.4fr);
		gap: var(--gap);
	}
	.totals {
		--ink-spot: var(--night);
	}
	.totals > .wj-row:first-child,
	.heading,
	.total {
		justify-content: space-between;
	}
	.totals h2,
	h3,
	.totals small,
	.total,
	.legend span,
	.breakdown span,
	.range {
		display: flex;
		align-items: center;
		gap: 0.42rem;
	}
	.totals h2,
	h3 {
		color: var(--night);
	}
	.total strong {
		font: 760 clamp(1.7rem, 3.6cqi, 2.8rem)/1.25 var(--display);
		letter-spacing: -0.035em;
	}
	.total p,
	small,
	.legend,
	.breakdown {
		color: var(--muted);
		font-size: 0.8rem;
	}
	.moon {
		border: 1px solid color-mix(in srgb, currentColor 32%, transparent);
		outline: 1px dashed color-mix(in srgb, currentColor 24%, transparent);
		outline-offset: 6px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		color: var(--night);
		background: color-mix(in srgb, var(--night) 9%, transparent);
		width: clamp(58px, 8cqi, 84px);
		aspect-ratio: 1;
		margin-right: 10px;
		flex: none;
	}
	.moon :global(svg) {
		width: 62%;
	}
	.breakdown:empty {
		display: none;
	}
	.totals .wj-btn {
		min-height: 43px;
	}
	.history {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 10px;
	}
	.caption b {
		color: var(--night);
	}
	.legend small {
		margin-inline-start: auto;
		font-family: var(--mono);
		font-size: 0.72rem;
	}
	.legend i,
	.breakdown i {
		height: 0.57rem;
		width: 0.57rem;
		border-radius: 2px;
	}
	.night {
		background: var(--night);
	}
	.nap {
		background: var(--nap);
	}
	.other {
		background: var(--other);
	}
	.chart {
		--height: clamp(92px, 10cqi, 120px);
		display: flex;
		align-items: start;
		gap: 10px;
		padding-top: 6px;
		color: var(--muted);
		font: 440 0.7rem var(--mono);
	}
	.axis {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		text-align: right;
		height: var(--height);
		line-height: 0;
	}
	.plot {
		display: flex;
		flex: 1;
		min-width: 0;
		overflow-x: auto;
		overscroll-behavior-x: contain;
		scrollbar-width: thin;
	}
	.column {
		display: grid;
		grid-template-rows: var(--height) 26px;
		justify-items: center;
		flex: 1 0 25px;
		font: inherit;
		color: inherit;
		cursor: pointer;
		border: 0;
		border-radius: 0;
		padding: 0;
		background: linear-gradient(var(--well-faint) 1px, transparent 1px) left top / 100%
			calc(var(--height) / 2) repeat-y;
	}
	.column:focus-visible {
		outline-offset: -2px;
	}
	.column:is(:hover, :focus-visible, [aria-current]) {
		background-color: color-mix(in srgb, var(--night) 9%, transparent);
		color: var(--night);
		font-weight: 750;
	}
	.bar {
		display: flex;
		flex-direction: column-reverse;
		max-width: 32px;
		width: 64%;
		border-radius: 5px 5px 0 0;
		overflow: hidden;
	}
	.bar i {
		min-height: 1px;
	}
	.tick,
	.missing {
		align-self: center;
	}
	.range {
		flex-wrap: wrap;
		gap: 0.55rem;
	}
	.range time {
		color: var(--ink);
		font: 570 1rem var(--mono);
	}
	.range b {
		color: var(--night);
		border-inline-start: 1px solid var(--line);
		padding-inline-start: 0.65rem;
	}
	.note {
		white-space: pre-wrap;
	}
	.wj-record .wj-icon {
		min-width: 38px;
		min-height: 38px;
	}
	@container wellness (max-width: 49rem) {
		.overview {
			grid-template-columns: minmax(0, 1fr);
		}
		.totals {
			gap: 10px;
		}
		.column {
			flex-basis: 30px;
		}
		.wj-record .wj-icon {
			min-width: 44px;
			min-height: 44px;
		}
	}
	@container wellness (max-width: 25rem) {
		.moon {
			width: 48px;
		}
		.history .wj-chip {
			padding-inline: 8px;
		}
		.range b {
			border-inline-start: 0;
			padding-inline-start: 0;
		}
		.legend small {
			margin-inline-start: 0;
		}
	}
	@media print {
		.plot {
			overflow: visible;
		}
		.column {
			flex-basis: 0;
			print-color-adjust: exact;
		}
	}
</style>
