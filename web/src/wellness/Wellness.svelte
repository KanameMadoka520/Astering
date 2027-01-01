<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { onDestroy } from 'svelte'
	import {
		BookOpen,
		MoonStar,
		NotebookPen,
		ChartNoAxesCombined,
		UsersRound,
		Settings2,
		RefreshCw,
		X,
		LockKeyhole,
		Check,
		ChevronLeft,
		ChevronRight,
		CalendarDays,
	} from '@lucide/svelte'
	import { addCalendarDays, addCalendarMonths, calendarDateLabel } from '../calendar/calendar'
	import type { TrendView } from './trends'
	import type { WellnessEntry } from '@sdk/types.gen'
	import { preferences, overview, changed } from './api'
	import { destination, explain, rangeFor, selectedDay, todayIn } from './model'
	import { linkedEntry, mealLocation } from './links'
	import type { Context, Journal, MealKind, Tab } from './types'
	import Daily from './Daily.svelte'
	import Feed from './Feed.svelte'
	import Editor from './Editor.svelte'
	import Trends from './Trends.svelte'
	import Sleep from './Sleep.svelte'
	import Reviews from './Reviews.svelte'
	import Settings from './Settings.svelte'
	import './journal.css'

	let { session, lang, nav }: Context = $props()
	let zh = $derived(lang === 'zh-CN')
	let params = $derived(nav.url.searchParams)
	let tab = $derived.by((): Tab => {
		const selected = params.get('tab')
		return selected === 'sleep' ||
			selected === 'reviews' ||
			selected === 'circle' ||
			selected === 'trends' ||
			selected === 'settings'
			? selected
			: 'day'
	})
	const options = createQuery(() => preferences(session))
	let now = $state(new Date())
	let today = $derived(options.data ? todayIn(options.data.timezone, now) || options.data.today : '')
	let target = $derived(
		mealLocation(nav.url.pathname + nav.url.search) ? linkedEntry(params.get('entry')) : undefined,
	)
	let day = $derived((target ? params.get('day') : undefined) ?? selectedDay(params.get('day'), today))
	let trend = $state<TrendView>('week')
	let page: HTMLDivElement
	let activity = $state<ReturnType<typeof Feed>>()
	$effect(() => {
		void tab
		page.scrollTop = 0
	})
	function step(direction: -1 | 1) {
		const next =
			tab !== 'trends'
				? addCalendarDays(day, direction)
				: trend === 'calendar'
					? addCalendarMonths(day, direction)
					: addCalendarDays(day, direction * (trend === 'week' ? 7 : trend === 'monthDays' ? 30 : 365))
		switchDay(next > today ? today : next < '1900-01-01' ? '1900-01-01' : next, tab, true)
	}
	const totals = createQuery(() =>
		overview(
			session,
			rangeFor(day || '2000-01-03', tab === 'trends'),
			!!day && (tab === 'day' || tab === 'trends'),
		),
	)
	const refresh = () => changed(session)
	let editor = $state<{ kind: MealKind | 'water'; entry?: WellnessEntry }>()
	let text = $state('')
	let hide: ReturnType<typeof setTimeout>
	function notice(message: string) {
		clearTimeout(hide)
		text = message
		hide = setTimeout(() => (text = ''), 4100)
	}
	let journal = $derived.by((): Journal | undefined =>
		options.data ? { session, lang, nav, settings: options.data, refresh, notice } : undefined,
	)
	const tabs = $derived([
		{ tab: 'day', icon: BookOpen, name: zh ? '日常' : 'Journal' },
		{ tab: 'sleep', icon: MoonStar, name: zh ? '睡眠' : 'Sleep' },
		{ tab: 'trends', icon: ChartNoAxesCombined, name: zh ? '趋势' : 'Trends' },
		{ tab: 'reviews', icon: NotebookPen, name: zh ? '复盘' : 'Reviews' },
		{ tab: 'circle', icon: UsersRound, name: zh ? '朋友圈' : 'Circle' },
		{ tab: 'settings', icon: Settings2, name: zh ? '设置' : 'Settings' },
	] as const)
	let shared = $derived(options.data?.people.filter((p) => p.outgoing !== null).length ?? 0)
	const tabDay = $derived(day !== today ? day : undefined)
	function switchDay(date: string, view: Tab = 'day', replace = false) {
		if (date <= today && date >= '1900-01-01')
			nav.go(destination(view, date === today ? undefined : date), replace)
	}
	function navigate(event: MouseEvent, target: string) {
		if (event.metaKey || event.shiftKey || event.ctrlKey || event.altKey || event.button !== 0) return
		event.preventDefault()
		nav.go(target)
	}
	function open(kind: MealKind | 'water', entry?: WellnessEntry) {
		editor = { kind, entry }
	}
	function saved(date: string) {
		const edit = !!editor?.entry
		if (!edit) activity?.reveal(editor?.kind === 'water')
		editor = undefined
		refresh()
		if (tab === 'day' && (date !== day || (target && !edit))) {
			if (target && edit) nav.go(destination('day', date, target), true)
			else switchDay(date)
		}
		notice(edit ? (zh ? '打卡已更新' : 'Entry updated') : zh ? '已记下这次打卡' : 'Entry saved')
	}
	$effect(() => {
		const timer = window.setInterval(() => {
			if (!document.hidden) now = new Date()
		}, 30_000)
		const resume = () => {
			if (!document.hidden) now = new Date()
		}
		document.addEventListener('visibilitychange', resume)
		return () => {
			clearInterval(timer)
			document.removeEventListener('visibilitychange', resume)
		}
	})
	onDestroy(() => clearTimeout(hide))
</script>

<div class={['wj', { 'wj-cn': zh }]} bind:this={page}>
	<div class="wj-page">
		<header class="wj-head">
			<div class="wj-title">
				<div class="wj-stamp" aria-hidden="true">
					<svg viewBox="0 0 42 42" fill="none" stroke="currentColor">
						<circle cx="21" cy="21" r="18" stroke-dasharray="1 3" stroke-width="2.5" />
						<path d="M21 7C19 14 13 16 13 24A8 8 0 0 0 29 24C29 20 24 15 21 7Z" stroke-width="1.7" />
						<path d="M10 24H26M16 28H32M21 18V12M18 15H24" stroke-width="1.6" />
					</svg>
				</div>
				<div>
					<small>ASTERING &nbsp; / &nbsp; DAILY LOG</small>
					<h1>{zh ? '休养生息' : 'Wellness'}</h1>
				</div>
			</div>
			<nav aria-label={zh ? '休养生息栏目' : 'Wellness sections'} class="wj-tabs">
				{#each tabs as item}
					{const href = $derived(destination(item.tab, tabDay))}
					<a
						{href}
						class={{ active: tab === item.tab }}
						aria-current={tab === item.tab ? 'page' : undefined}
						onclick={(e) => navigate(e, href)}
					>
						<item.icon size={17} strokeWidth={1.85} />{item.name}
					</a>
				{/each}
			</nav>
		</header>

		{#if options.isError || (journal && (tab === 'day' || tab === 'trends') && totals.isError)}
			<div class="wj-feedback error" role="alert">
				{explain(options.error || totals.error, zh)}
				<button class="wj-btn" onclick={refresh}><RefreshCw size={15} />{zh ? '刷新' : 'Refresh'}</button>
			</div>
		{/if}
		{#if journal}
			{#if tab === 'day' || tab === 'trends' || tab === 'sleep'}
				<div class="wj-datebar">
					<div class="wj-date">
						<button
							class="wj-icon"
							aria-label={tab !== 'trends'
								? zh
									? '前一天'
									: 'Previous day'
								: zh
									? '上一时段'
									: 'Previous period'}
							disabled={day <= '1900-01-01'}
							onclick={() => step(-1)}
						>
							<ChevronLeft size={18} />
						</button>
						<label class="wj-pick">
							<CalendarDays size={17} />{calendarDateLabel(day, lang, {
								year: 'numeric',
								month: 'short',
								day: 'numeric',
							})}
							<input
								type="date"
								aria-label={zh ? '选择日期' : 'Select date'}
								value={day}
								min="1900-01-01"
								max={today}
								onclick={(e) => {
									try {
										e.currentTarget.showPicker?.()
									} catch {
										/* native date picker */
									}
								}}
								onchange={(e) => switchDay(selectedDay(e.currentTarget.value, today), tab, true)}
							/>
						</label>
						<button
							class="wj-icon"
							aria-label={tab !== 'trends' ? (zh ? '后一天' : 'Next day') : zh ? '下一时段' : 'Next period'}
							disabled={day >= today}
							onclick={() => step(1)}
						>
							<ChevronRight size={18} />
						</button>
						<button
							class={['wj-today', { active: day === today }]}
							onclick={() => switchDay(today, tab, true)}
						>
							{zh ? '今天' : 'Today'}
						</button>
					</div>
					<a
						class="wj-meta"
						href={destination('settings', tabDay)}
						onclick={(e) => navigate(e, destination('settings', tabDay))}
					>
						{#if tab !== 'sleep' && shared}<UsersRound size={14} />{zh
								? `对 ${shared} 人可见`
								: `Shared with ${shared}`}
						{:else}<LockKeyhole size={13} />{zh ? '仅自己可见' : 'Only me'}{/if}
						<span>{journal.settings.timezone}</span>
					</a>
				</div>
				{#if tab === 'sleep'}
					<Sleep {journal} {day} />
				{:else if totals.data}
					{#if tab === 'day'}
						<Daily
							{journal}
							{today}
							{day}
							days={totals.data}
							{open}
							onDrink={() => activity?.reveal(true)}
							select={(date) => switchDay(date, 'day', true)}
						/>
					{:else}
						<Trends
							{zh}
							{today}
							selected={day}
							bind:view={trend}
							days={totals.data}
							waterGoal={journal.settings.preferences.water_goal}
							onopen={(date) => switchDay(date)}
						/>
					{/if}
				{:else if !totals.isError}
					<div class="wj-placeholder" role="status">
						{zh ? '正在读取饮食和饮水统计…' : 'Loading meal and water totals…'}
					</div>
				{/if}
			{/if}
			{#if tab === 'day' || tab === 'circle'}
				{#key target ?? tab}
					<Feed
						bind:this={activity}
						{journal}
						{day}
						{today}
						circle={tab === 'circle'}
						{open}
						{target}
						back={() => switchDay(day > today ? today : day, 'day', true)}
					/>
				{/key}
			{:else if tab === 'reviews'}
				<Reviews {journal} {day} {today} />
			{:else if tab === 'settings'}
				<Settings {journal} />
			{/if}
			{#if editor}
				<Editor
					{journal}
					{day}
					{today}
					kind={editor.kind}
					entry={editor.entry}
					close={() => (editor = undefined)}
					{saved}
				/>
			{/if}
		{:else if !options.isError}
			<div class="wj-placeholder" role="status">
				{zh ? '正在读取个人打卡设置…' : 'Loading journal settings…'}
			</div>
		{/if}
	</div>
	{#if text}<div class="wj-toast" role="status">
			<Check size={18} />{text}<button aria-label={zh ? '关闭' : 'Dismiss'} onclick={() => (text = '')}>
				<X size={15} />
			</button>
		</div>{/if}
</div>
