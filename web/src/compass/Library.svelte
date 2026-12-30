<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { createQuery } from '@tanstack/svelte-query'
	import { tick, onDestroy, untrack, onMount } from 'svelte'
	import { cloudValue, saveCloud, seedCloud, watchCloud } from '../core/cloudPreferences'
	import { SvelteSet } from 'svelte/reactivity'
	import type { CompassTopic } from '@sdk/types.gen'
	import {
		Archive,
		List,
		LayoutGrid,
		ChevronLeft,
		ChevronRight,
		Download,
		Images,
		Pin,
		Plus,
		RotateCcw,
		Search,
		SlidersHorizontal,
		Trash2,
		X,
	} from '@lucide/svelte'
	import {
		can,
		kindName,
		pad,
		kinds,
		newURL,
		entryURL,
		library,
		bins,
		orders,
		parse,
		empty,
		denied,
		problem,
		type Book,
		type Entry,
		type Space,
		type Context,
	} from './model'
	import { COMPASS_KINDS, COMPASS_SORTS, COMPASS_STATE_FILTERS } from './constants'
	import { entries, catalog, restoreToLibrary } from './api'
	import { dateTime } from '../notes/model'
	import Signature from './Signature.svelte'
	import { zoneFor } from '../history/dates'
	import Poster from './Poster.svelte'
	import Plates from './Plates.svelte'
	import { identity, compassStorageKey, readCompassStorage, localCompassKey } from './storage'
	import { compassDraftKey, loadCompassDraft } from './drafts'
	import Issue from '../shell/Issue.svelte'
	import Modal from '../drive/Modal.svelte'
	import Article from './Article.svelte'
	import { prepareCompassHtml } from './readerHtml'
	import { keepPosition, previous, takeLens, type LensLocation } from './positions'
	let {
		session,
		lang,
		nav,
		space,
		lostAccess,
	}: Context & { space: Space; lostAccess: (sid: number) => void } = $props()
	let zh = $derived(lang === 'zh-CN')
	const sid = untrack(() => space.id)
	const stamp = $props.id()
	const displayKey = untrack(() => compassStorageKey('shelf', identity(session), sid))
	const draftKey = untrack(() => compassDraftKey(identity(session), sid, 0))
	function readDraft() {
		return !!loadCompassDraft(localCompassKey(session, draftKey), sid, 0)
	}
	let localDraft = $state(untrack(readDraft))
	const shelf = 'compass.shelf.' + sid
	let gallery = $state(
		untrack(() => {
			if (cloudValue(session, shelf) === undefined) {
				const stored = readCompassStorage(localCompassKey(session, displayKey))
				if (stored === 'gallery' || stored === 'lines') seedCloud(session, shelf, stored)
			}
			return cloudValue(session, shelf) !== 'lines'
		}),
	)
	onMount(() => watchCloud(session, shelf, (value) => (gallery = value !== 'lines')))
	function layout(value: boolean) {
		gallery = value
		saveCloud(session, shelf, value ? 'gallery' : 'lines')
	}
	let access = $derived(can(space.max_permission))
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let uri = $derived(nav.url.pathname + nav.url.search + nav.url.hash)
	let book = $derived(parse(nav.url.searchParams))
	let search = $state(untrack(() => book.q))
	let searchWidth = $state(0)
	let searchScope = $derived(zh ? '搜索文字和标题' : 'Title or content')
	let composing = $state(false)
	let view = $state<HTMLElement>(),
		rail = $state<HTMLElement>()
	let modal = $state(false),
		draft = $state<Book>({ ...empty })
	let exporting = $state(false)
	let exportTrigger = $state<HTMLButtonElement>()
	async function closeExport() {
		exporting = false
		await tick()
		if (!blocked && !session.signal.aborted) exportTrigger?.focus({ preventScroll: true })
	}
	let resume = $state.raw(untrack(() => takeLens(session, sid, uri)))
	let atlas = $state(untrack(() => !!resume))
	let guide = $derived(prepareCompassHtml(space.introduction, 'preface', { images: false }))
	const listing = createQuery(() => entries(session, sid, book, !!space.team_id))
	const topics = createQuery(() => ({ ...catalog(session, sid, !!space.team_id), enabled: modal }))
	const lifetime = new AbortController()
	let restoring = $state(0)
	let restoreError = $state('')
	let restored = $state(false)
	let resultsHeading = $state<HTMLHeadingElement>()
	const concealed = new SvelteSet<string>()
	let blocked = $derived(denied(listing.error) || denied(topics.error))
	let previousResults = $state.raw<{
		book: Book
		data: Awaited<ReturnType<ReturnType<typeof entries>['queryFn']>>
	}>()
	let fallback = $derived(
		!blocked && !listing.data && previousResults?.book.state === book.state ? previousResults : undefined,
	)
	let rows = $derived(
		!blocked
			? (listing.data?.rows ?? fallback?.data.rows ?? []).filter(
					(row) => !concealed.has(`${row.id}:${row.revision}`),
				)
			: [],
	)
	let total = $derived(listing.data?.total)
	let pages = $derived(listing.data?.pages || 1)
	let narrowed = $derived(
		!!(book.q || book.category || book.tag || book.kind || book.pinned || book.state !== 'active'),
	)
	let guides = $derived(
		!narrowed && book.page === 1 && !atlas ? (listing.data?.rows ?? []).filter((row) => row.pinned) : [],
	)
	let guideCount = $derived(Math.max(space.pinned_count ?? 0, guides.length))
	let prefetch: ReturnType<typeof setTimeout> | undefined
	let load = $state(false)
	let input = $state('')
	let reading = $derived(book.kind ? kindName(book.kind, zh) : bins[book.state][zh ? 0 : 1])
	const chips = $derived([
		{ key: 'q', value: book.q, name: zh ? '搜索' : 'Search' },
		{ key: 'category', value: book.category, name: zh ? '分类' : 'Category' },
		{ key: 'tag', value: book.tag && '#' + book.tag, name: zh ? '标签' : 'Tag' },
		{ key: 'pinned', value: book.pinned ? (zh ? '仅显示置顶' : 'Pinned only') : '', name: '' },
	] as const)
	$effect(() => {
		if (blocked) previousResults = undefined
		else if (listing.data) previousResults = { book, data: listing.data }
	})
	$effect(() => {
		if (listing.data && !listing.isError && book.page > pages) untrack(() => move({ page: pages }, true))
	})
	$effect(() => {
		const current = uri
		const filter = book.q
		search = filter
		restoreError = ''
		restored = false
		clearTimeout(prefetch)
		input = current
		load = true
	})
	$effect(() => {
		if (!view || !rail || !listing.data || !load) return
		const root = view,
			strip = rail,
			current = input
		const memory = previous(session, sid, current)
		const scroll = memory?.url === current ? memory.position : undefined
		load = false
		tick().then(() => {
			if (uri !== current || !root.isConnected) return
			if (atlas) return
			if (scroll !== undefined) root.scrollTop = scroll
			else if (current.endsWith('#compass-library') || narrowed || book.page > 1)
				root.scrollTop += strip.getBoundingClientRect().top - root.getBoundingClientRect().top
			else root.scrollTop = 0
		})
	})
	$effect(() => {
		if (blocked) untrack(() => lostAccess(sid))
	})
	$effect(() => {
		const field = search.trim()
		if (composing || field === book.q) return
		const timer = setTimeout(() => move({ q: field }, true), 285)
		return () => clearTimeout(timer)
	})
	onDestroy(() => {
		clearTimeout(prefetch)
		lifetime.abort()
	})
	async function restoreRow(row: Entry, trigger: HTMLButtonElement) {
		if (restoring || !listing.isSuccess || listing.fetchStatus === 'paused') return
		const location = uri
		restoring = row.id
		restoreError = ''
		restored = false
		const hadFocus = document.activeElement === trigger
		try {
			await restoreToLibrary(session, row, lifetime.signal)
			if (location !== uri) return
			concealed.add(`${row.id}:${row.revision}`)
			restored = true
		} catch (error) {
			if (lifetime.signal.aborted || session.signal.aborted || location !== uri) return
			if (denied(error)) concealed.add(`${row.id}:${row.revision}`)
			restoreError = problem(error, zh)
			await listing.refetch({ cancelRefetch: false })
		} finally {
			restoring = 0
			await tick()
			if (hadFocus && !trigger.isConnected && document.activeElement === document.body && location === uri)
				resultsHeading?.focus({ preventScroll: true })
		}
	}
	function stash(lens?: LensLocation) {
		if (view) keepPosition(session, sid, uri, view.scrollTop, lens)
	}
	function move(query: Partial<Book>, replace = false) {
		const next = library(sid, { ...book, ...query, page: query.page ?? 1 }, true)
		if (next !== uri) {
			stash()
			nav.go(next, replace)
		}
	}
	function follow(event: MouseEvent, href: string) {
		if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return
		event.preventDefault()
		nav.go(href)
	}
	function open(n: number, lens?: LensLocation) {
		stash(lens)
		nav.go(entryURL(n))
	}
	function searchKey(event: KeyboardEvent) {
		if (event.isComposing || composing) return
		if (event.key === 'Enter') {
			event.preventDefault()
			move({ q: search.trim() }, true)
		} else if (event.key === 'Escape' && search) {
			event.preventDefault()
			search = ''
			move({ q: '' }, true)
		}
	}
	function warm(kind: Book['kind']) {
		clearTimeout(prefetch)
		const connection = (
			navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
		).connection
		if (kind === book.kind || blocked || connection?.saveData || connection?.effectiveType?.includes('2g'))
			return
		prefetch = setTimeout(() => {
			if (!session.signal.aborted)
				void session.cache.prefetchQuery(entries(session, sid, { ...book, kind, page: 1 }))
		}, 115)
	}
	function options() {
		draft = { ...book }
		modal = true
	}
</script>

<svelte:window
	onstorage={(event) => {
		if (event.key === null || event.key.startsWith('tcymc-compass-draft:v1:')) localDraft = readDraft()
	}}
/>

<div class="cs-page" bind:this={view}>
	<div class={['cs-inner', { atlas }]}>
		{#if blocked}
			<p class="issue">{zh ? '空间访问权限已变更，请重新打开。' : 'Access changed. Reopen this space.'}</p>
		{:else}
			<Poster
				{lang}
				{session}
				space={sid}
				title={space.title}
				motto={space.motto}
				theme={space.theme}
				file={space.background_file_id}
				x={space.background_focus_x}
				y={space.background_focus_y}
				scrim={space.background_scrim}
				show={() => {
					resume = undefined
					atlas = !atlas
				}}
				expanded={atlas}
			/>
			{#if atlas}
				{#await openView('compass/StarLens', () => import('./StarLens.svelte'))}<div class="stage">
						{zh ? '正在准备星图仪…' : 'Opening atlas…'}
					</div>
				{:then lens}<lens.default
						{session}
						{lang}
						{space}
						total={listing.data?.total}
						rows={listing.data?.rows ?? []}
						scope={uri}
						{resume}
						unavailable={listing.isError && !listing.data}
						read={(lens) => open(lens.id, lens)}
						selected={book.kind}
						change={(kind) => move({ kind })}
					/>
				{:catch}<p class="issue">
						{zh ? '星图仪加载失败，仍可使用下方的书库。' : 'Atlas unavailable. Use the library below.'}
					</p>{/await}
			{/if}
			{#if space.introduction}
				<details class="preface">
					<summary>{zh ? '序言' : 'Preface'}</summary>
					<div><Article {lang} {session} space={sid} article={guide} /></div>
				</details>
			{:else if access.manage}
				{const href = library(sid) + '/settings'}
				<a class="action frame preface-start" {href} onclick={(event) => follow(event, href)}>
					{zh ? '写序言' : 'Write a preface'}
				</a>
			{/if}
			{#if localDraft && access.write}
				<div class="line draft-note">
					<p>{zh ? '此设备上有一篇尚未保存的新条目。' : 'An unsaved new entry is waiting on this device.'}</p>
					<button class="action frame" onclick={() => nav.go(newURL(sid))}>
						{zh ? '继续写作' : 'Continue writing'}
					</button>
				</div>
			{/if}
			{#if guides.length}
				<section class="guides" aria-label={zh ? '指引' : 'Guiding lights'}>
					<div class="line">
						<h2>{zh ? '指引' : 'Guiding lights'}</h2>
						{#if guideCount > 6}<a
								class="action frame"
								href={library(sid, { ...book, pinned: true }, true)}
								onclick={(event) => {
									if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0)
										return
									event.preventDefault()
									move({ pinned: true })
								}}
							>
								{zh ? `查看全部 ${guideCount} 条指引` : `See all ${guideCount} guiding lights`}
							</a>{/if}
					</div>
					<ul>
						{#each guides.slice(0, 6) as light (light.id)}
							<li>
								<a
									class="feature"
									href={entryURL(light.id)}
									onclick={(event) => {
										if (
											event.metaKey ||
											event.ctrlKey ||
											event.altKey ||
											event.shiftKey ||
											event.button !== 0
										)
											return
										event.preventDefault()
										open(light.id)
									}}
								>
									<span class="digits"><Pin size={14} />{kindName(light.kind, zh)}</span>
									{#if light.quote || light.subtitle || light.excerpt}<span class="excerpt">
											{light.quote || light.subtitle || light.excerpt}
										</span>{/if}
									<strong dir="auto">{light.title}<ChevronRight size={15} /></strong>
								</a>
							</li>
						{/each}
					</ul>
				</section>
			{/if}
			<div
				class="rail"
				id="compass-library"
				bind:this={rail}
				data-voice-reference={!blocked && listing.isSuccess ? '/compass/spaces/' + sid : undefined}
			>
				<div class="kind">
					{#each ['', ...COMPASS_KINDS] as const as kind, i}
						<button
							class={{ here: book.kind === kind }}
							aria-pressed={book.kind === kind}
							onpointerenter={() => warm(kind)}
							onpointerleave={() => clearTimeout(prefetch)}
							onfocus={() => warm(kind)}
							onblur={() => clearTimeout(prefetch)}
							onclick={() => move({ kind })}
						>
							<small class="digits">{pad(i)}</small>{kind ? kindName(kind, zh) : zh ? '全部' : 'All'}
						</button>
					{/each}
				</div>
				<div class="find">
					<label class="query">
						<Search size={16} /><input
							type="search"
							aria-label={zh ? '搜索星图' : 'Search writings'}
							title={searchScope}
							placeholder={searchWidth < 150 ? (zh ? '搜索星图' : 'Find text') : searchScope}
							bind:clientWidth={searchWidth}
							bind:value={search}
							onkeydown={searchKey}
							oncompositionstart={() => (composing = true)}
							oncompositionend={() => (composing = false)}
						/>
					</label>
					<button class="action frame" onclick={options}>
						<SlidersHorizontal size={15} />{localize('filters.title', zh ? '筛选' : 'Filters')}
					</button>
					<button
						class="icon-key"
						bind:this={exportTrigger}
						aria-label={zh ? '导出空间' : 'Export space'}
						aria-haspopup="dialog"
						aria-expanded={exporting}
						onclick={() => (exporting = true)}
					>
						<Download size={17} />
					</button>
				</div>
			</div>
			<div class="results">
				<h2 bind:this={resultsHeading} tabindex="-1">{reading} <span class="digits">{total ?? '…'}</span></h2>
				{#if book.state !== 'active' && book.kind}<span>{bins[book.state][zh ? 0 : 1]}</span>{/if}
				{#if narrowed}<button class="action" onclick={() => move(empty)}>
						<X size={15} />{zh ? '清除' : 'Reset'}
					</button>{/if}
				<div class="grow"></div>
				<div class="layout" role="group" aria-label={zh ? '书库布局' : 'Library layout'}>
					<button
						class="action"
						aria-label={zh ? '图册' : 'Gallery'}
						title={zh ? '图册' : 'Gallery'}
						aria-pressed={gallery}
						onclick={() => layout(true)}
					>
						<LayoutGrid size={16} />
					</button>
					<button
						class="action"
						aria-label={localize('project.list.title', zh ? '列表' : 'List')}
						title={localize('project.list.title', zh ? '列表' : 'List')}
						aria-pressed={!gallery}
						onclick={() => layout(false)}
					>
						<List size={17} />
					</button>
				</div>
				{#if access.write && book.kind}<button class="action" onclick={() => nav.go(newURL(sid, book.kind))}>
						<Plus size={14} />{zh ? '写' : 'Write '}{reading}
					</button>{/if}
			</div>
			{#if chips.some((chip) => chip.value)}
				<ul class="active-filters" aria-label={zh ? '已应用的筛选' : 'Active filters'}>
					{#each chips as { key, name, value } (key)}
						{#if value}<li>
								<button
									class="action frame"
									aria-label={(zh ? '移除筛选：' : 'Remove filter: ') +
										(name ? name + (zh ? '：' : ': ') : '') +
										value}
									onclick={() => move({ [key]: empty[key] })}
								>
									{name ? name + (zh ? '：' : ': ') : ''}{value}<X size={14} />
								</button>
							</li>{/if}
					{/each}
				</ul>
			{/if}
			{#if listing.fetchStatus === 'paused'}
				<p class="library-status" role="status">
					{fallback || listing.data
						? zh
							? '当前离线，正在显示上次读取的结果。'
							: 'Offline. Showing previously loaded results.'
						: zh
							? '当前离线，连接后将读取书库。'
							: 'Offline. The library will load when you reconnect.'}
				</p>
			{:else if listing.isFetching && !listing.data}
				<p class="library-status" role="status">
					{fallback
						? zh
							? '正在加载筛选结果，暂时显示上次读取的条目。'
							: 'Loading the selected category. Showing previous results.'
						: zh
							? '正在读取书库…'
							: 'Loading the library…'}
				</p>
			{:else if listing.isError && (listing.data || fallback)}
				<p class="library-status" role="status">
					{zh
						? '更新失败，正在显示上次读取的结果。'
						: 'Could not refresh. Showing previously loaded results.'}
				</p>
			{/if}
			{#if listing.isError}<Issue {lang} error={listing.error} retry={() => listing.refetch()} />{/if}
			{#if restoreError}<p class="library-status" role="alert">{restoreError}</p>{/if}
			{#if restored}<p class="library-status" role="status">
					{zh ? '已恢复到书库。' : 'Restored to the library.'}
				</p>{/if}
			<div id="compass-results" aria-busy={listing.isFetching}>
				{#if listing.isPending && !fallback && listing.fetchStatus !== 'paused'}
					<div class="stage"><div class="tape"></div></div>
				{:else if rows.length}
					{#if gallery}<Plates {stamp} />{/if}
					<div class={['archive', { gallery }]}>
						{#each rows as row, i (row.id)}
							<div class="entry-row">
								<button
									class="item"
									data-entry={row.id}
									data-theme={row.theme === 'inherit' ? undefined : row.theme}
									onclick={() => open(row.id)}
								>
									{#if gallery}
										<span class="plate" data-print={row.kind} aria-hidden="true">
											<svg viewBox="0 0 300 100" preserveAspectRatio="xMidYMid slice">
												<use href={'#' + stamp + '-' + row.kind} />
											</svg>
										</span>
									{/if}
									<span class="key">
										<b class="digits">{pad(((fallback?.book.page ?? book.page) - 1) * 24 + i + 1)}</b><span>
											{kindName(row.kind, zh)}
										</span>
										{#if row.pinned}<Pin size={15} />{:else if row.state === 'archived'}<Archive
												size={15}
											/>{:else if row.state === 'trashed'}<Trash2 size={15} />{/if}
									</span>
									<span class="body">
										<strong dir="auto">{row.title}</strong>
										{#if row.subtitle || row.quote || row.excerpt}<span class="sub">
												{row.subtitle || row.quote || row.excerpt}
											</span>{/if}
										{#if row.category || row.tags.length}
											<span class="labels">
												{#if row.category}<em>{row.category}</em>{/if}
												{#each row.tags.slice(0, 5) as tag}<span>#{tag}</span>{/each}
												{#if row.tags.length > 5}<span>+{row.tags.length - 5}</span>{/if}
											</span>
										{/if}
										<span class="credits">
											<span>
												<strong>{localize('compass.people.author', zh ? '作者' : 'Author')}</strong>
												<Signature
													person={row.created_by}
													account={row.created_by_id}
													source={row.created_source}
													{zh}
													original
												/>
											</span>
											{#if row.revision > 1 || row.updated_by_id !== row.created_by_id}
												<span>
													<strong>
														{localize('compass.people.lastEdited', zh ? '最后编辑' : 'Last edited')}
													</strong>
													<Signature
														person={row.updated_by}
														account={row.updated_by_id}
														source={row.source}
														{zh}
													/>
												</span>
											{/if}
											{#if row.restricted}<span class="limited">
													{localize(
														'compass.visibility.restricted',
														zh ? '限制可见' : 'Restricted visibility',
													)}
												</span>{/if}
										</span>
									</span>
									<span class="meta">
										<time datetime={row.updated}>{dateTime(row.updated, zone, lang)}</time>
										<small class="digits">
											{#if row.image_count}<Images size={13} />{row.image_count}{/if} REV {row.revision}
										</small>
									</span>
									<ChevronRight size={16} />
								</button>
								{#if row.state !== 'active' && access.write && can(row.max_permission).write}
									<button
										class="action entry-restore"
										aria-label={zh ? `恢复「${row.title}」` : `Restore “${row.title}”`}
										aria-disabled={!!restoring || !listing.isSuccess || listing.fetchStatus === 'paused'}
										onclick={(event) => restoreRow(row, event.currentTarget)}
									>
										<RotateCcw size={15} />
										{restoring === row.id ? (zh ? '正在恢复…' : 'Restoring…') : zh ? '恢复' : 'Restore'}
									</button>
								{/if}
							</div>
						{/each}
					</div>
				{:else if listing.isSuccess && !narrowed && listing.data.total === 0 && (space.entry_count ?? 0) > 0}
					<div class="archive-empty">
						<p>{zh ? '此空间还有归档条目。' : 'Archived entries are available in this space.'}</p>
						<button
							class="action frame"
							onclick={async () => {
								move({ state: 'archived' })
								await tick()
								resultsHeading?.focus({ preventScroll: true })
							}}
						>
							<Archive size={16} />{zh ? '查看归档' : 'Show the archive'}
						</button>
					</div>
				{:else if listing.data && !listing.isError && !narrowed && access.write}
					<div class="starting">
						{#each COMPASS_KINDS as k (k)}
							{const href = newURL(sid, k)}
							<a {href} onclick={(event) => follow(event, href)}>
								<small>{kindName(k, zh)}</small><strong>{kinds[k][zh ? 2 : 3]}</strong><Plus size={18} />
							</a>
						{/each}
					</div>
				{:else if listing.data && !listing.isError}<p class="calm">
						{zh ? '这里还没有符合条件的条目。' : 'No entries match this view.'}
					</p>{/if}
			</div>
			{#if listing.data && (pages > 1 || book.page > 1)}
				<div class="line pager">
					<button
						class="icon-key"
						disabled={book.page <= 1}
						aria-label={localize('misc.previous', zh ? '上一页' : 'Previous')}
						onclick={() => move({ page: Math.max(1, Math.min(pages, book.page - 1)) })}
					>
						<ChevronLeft size={17} />
					</button>
					<span class="digits">{book.page} / {pages}</span>
					<button
						class="icon-key"
						disabled={book.page >= pages}
						aria-label={localize('misc.next', zh ? '下一页' : 'Next')}
						onclick={() => move({ page: book.page + 1 })}
					>
						<ChevronRight size={17} />
					</button>
				</div>
			{/if}
		{/if}
	</div>
</div>
{#snippet topicChoices(items: CompassTopic[] | null | undefined, field: 'category' | 'tag')}
	{const matches = $derived(
		(items ?? [])
			.filter(({ name }) => name?.toLowerCase().includes(draft[field].trim().toLowerCase()))
			.slice(0, 6),
	)}
	{#if matches.length}
		<div
			class="topic-choices"
			role="group"
			aria-label={field === 'category'
				? zh
					? '现有分类'
					: 'Existing categories'
				: zh
					? '现有标签'
					: 'Existing tags'}
		>
			{#each matches as item (item.name)}
				<button
					class="action frame"
					type="button"
					aria-pressed={draft[field] === item.name}
					onclick={() => (draft[field] = draft[field] === item.name ? '' : (item.name ?? ''))}
				>
					<bdi>{field === 'tag' ? '#' : ''}{item.name}</bdi><small class="digits">{item.count}</small>
				</button>
			{/each}
		</div>
	{/if}
{/snippet}
{#if modal && !blocked}
	<Modal
		{lang}
		title={zh ? '筛选与排序' : 'Filters and order'}
		kicker={space.title}
		close={() => (modal = false)}
	>
		<div class="options">
			<label class="field">
				{zh ? '条目状态' : 'State'}<select bind:value={draft.state}>
					{#each COMPASS_STATE_FILTERS as state}<option value={state}>
							{bins[state][zh ? 0 : 1]}
						</option>{/each}
				</select>
			</label>
			<label class="field">
				{zh ? '排序' : 'Order'}<select bind:value={draft.sort}>
					{#each COMPASS_SORTS as key}<option value={key}>{orders[key][zh ? 0 : 1]}</option>{/each}
				</select>
			</label>
			<label class="field">
				{zh ? '分类' : 'Category'}<input list="cs-categories" maxlength="80" bind:value={draft.category} />
			</label>
			<datalist id="cs-categories">
				{#each topics.data?.items ?? [] as item}<option value={item.name}>{item.count}</option>{/each}
			</datalist>
			{@render topicChoices(topics.data?.items, 'category')}
			<label class="field">
				{zh ? '标签' : 'Tag'}<input list="cs-tags" maxlength="40" bind:value={draft.tag} />
			</label>
			<datalist id="cs-tags">
				{#each topics.data?.tags ?? [] as item}<option value={item.name}>{item.count}</option>{/each}
			</datalist>
			{@render topicChoices(topics.data?.tags, 'tag')}
			<label class="check">
				<input type="checkbox" bind:checked={draft.pinned} />{zh ? '仅显示置顶' : 'Pinned only'}
			</label>
		</div>
		{#snippet footer()}<button class="action" onclick={() => (draft = { ...empty })}>
				{zh ? '重置' : 'Reset'}
			</button>
			<button
				class="action solid"
				onclick={() => {
					modal = false
					move({ ...draft, page: 1 })
				}}
			>
				{zh ? '应用' : 'Apply'}
			</button>{/snippet}
	</Modal>
{/if}
{#if exporting}
	{#await openView('compass/Export', () => import('./Export.svelte')) then modal}
		<modal.default {session} {lang} {space} close={closeExport} />
	{/await}
{/if}

<style>
	.guides h2 {
		margin: 0;
		font: 720 1rem/1.35 var(--font);
	}
	.guides > .line {
		justify-content: space-between;
		margin-bottom: 8px;
	}
	.guides ul {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
		gap: 8px;
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.guides li {
		min-width: 0;
	}
	.preface-start {
		justify-self: start;
	}
	.draft-note {
		justify-content: space-between;
		padding: 8px 12px;
		border-inline-start: 2px solid var(--cs-accent);
		background: var(--surface);
	}
	.draft-note p {
		margin: 0;
	}
	.active-filters {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		list-style: none;
		padding: 0;
		margin: 0 0 12px;
	}
	.active-filters li {
		min-width: 0;
		max-width: 100%;
	}
	.active-filters button {
		max-width: 100%;
		text-align: left;
	}
	.library-status {
		margin: 0 0 9px;
		color: var(--muted);
	}
	.archive-empty {
		padding: 16px;
		border-inline-start: 2px solid var(--cs-accent);
		background: var(--surface);
	}
	.archive-empty p {
		margin-block: 0 10px;
	}
	.archive-empty button {
		min-height: 44px;
	}
	.cs-inner.atlas {
		padding-top: clamp(8px, 1.1cqw, 20px);
	}
	@container compass (max-width:820px) {
		.atlas:has(:global(.instrument)) .kind {
			display: none;
		}
	}
	.preface {
		background: var(--surface);
		border: 1px solid var(--line);
		margin: 0;
	}
	.preface summary {
		font-weight: 680;
		cursor: pointer;
		padding: 12px clamp(12px, 1.8cqw, 26px);
	}
	.preface > div {
		max-width: 42rem;
		margin: auto;
		padding: 1rem 1.5rem;
		font: 400 1rem/1.82 var(--book);
	}
	.feature {
		display: grid;
		width: 100%;
		height: 100%;
		text-decoration: none;
		color: inherit;
		text-align: left;
		align-items: center;
		gap: 14px;
		padding: 18px 22px;
		background: var(--surface);
		grid-template-columns: minmax(94px, 0.8fr) minmax(0, 5fr) minmax(100px, 2fr);
		border: 1px solid var(--line);
		border-inline-start: 5px solid var(--cs-accent);
	}
	.feature:hover {
		background: var(--ink);
		color: var(--surface);
	}
	.feature .excerpt {
		font: 650 clamp(1.05rem, 1.44cqw, 1.55rem)/1.5 var(--book);
		display: -webkit-box;
		-webkit-box-orient: vertical;
		line-clamp: 3;
		-webkit-line-clamp: 3;
		overflow: hidden;
	}
	.feature strong,
	.feature .digits {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.feature strong {
		justify-content: flex-end;
	}
	.feature .digits {
		font-size: 0.77rem;
	}
	.rail,
	.find,
	.query,
	.kind,
	.results,
	.key,
	.meta,
	.labels,
	.meta small {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.rail {
		flex-wrap: wrap;
		border-bottom: 1px solid var(--line);
		position: sticky;
		top: 0;
		z-index: 3;
		gap: 8px;
		justify-content: space-between;
		background: var(--paper);
		padding: 10px 0;
	}
	.find {
		flex: 1;
		justify-content: flex-end;
		min-width: min(100%, 287px);
	}
	.query {
		border: 1px solid var(--line);
		padding-left: 9px;
		background: var(--surface);
		flex: 1;
		max-width: 23rem;
		min-width: 0;
	}
	.query input {
		padding: 9px 5px;
		width: 100%;
		font-size: 0.88rem;
		background: none;
		border: 0;
		min-width: 0;
		color: inherit;
	}
	.query input::placeholder {
		color: var(--muted);
		opacity: 1;
	}
	.kind {
		gap: 1px;
		flex-wrap: wrap;
	}
	.kind button {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		min-height: 36px;
		font-weight: 690;
		padding: 5px clamp(7px, 0.92cqw, 15px);
	}
	.kind small {
		font-size: 0.64rem;
		opacity: 0.78;
	}
	.kind button:hover {
		background: var(--surface);
	}
	.kind .here,
	.kind .here:hover {
		background: var(--ink);
		color: var(--surface);
	}
	.results {
		min-height: 52px;
		flex-wrap: wrap;
		gap: 9px;
	}
	h2 {
		margin: 0;
		font: 740 1.1rem/1.3 var(--book);
	}
	h2 .digits {
		color: var(--muted);
		font: 500 0.8rem/1.3 monospace;
	}
	.archive {
		border: 1px solid var(--line);
		border-top: 2px solid var(--ink);
		background: var(--surface);
	}
	.item {
		display: grid;
		grid-template-columns: minmax(90px, 11%) minmax(0, 1fr) max-content 16px;
		align-items: center;
		gap: 14px;
		cursor: pointer;
		width: 100%;
		text-align: left;
		padding: 15px clamp(12px, 1.8cqw, 28px);
		transition: background 0.12s;
	}
	.archive:not(.gallery) .entry-row + .entry-row {
		border-top: 1px solid var(--line);
	}
	.entry-restore {
		min-height: 44px;
		margin: 0 12px 4px;
		justify-self: start;
	}
	.entry-restore[aria-disabled='true'] {
		opacity: 0.62;
		cursor: default;
	}
	.item:hover {
		background: color-mix(in srgb, var(--blue) 6%, var(--surface));
	}
	.body {
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	.body > strong {
		font: 690 clamp(1.05rem, 1.3cqw, 1.28rem)/1.38 var(--book);
	}
	.credits {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 12px;
		font-size: 0.77rem;
		line-height: 1.5;
		color: var(--muted);
	}
	.credits strong {
		font-weight: 680;
		color: var(--ink);
		margin-inline-end: 0.25em;
	}
	.limited {
		color: var(--blue);
	}
	.sub {
		color: var(--muted);
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		line-height: 1.55;
	}
	.labels,
	.key {
		font-size: 0.78rem;
		flex-wrap: wrap;
		color: var(--muted);
		font-weight: 630;
		line-height: 1.55;
	}
	.labels em {
		font-style: normal;
		padding: 1px 5px;
		background: var(--paper);
	}
	.key .digits {
		color: var(--cs-accent);
		margin-right: 4px;
	}
	.meta {
		flex-direction: column;
		align-items: flex-end;
		color: var(--muted);
		font-size: 0.8rem;
	}
	.pager {
		justify-content: center;
		padding: 18px;
	}
	.starting {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(175px, 100%), 1fr));
		gap: 10px;
	}
	.starting a {
		display: flex;
		color: inherit;
		text-decoration: none;
		flex-direction: column;
		text-align: left;
		gap: 17px;
		padding: 18px;
		background: var(--surface);
		border-top: 3px solid var(--ink);
	}
	.starting a:hover {
		background: var(--ink);
		color: var(--surface);
	}
	.starting strong {
		flex: 1;
		font: 650 1.05rem/1.5 var(--book);
	}
	.options {
		display: grid;
		gap: 15px;
	}
	.topic-choices {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-block-start: -8px;
		min-width: 0;
	}
	.topic-choices button {
		max-width: 100%;
		text-align: start;
		white-space: normal;
	}
	.topic-choices bdi {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.topic-choices small {
		color: var(--muted);
	}
	.topic-choices button[aria-pressed='true'] {
		border-color: var(--accent);
	}
	.topic-choices button[aria-pressed='true'] small {
		color: inherit;
	}
	.layout {
		display: flex;
		align-items: center;
		gap: 2px;
	}
	.layout button {
		min-width: 40px;
		padding-inline: 7px;
		min-height: 40px;
	}
	.archive.gallery {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 16.4rem), 1fr));
		gap: clamp(10px, 1.3cqw, 20px);
		background: none;
		border: 0;
	}
	.gallery .entry-row {
		display: grid;
		grid-template-rows: 1fr auto;
		min-width: 0;
	}
	.gallery .item {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 0;
		justify-content: flex-start;
		background: var(--surface);
		padding: 0;
		position: relative;
		min-width: 0;
		border: 1px solid var(--line);
		transition: border-color 0.15s;
	}
	.gallery .item:hover {
		border-color: var(--ink);
	}
	.plate {
		display: block;
		position: relative;
		overflow: hidden;
		aspect-ratio: 3/1;
		background: var(--stock);
		--stock: var(--cs-deep);
		--spot: var(--cs-hot);
		color: #ede9d9;
	}
	.plate[data-print='vision'] {
		--stock: #efe5cc;
		--spot: #f05235;
		color: var(--cs-deep);
	}
	.plate[data-print='action'] {
		--stock: var(--cs-hot);
		--spot: #f85930;
		color: var(--cs-deep);
	}
	.plate[data-print='memory'] {
		--stock: #201d36;
		--spot: #fc9781;
		color: #e5e3fd;
	}
	.plate[data-print='note'] {
		--stock: #d9e8e4;
		color: var(--cs-deep);
		--spot: #ee8857;
	}
	.plate svg {
		display: block;
		position: absolute;
		inset: 0;
		height: 100%;
		width: 100%;
		contain: paint;
	}
	.gallery .key {
		padding: 10px 14px 6px;
		min-height: 37px;
		font-size: 0.81rem;
	}
	.gallery .key .digits {
		font-size: 0.76rem;
	}
	.gallery .body {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 0 14px 13px;
		flex: 1;
	}
	.gallery .body > strong,
	.gallery .sub {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		white-space: normal;
		overflow: hidden;
	}
	.gallery .body > strong {
		font-size: clamp(1.05rem, 1.5cqw, 1.5rem);
		text-wrap: pretty;
		letter-spacing: -0.01em;
	}
	.gallery .sub {
		font-family: var(--book);
		font-size: 0.9rem;
	}
	.gallery .labels {
		margin-top: auto;
		padding-top: 5px;
	}
	.gallery .meta {
		flex-direction: row;
		align-items: center;
		justify-content: space-between;
		padding: 10px 0;
		margin-inline: 14px;
		min-height: 40px;
		border-top: 1px dashed var(--line);
		font-size: 0.76rem;
		flex-wrap: wrap;
	}
	.gallery .item > :global(svg) {
		display: none;
	}
	.gallery .meta .digits {
		display: inline-flex;
		font-size: 0.7rem;
		align-items: center;
	}
	@media (hover: hover) and (prefers-reduced-motion: no-preference) {
		.plate svg {
			transition: transform 0.32s var(--ease);
		}
		.gallery .item:hover .plate svg {
			transform: scale(1.035);
		}
	}
	@media (pointer: coarse) {
		.layout button {
			min-height: 44px;
			min-width: 44px;
		}
	}
	@container compass (max-width:550px) {
		.gallery .item {
			display: grid;
			grid-template-columns: 31% minmax(0, 1fr);
			grid-template-areas: 'print k' 'print b' 'm m';
			gap: 0 12px;
		}
		.plate {
			grid-area: print;
			aspect-ratio: auto;
		}
		.plate[data-print='principle'] svg {
			width: 375%;
			left: -90%;
		}
		.plate[data-print='action'] svg {
			width: 375%;
			left: -199%;
		}
		.gallery .key {
			padding: 9px 10px 5px 0;
			min-height: auto;
		}
		.gallery .body {
			padding: 0 10px 9px 0;
		}
		.gallery .meta {
			grid-area: m;
			gap: 5px;
			padding: 7px 12px;
			margin: 0;
			border-top: 1px solid var(--dim);
			min-height: 32px;
		}
		.gallery .sub {
			font-size: 0.81rem;
		}
		.gallery .labels {
			font-size: 0.76rem;
		}
	}
	@container compass (max-width:900px) {
		.find,
		.query {
			max-width: none;
			flex-basis: 100%;
		}
		.kind {
			width: 100%;
			justify-content: space-between;
		}
		.kind button {
			justify-content: center;
			flex: 1;
			white-space: nowrap;
		}
		.feature {
			grid-template-columns: 1fr;
			gap: 6px;
		}
	}
	@container compass (max-width:660px) {
		.rail {
			gap: 3px;
			padding: 5px 0;
		}
		.kind button {
			font-size: 0.83rem;
			min-height: 44px;
		}
		.kind small {
			display: none;
		}
		.item {
			grid-template-columns: minmax(0, 1fr) auto;
			grid-template-areas: 'k m' 'b b';
			gap: 7px;
			padding: 12px;
		}
		.item > :global(svg) {
			display: none;
		}
		.body {
			grid-area: b;
		}
		.key {
			grid-area: k;
		}
		.meta {
			grid-area: m;
			flex-direction: row;
			font-size: 0.73rem;
		}
		.query input {
			font-size: 1rem;
		}
		.feature {
			padding: 11px 12px;
		}
		.feature strong {
			font-size: 0.84rem;
		}
		.starting {
			grid-template-columns: 1fr 1fr;
		}
	}
	@container compass (max-width:382px) {
		.kind {
			display: grid;
			grid-template-columns: repeat(3, 1fr);
		}
		.meta .digits {
			display: none;
		}
		.results {
			gap: 4px;
		}
	}
	@container compass (width < 16rem) {
		.rail {
			position: static;
		}
		.find {
			display: grid;
			grid-template-columns: minmax(0, 1fr) max-content;
		}
		.query {
			grid-column: 1/-1;
		}
		.kind {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.kind button {
			white-space: normal;
			min-width: 0;
		}
	}
	@media (max-height: 520px) {
		.rail {
			position: static;
		}
	}
</style>
