<script lang="ts">
	import { openView } from '../core/viewLoader'
	import { ArrowDown, Globe2, Clock3, Layers3, CalendarDays } from '@lucide/svelte'
	import Brand from '../shell/Brand.svelte'
	import Orbit from './Orbit.svelte'
	import Week from './Week.svelte'
	import { during, timetable, type PublicDay } from './timetable'
	import type { Lang } from '../board/types'
	import { display, type Publication } from './model'
	let { page, lang, embedded = false }: { page: Publication; lang: Lang; embedded?: boolean } = $props()
	let date = $derived(display(lang)),
		zh = $derived(lang === 'zh-CN')
	let eventLimit = $state(32),
		freeLimit = $state(32),
		availability = $state(false)

	let selected = $state<number>()
	let days = $derived(timetable(page)),
		current = $derived(days.find((d) => d.start === selected))
	let scheduleAnchor = $derived(
		!embedded && !page.custom_layout && days.length ? 'public-schedule-days' : undefined,
	)
	let events = $derived(during(page.events, current)),
		free = $derived(during(page.free, current))
	let eventRows = $derived(events.slice(0, eventLimit)),
		freeRows = $derived(free.slice(0, freeLimit))
	function choose(day?: PublicDay) {
		selected = day?.start
		eventLimit = 32
		freeLimit = 32
		if (day) {
			if (!day.activities && !day.deadlines && day.hours) availability = true
			else if (!day.hours && (day.activities || day.deadlines)) availability = false
		}
	}
</script>

<article class="publication">
	<div class={['banner', { 'with-jump': !!scheduleAnchor }]}>
		<div class="lead">
			<div class="eyebrow">
				<span class="tape"></span><Globe2 size={15} /><span>{zh ? '个人日程' : 'Personal schedule'}</span>
			</div>
			<svelte:element this={embedded ? 'h3' : 'h1'}>
				{page.title || (zh ? '我的日程' : 'My schedule')}
			</svelte:element>
			<div class="times">
				<Clock3 size={15} /><span>{zh ? '北京时间' : 'Shanghai'} · UTC+8</span><strong>
					{date.day(page.generated_at)} — {date.day(Date.parse(page.until) - 1)}
				</strong>
			</div>
			{#if scheduleAnchor}
				<a class="action schedule-jump" href={'#' + scheduleAnchor}>
					{zh ? '查看日程' : 'Browse schedule'}<ArrowDown size={16} aria-hidden="true" />
				</a>
			{/if}
			{#if page.intro}<p class="intro">{page.intro}</p>{/if}
		</div>
		<div class="orbit"><Orbit /></div>
	</div>
	{#if page.content}
		{#key page.slug + '\0' + page.content}
			{#await openView('showcase/Custom', () => import('./Custom.svelte'))}
				<p role="status">{zh ? '正在排版…' : 'Formatting…'}</p>
			{:then pane}
				<pane.default {lang} {page} custom={!!page.custom_layout} />
			{:catch}
				<p class="issue">{zh ? '未能载入自定义内容。' : 'Custom content unavailable.'}</p>
			{/await}
		{/key}
	{/if}
	{#if !page.custom_layout}
		{#if page.projects.length}
			<div class="names">
				<Layers3 size={16} />{#each page.projects as name}<span>{name}</span>{/each}
			</div>
		{/if}
		{#if days.length}<Week {lang} {days} value={current} onchange={choose} anchor={scheduleAnchor} />{/if}
		<div class="switch">
			<button class="action" aria-pressed={!availability} onclick={() => (availability = false)}>
				{zh ? '日程' : 'Schedule'} · {events.length}
			</button>
			<button class="action" aria-pressed={availability} onclick={() => (availability = true)}>
				{zh ? '可联系' : 'Availability'} · {free.length}
			</button>
		</div>
		<div class={['entries', { availability }]}>
			<section>
				<div class="title">
					<CalendarDays size={20} /><svelte:element this={embedded ? 'h4' : 'h2'}>
						{zh ? '近期日程' : 'Upcoming events'}
					</svelte:element><span class="digits">{events.length}</span>
				</div>
				{#if !eventRows.length}<p>
						{zh ? '这段时间没有公开的日程。' : 'No published events for this period.'}
					</p>{/if}
				<ol>
					{#each eventRows as row}
						<li class={[{ deadline: row.kind === 'deadline' }]}>
							<i aria-hidden="true"></i>
							<div>
								<time datetime={row.start}>{date.text(row)}</time><strong>{row.title}</strong><small>
									{row.project}
								</small>
							</div>
						</li>
					{/each}
				</ol>
				{#if events.length > eventLimit}<button class="action more" onclick={() => (eventLimit += 32)}>
						{zh ? '更多日程' : 'More events'} · {events.length - eventLimit}
					</button>{/if}
			</section>
			<section>
				<div class="title">
					<Clock3 size={20} /><svelte:element this={embedded ? 'h4' : 'h2'}>
						{zh ? '可联系时段' : 'Available hours'}
					</svelte:element><span class="digits">{free.length}</span>
				</div>
				<p>
					{zh
						? '仅根据公开安排计算，联系前请再次确认。'
						: 'Based on public events only. Confirm before making plans.'}
				</p>
				{#if !freeRows.length}<p>{zh ? '暂无公开的空闲时段。' : 'No free time published.'}</p>{/if}
				<ol>
					{#each freeRows as row}
						<li class="free"><i aria-hidden="true"></i><time datetime={row.start}>{date.text(row)}</time></li>
					{/each}
				</ol>
				{#if free.length > freeLimit}<button class="action more" onclick={() => (freeLimit += 32)}>
						{zh ? '更多时段' : 'More hours'} · {free.length - freeLimit}
					</button>{/if}
			</section>
		</div>
	{/if}
	<footer><Brand /><span>{zh ? '生成于' : 'Updated'} {date.stamp(page.generated_at)} · UTC+8</span></footer>
</article>

<style>
	.publication {
		width: 100%;
		container: publication / inline-size;
		color: var(--ink);
		background: var(--surface);
		overflow-wrap: anywhere;
	}
	.banner {
		padding: clamp(16px, 2.4cqi, 34px) clamp(14px, 4cqi, 50px);
		display: grid;
		align-items: center;
		grid-template-columns: minmax(0, 1.9fr) minmax(0, 1fr);
		gap: 10px;
		position: relative;
		isolation: isolate;
		border-top: 4px solid var(--ink);
		border-bottom: 1px solid var(--ink);
		background-image:
			linear-gradient(100deg, var(--surface) 30%, transparent 86%),
			radial-gradient(var(--line) 0.74px, transparent 0.95px);
		background-size:
			auto,
			9px 9px;
	}
	.eyebrow,
	.times,
	.names,
	.title,
	footer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 9px;
	}
	.eyebrow,
	.times {
		font-size: 0.77rem;
		line-height: 1.6;
		font-weight: 600;
	}
	.eyebrow {
		color: var(--blue);
		font-family: var(--mono), var(--font);
	}
	.times {
		margin-top: 16px;
	}
	.times strong {
		display: block;
	}
	.intro {
		margin-top: 13px;
		max-width: 62ch;
	}
	.schedule-jump {
		display: none;
	}
	h1,
	h3 {
		font: 810 clamp(1.95rem, 4.5cqi, 4rem)/1.16 var(--display);
		letter-spacing: -0.04em;
		margin: 20px 0 12px;
		text-wrap: balance;
		line-break: strict;
	}
	p {
		margin: 0;
		line-height: 1.65;
		color: var(--muted);
		font-size: 0.91rem;
		white-space: pre-wrap;
	}
	.names {
		border-bottom: 1px solid var(--line);
		padding: 12px clamp(14px, 4cqi, 50px);
		font-size: 0.8rem;
	}
	.names span {
		padding: 3px 8px;
		background: var(--paper);
	}
	.entries {
		display: grid;
		grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
	}
	section {
		padding: clamp(14px, 2.2cqi, 30px) clamp(14px, 3.8cqi, 42px);
	}
	section + section {
		border-left: 1px solid var(--line);
	}
	section p {
		font-size: 0.84rem;
		margin-block: 12px;
	}
	.title {
		border-bottom: 2px solid var(--ink);
		padding-bottom: 10px;
	}
	.title span {
		margin-left: auto;
		background: var(--accent);
		color: var(--hot);
		font-size: 0.78rem;
		padding: 4px 8px;
	}
	h2,
	h4 {
		font: 750 clamp(1.05rem, 2cqi, 1.4rem)/1.3 var(--display);
		margin: 0;
	}
	ol {
		padding: 0;
		list-style: none;
		margin: 0;
	}
	li {
		display: flex;
		gap: 14px;
		padding-block: 14px;
		border-bottom: 1px solid var(--line);
	}
	li i {
		display: block;
		margin-top: 5px;
		width: 9px;
		height: 9px;
		background: var(--blue);
		flex: none;
	}
	li.deadline i {
		background: var(--warn);
		transform: rotate(45deg);
	}
	li.free i {
		border-radius: 50%;
		background: var(--success);
	}
	time,
	li strong,
	li small {
		display: block;
		font-variant-numeric: tabular-nums;
		line-height: 1.5;
	}
	time,
	li small {
		color: var(--muted);
		font-size: 0.84rem;
	}
	li strong {
		font-size: 1.01rem;
		margin-block: 4px;
	}
	li.free time {
		font-weight: 600;
		color: var(--ink);
	}
	.switch {
		display: none;
	}
	.more {
		color: var(--blue);
		margin-top: 10px;
	}
	footer {
		justify-content: space-between;
		font-size: 0.76rem;
		color: var(--muted);
		padding: 14px clamp(14px, 4cqi, 50px);
		border-top: 1px solid var(--line);
	}
	@container publication (max-width:680px) {
		.switch {
			display: grid;
			grid-template-columns: 1fr 1fr;
			border-bottom: 1px solid var(--line);
		}
		.switch button {
			min-height: 44px;
			font-size: 0.8rem;
		}
		.switch button[aria-pressed='true'] {
			background: var(--ink);
			color: var(--surface);
		}
		.entries {
			display: block;
		}
		.entries:not(.availability) section + section,
		.entries.availability section:first-child {
			display: none;
		}
		.banner {
			display: block;
			padding: 18px;
		}
		.eyebrow {
			padding-right: 70px;
			font-size: 0.7rem;
		}
		.eyebrow .tape {
			min-width: 28px;
		}
		.orbit {
			position: absolute;
			z-index: -1;
			right: 4px;
			top: 3px;
			width: 98px;
		}
		h1,
		h3 {
			font-size: clamp(1.65rem, 6.6cqi, 2.4rem);
			margin-top: 26px;
		}
		.times {
			margin-top: 12px;
			gap: 6px;
		}
		.title {
			border-bottom-width: 1px;
		}
	}
	@container publication (max-width:680px) and (max-width:24rem) {
		.banner.with-jump {
			padding-block: 14px;
		}
		.with-jump h1 {
			margin-top: 16px;
		}
		.schedule-jump {
			display: inline-flex;
			justify-content: space-between;
			min-height: 44px;
			margin-top: 10px;
			color: var(--ink);
			background: var(--paper);
			border: 1px solid var(--ink);
			border-inline-start: 4px solid var(--ink);
		}
		.schedule-jump:hover {
			background: var(--dim);
		}
	}
</style>
