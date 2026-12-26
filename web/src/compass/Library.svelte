<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { tick, onDestroy, untrack } from 'svelte'
	import {
		Archive,
		ChevronLeft,
		ChevronRight,
		Download,
		Images,
		Pin,
		Plus,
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
		type Book,
		type Space,
		type Context,
	} from './model'
	import { COMPASS_KINDS, COMPASS_SORTS, COMPASS_STATE_FILTERS } from './constants'
	import { entries, catalog, revoke } from './api'
	import { dateTime } from '../notes/model'
	import { zoneFor } from '../history/dates'
	import Poster from './Poster.svelte'
	import Issue from '../shell/Issue.svelte'
	import Modal from '../drive/Modal.svelte'
	import Article from './Article.svelte'
	import { prepareCompassHtml } from './readerHtml'
	import { keepPosition, previous } from './positions'
	let { session, lang, nav, space }: Context & { space: Space } = $props()
	let zh = $derived(lang === 'zh-CN')
	const sid = untrack(() => space.id)
	let access = $derived(can(space.max_permission))
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let uri = $derived(nav.url.pathname + nav.url.search + nav.url.hash)
	let book = $derived(parse(nav.url.searchParams))
	let search = $state(untrack(() => book.q))
	let view = $state<HTMLElement>(),
		rail = $state<HTMLElement>()
	let modal = $state(false),
		draft = $state<Book>({ ...empty })
	let exporting = $state(false)
	let atlas = $state(false)
	let guide = $derived(prepareCompassHtml(space.introduction, 'preface', { images: false }))
	const listing = createQuery(() => entries(session, sid, book))
	const topics = createQuery(() => ({ ...catalog(session, sid), enabled: modal }))
	let blocked = $derived(denied(listing.error) || denied(topics.error))
	let rows = $derived(!blocked ? (listing.data?.rows ?? []) : [])
	let total = $derived(listing.data?.total || 0)
	let pages = $derived(listing.data?.pages || 1)
	let narrowed = $derived(
		!!(book.q || book.category || book.tag || book.kind || book.pinned || book.state !== 'active'),
	)
	let face = $derived(
		!narrowed && book.page === 1 ? rows.find((row) => row.pinned && (row.quote || row.subtitle)) : undefined,
	)
	let prefetch: ReturnType<typeof setTimeout> | undefined
	let load = $state(false)
	let input = $state('')
	let reading = $derived(book.kind ? kindName(book.kind, zh) : bins[book.state][zh ? 0 : 1])
	$effect(() => {
		const current = uri
		const filter = book.q
		search = filter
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
		if (blocked) untrack(() => revoke(session, sid))
	})
	$effect(() => {
		const field = search.trim()
		if (field === book.q) return
		const timer = setTimeout(() => move({ q: field }, true), 285)
		return () => clearTimeout(timer)
	})
	onDestroy(() => clearTimeout(prefetch))
	function stash() {
		if (view) keepPosition(session, sid, uri, view.scrollTop)
	}
	function move(query: Partial<Book>, replace = false) {
		const next = library(sid, { ...book, ...query, page: query.page ?? 1 }, true)
		if (next !== uri) {
			stash()
			nav.go(next, replace)
		}
	}
	function open(n: number) {
		stash()
		nav.go(entryURL(n))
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

<div class="cs-page" bind:this={view}>
	<div class="cs-inner">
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
				show={() => (atlas = !atlas)}
				expanded={atlas}
			/>
			{#if atlas}
				{#await import('./StarLens.svelte')}<div class="stage">
						{zh ? '正在准备星图仪…' : 'Opening atlas…'}
					</div>
				{:then lens}<lens.default
						{session}
						{lang}
						{space}
						total={listing.data?.total}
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
			{/if}
			{#if face && !atlas}
				<button class="feature" onclick={() => face && open(face.id)}>
					<span class="digits"><Pin size={14} />{zh ? '指引' : 'Guide'} · {pad(face.id)}</span>
					<span class="excerpt">{face.quote || face.subtitle}</span>
					<strong>{face.title}<ChevronRight size={15} /></strong>
				</button>
			{/if}
			<div class="rail" id="compass-library" bind:this={rail}>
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
							placeholder={zh ? '搜索文字和标题' : 'Title or content'}
							bind:value={search}
						/>
					</label>
					<button class="action frame" onclick={options}>
						<SlidersHorizontal size={15} />{zh ? '筛选' : 'Filters'}
					</button>
					<button
						class="icon-key"
						aria-label={zh ? '导出空间' : 'Export space'}
						onclick={() => (exporting = true)}
					>
						<Download size={17} />
					</button>
				</div>
			</div>
			<div class="results">
				<h2>{reading} <span class="digits">{listing.isPending ? '…' : total}</span></h2>
				{#if book.state !== 'active' && book.kind}<span>{bins[book.state][zh ? 0 : 1]}</span>{/if}
				{#if book.pinned}<Pin size={14} />{/if}
				{#if book.category}<small>{book.category}</small>{/if}
				{#if book.tag}<small>#{book.tag}</small>{/if}
				{#if narrowed}<button class="action" onclick={() => move(empty)}>
						<X size={15} />{zh ? '清除' : 'Reset'}
					</button>{/if}
				<div class="grow"></div>
				{#if listing.isFetching}<small role="status">{zh ? '正在读取书库…' : 'Loading…'}</small>{/if}
				{#if access.write && book.kind}<button class="action" onclick={() => nav.go(newURL(sid, book.kind))}>
						<Plus size={14} />{zh ? '写' : 'Write'}{reading}
					</button>{/if}
			</div>
			{#if listing.isError}<Issue {lang} error={listing.error} retry={() => listing.refetch()} />{/if}
			{#if listing.isPending}
				<div class="stage"><div class="tape"></div></div>
			{:else if rows.length}
				<div class="archive">
					{#each rows as row, i (row.id)}
						<button class="item" data-entry={row.id} onclick={() => open(row.id)}>
							<span class="key">
								<b class="digits">{pad((book.page - 1) * 24 + i + 1)}</b><span>{kindName(row.kind, zh)}</span>
								{#if row.pinned}<Pin size={15} />{:else if row.state === 'archived'}<Archive
										size={15}
									/>{:else if row.state === 'trashed'}<Trash2 size={15} />{/if}
							</span>
							<span class="body">
								<strong>{row.title}</strong>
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
							</span>
							<span class="meta">
								<time>{dateTime(row.updated, zone, lang)}</time>
								<small class="digits">
									{#if row.image_count}<Images size={13} />{row.image_count}{/if} REV {row.revision}
								</small>
							</span>
							<ChevronRight size={16} />
						</button>
					{/each}
				</div>
			{:else if !listing.isError && !narrowed && access.write}
				<div class="starting">
					{#each COMPASS_KINDS as k}
						<button onclick={() => nav.go(newURL(sid, k))}>
							<small>{kindName(k, zh)}</small><strong>{kinds[k][zh ? 2 : 3]}</strong><Plus size={18} />
						</button>
					{/each}
				</div>
			{:else if !listing.isError}<p class="calm">
					{zh ? '这里还没有符合条件的条目。' : 'No entries match this view.'}
				</p>{/if}
			{#if pages > 1 || book.page > 1}
				<div class="line pager">
					<button
						class="icon-key"
						disabled={book.page <= 1}
						aria-label={zh ? '上一页' : 'Previous'}
						onclick={() => move({ page: Math.max(1, Math.min(pages, book.page - 1)) })}
					>
						<ChevronLeft size={17} />
					</button>
					<span class="digits">{book.page} / {pages}</span>
					<button
						class="icon-key"
						disabled={book.page >= pages}
						aria-label={zh ? '下一页' : 'Next'}
						onclick={() => move({ page: book.page + 1 })}
					>
						<ChevronRight size={17} />
					</button>
				</div>
			{/if}
		{/if}
	</div>
</div>
{#if modal}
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
			<label class="field">
				{zh ? '标签' : 'Tag'}<input list="cs-tags" maxlength="40" bind:value={draft.tag} />
			</label>
			<datalist id="cs-tags">
				{#each topics.data?.tags ?? [] as item}<option value={item.name}>{item.count}</option>{/each}
			</datalist>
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
	{#await import('./Export.svelte') then modal}
		<modal.default {session} {lang} {space} close={() => (exporting = false)} />
	{/await}
{/if}

<style>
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
	.item + .item {
		border-top: 1px solid var(--line);
	}
	.item:hover {
		background: color-mix(in srgb, var(--blue) 6%, var(--surface));
	}
	.body {
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	.body strong {
		font: 690 clamp(1.05rem, 1.3cqw, 1.28rem)/1.38 var(--book);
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
	.starting button {
		display: flex;
		flex-direction: column;
		text-align: left;
		gap: 17px;
		padding: 18px;
		background: var(--surface);
		border-top: 3px solid var(--ink);
	}
	.starting button:hover {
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
	@media (max-height: 520px) {
		.rail {
			position: static;
		}
	}
</style>
