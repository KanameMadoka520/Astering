<script lang="ts">
	import { createInfiniteQuery } from '@tanstack/svelte-query'
	import {
		ChevronDown,
		RefreshCw,
		ArrowUpRight,
		UsersRound,
		Plus,
		CalendarDays,
		BookOpen,
	} from '@lucide/svelte'
	import type { WellnessEntry, WellnessEntriesData } from '@sdk/types.gen'
	import { localize } from '../i18n/messages.svelte'
	import { feed } from './api'
	import { defaultMeal, destination, explain, timeIn } from './model'
	import type { Journal } from './types'
	import Entry from './Entry.svelte'
	let {
		journal,
		circle,
		day,
		today,
		open,
		target,
		back,
	}: {
		journal: Journal
		circle: boolean
		day: string
		today: string
		open: (kind: WellnessEntry['kind'], entry?: WellnessEntry) => void
		target?: number
		back: () => void
	} = $props()
	let zh = $derived(journal.lang === 'zh-CN')
	let people = $derived(journal.settings.people.filter((p) => p.incoming !== null))
	let mutual = $derived(people.filter((p) => p.outgoing !== null))
	let viewer = $state(0),
		specific = $state('')
	let tab = $state<'all' | 'food' | 'water'>('all')
	export function reveal(water: boolean) {
		if (!circle && tab !== 'all' && (tab === 'water') !== water) tab = 'all'
	}
	let filters = $derived.by((): WellnessEntriesData['query'] => {
		const category = tab === 'all' ? undefined : tab
		if (target) return { scope: 'mine', day, entry_id: target }
		if (!circle) return { scope: 'mine', day, category }
		return viewer
			? { scope: 'shared', day: specific || undefined, owner_id: viewer, category }
			: { scope: 'circle', day: specific || undefined, category }
	})
	const posts = createInfiniteQuery(() => feed(journal.session, filters))
	let visible = $derived(
		posts.data?.pages.flatMap((page) =>
			target ? page.items.filter((entry) => entry.id === target && entry.local_day === day) : page.items,
		) ?? [],
	)
	function configure() {
		journal.nav.go(destination('settings', day === today ? undefined : day))
	}
	let revoked = $derived(circle && viewer !== 0 && !people.some((p) => p.id === viewer))
</script>

<section class={['wj-feed', { 'wj-circle': circle }]}>
	{#if circle}
		<div class="wj-circle-intro">
			<div>
				<small>TOGETHER &nbsp; / &nbsp; {String(mutual.length).padStart(2, '0')}</small>
				<h2>{zh ? '一起打卡' : 'Our circle'}</h2>
				<p>
					{zh
						? '这里汇集你和互相开放记录的好友。单向分享的记录可以按人查看。'
						: 'See your entries alongside friends who share both ways. Choose a person to see one-way shares.'}
				</p>
			</div>
			<button class="wj-btn" onclick={configure}>
				<UsersRound size={17} />{zh ? '管理可见范围' : 'Manage sharing'}<ArrowUpRight size={14} />
			</button>
		</div>
		<div class="wj-circle-filter">
			<select aria-label={zh ? '选择查看对象' : 'View entries from'} bind:value={viewer}>
				<option value={0}>{zh ? '我和互相可见的好友' : 'Me and mutual friends'}</option>
				{#each people as person}
					<option value={person.id}>{person.name} · @{person.username}</option>
				{/each}
			</select>
			<div class="wj-filter-day">
				<button class="wj-chip" aria-pressed={!specific} onclick={() => (specific = '')}>
					{zh ? '全部日期' : 'All dates'}
				</button>
				<button class="wj-chip" aria-pressed={specific === today} onclick={() => (specific = today)}>
					{zh ? '今天' : 'Today'}
				</button>
				<label class="wj-pick">
					<CalendarDays size={16} />{specific && specific !== today ? specific : zh ? '选日期' : 'Date'}
					<input
						type="date"
						min="1900-01-01"
						max={today}
						aria-label={zh ? '按日期筛选' : 'Filter date'}
						bind:value={specific}
						onclick={(e) => {
							try {
								e.currentTarget.showPicker?.()
							} catch {
								/* native picker */
							}
						}}
					/>
				</label>
			</div>
		</div>
	{/if}
	<div class="wj-feed-head">
		<div class="wj-row">
			<h2>{circle ? (zh ? '打卡动态' : 'Activity') : zh ? '当天记录' : 'Daily log'}</h2>
			{#if !circle}
				<a
					class="wj-link"
					href="/drive?origin=wellness"
					onclick={(e) => {
						if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
						e.preventDefault()
						journal.nav.go('/drive?origin=wellness')
					}}
				>
					{localize('wellness.mealPhotosInDrive', zh ? '网盘里的餐食照片' : 'Meal photos in Drive')}
					<ArrowUpRight size={14} />
				</a>
			{/if}
			<button
				class="wj-icon"
				aria-label={zh ? '刷新记录' : 'Refresh entries'}
				disabled={posts.isFetching}
				onclick={journal.refresh}
			>
				<RefreshCw size={15} class={posts.isFetching ? 'wj-spin' : ''} />
			</button>
		</div>
		{#if target}
			<button class="wj-btn" onclick={back}>
				{localize('wellness.allDailyEntries', zh ? '查看当天全部记录' : 'View all entries for this day')}
			</button>
		{:else}<div class="wj-row wj-filters">
			<button class="wj-chip" aria-pressed={tab === 'all'} onclick={() => (tab = 'all')}>
				{zh ? '全部' : 'All'}
			</button>
			<button class="wj-chip" aria-pressed={tab === 'food'} onclick={() => (tab = 'food')}>
				{zh ? '餐食' : 'Meals'}
			</button>
			<button class="wj-chip" aria-pressed={tab === 'water'} onclick={() => (tab = 'water')}>
				{zh ? '饮水' : 'Water'}
			</button>
		</div>{/if}
	</div>

	{#if posts.isError || revoked}
		<div class="wj-feedback error" role="alert">
			{revoked ? (zh ? '对方已停用分享。' : 'Sharing has ended.') : explain(posts.error, zh)}
			<button
				class="wj-btn"
				onclick={() => {
					viewer = 0
					journal.refresh()
				}}
			>
				{zh ? '重新读取' : 'Reload'}
			</button>
		</div>
	{:else if posts.isPending}
		<div class="wj-placeholder" role="status">{zh ? '正在读取记录…' : 'Loading entries…'}</div>
	{:else}
		{#if visible.length}
			<div class="wj-timeline">
				{#each visible as entry (entry.id)}
					<Entry {journal} {circle} {entry} linked={entry.id === target} edit={() => open(entry.kind, entry)} />
				{/each}
			</div>
		{:else if target}
			<div class="wj-placeholder" role="status">
				{localize('wellness.entryUnavailable', zh ? '这条餐食记录已不可用。' : 'This meal entry is unavailable.')}
			</div>
		{:else}
			<div class="wj-empty">
				<BookOpen size={27} strokeWidth={1.5} />
				<div>
					<h3>
						{tab !== 'all'
							? zh
								? '当前没有符合筛选的打卡'
								: 'No matching entries'
							: zh
								? '还没有打卡'
								: 'No entries yet'}
					</h3>
					<p>
						{circle
							? zh
								? '这里仅展示主动共享的记录。'
								: 'Only entries shared with you appear here.'
							: zh
								? '记下一餐或一杯水。打卡后可以请阿罗娜分析餐食。'
								: 'Log a meal or a drink. Arona can analyze your meal after you save it.'}
					</p>
				</div>
				{#if circle && !viewer && mutual.length === 0}
					<button class="wj-btn" onclick={configure}>
						<Plus size={16} />{zh ? '添加好友' : 'Add friend'}
					</button>
				{:else if !circle}
					<button
						class="wj-btn"
						onclick={() => open(tab === 'water' ? 'water' : defaultMeal(timeIn(journal.settings.timezone)))}
					>
						<Plus size={16} />{tab === 'water'
							? zh
								? '记录饮水'
								: 'Log water'
							: zh
								? '记录一餐'
								: 'Log meal'}
					</button>
				{/if}
			</div>
		{/if}
		{#if !target && posts.hasNextPage}
			<button class="wj-btn wj-load" disabled={posts.isFetching} onclick={() => posts.fetchNextPage()}>
				<ChevronDown size={16} />{posts.isFetching
					? zh
						? '正在加载…'
						: 'Loading…'
					: zh
						? '更多记录'
						: 'Load more'}
			</button>
		{/if}
	{/if}
</section>
