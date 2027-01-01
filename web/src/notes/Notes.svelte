<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { onDestroy, tick, untrack } from 'svelte'
	import {
		ChevronRight,
		ChevronLeft,
		Plus,
		Pin,
		PinOff,
		Search,
		SlidersHorizontal,
		AudioLines,
		ArrowUpRight,
		X,
		FileText,
		UsersRound,
	} from '@lucide/svelte'
	import Issue from '../shell/Issue.svelte'
	import { noteDeletionKey, type NoteDeletion } from '../conversations/noteDeletion'
	import { Failure } from '../core/session'
	import Modal from '../drive/Modal.svelte'
	import {
		creationKey,
		creationTimeRemaining,
		startCreationWindow,
		type CreationWindow,
	} from '../core/creation'
	import { size } from '../drive/model'
	import { zoneFor, localDate } from '../history/dates'
	import { add, changed, forgetUnavailableNote, library, noteQuery } from './api'
	import { attachDirectory } from './directory'
	import { noteScope, noteScopes, type NoteScope } from './link'
	import { watchNotebook } from './sync'
	import { dateTime, target, pageParam, isId, searchBody, type Lookup, type Context } from './model'
	import Workspace from './Workspace.svelte'
	import Cover from './Cover.svelte'
	import './notes.css'
	let { session, lang, nav }: Context = $props()
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let id = $derived(Number(/^\/notes\/(\d+)\/?$/.exec(nav.url.pathname)?.[1]) || 0)
	let start = $derived(pageParam(nav.url.searchParams.get('page')))
	let page = $state(untrack(() => start))
	let field = $state(''),
		q = $state(''),
		pinned = $state(false)
	let notebookRect = $state.raw<DOMRectReadOnly>()
	let notebookWidth = $derived(notebookRect?.width ?? 0)
	let searchScope = $derived(zh ? '搜索标题和正文' : 'Search titles and text')
	let searching = $state(false),
		creating = $state(false),
		creationError = $state<'unknown' | 'conflict' | 'rejected' | ''>(''),
		adding = $state(false)
	let title = $state(''),
		voice = $state(false),
		focused = $state(false)
	let titleInput = $state<HTMLInputElement>()
	let createTrigger: HTMLButtonElement | undefined
	let attempt = $state.raw<CreationWindow & { id: string; user: number; title: string }>()
	let retryExpired = $state(false)
	let differentTitle = $derived(creationError === 'unknown' && attempt && title.trim() !== attempt.title)
	$effect(() => {
		if (!creating || !attempt || creationError !== 'unknown') return
		const timer = setTimeout(() => (retryExpired = true), Math.max(0, creationTimeRemaining(attempt)))
		return () => clearTimeout(timer)
	})
	$effect(() => {
		if (!id) focused = false
	})
	let lookup = $state<Lookup>()
	let scope = $derived(noteScope(nav.url.searchParams.get('scope')))
	let options = $derived({
		all: localize('notes.writing.all', zh ? '全部' : 'All'),
		mine: localize('notes.writing.mine', zh ? '我创建的' : 'Mine'),
		shared: localize('notes.writing.shared', zh ? '协作中' : 'Shared'),
		incoming: localize('notes.writing.incoming', zh ? '共享给我' : 'With me'),
	})
	let form = $state<Lookup>({ first: '', last: '', time_field: 'recorded', phrase: '', part: '' })
	let needle = $derived(q.trim())
	let extended = $derived(scope === 'all' && lookup ? searchBody(lookup, needle, pinned) : undefined)
	let long = $derived(needle.length > 480 || [...needle].length > 240)
	let invalid = $derived(long || (scope === 'all' && !!lookup && !extended))
	const directories = createQuery(() => ({
		...library(session, page, needle, pinned, extended, scope),
		enabled: !invalid,
	}))
	const record = createQuery(() => noteQuery(session, id))
	const deletion = createQuery<NoteDeletion>(() => ({ queryKey: noteDeletionKey(id), enabled: false }))
	let httpStatus = $derived(record.error instanceof Failure ? record.error.status : undefined)
	const unavailable = (status: number | undefined) => status === 401 || status === 403 || status === 404
	let denied = $derived(unavailable(httpStatus))
	let missing = $derived(httpStatus === 404 && record.data?.id === id)
	let deleted = $derived(
		!session.guest &&
			missing &&
			deletion.data?.id === id &&
			record.data?.id === id &&
			deletion.data.revision >= record.data.revision,
	)
	let rows = $derived(
		!invalid && !directories.isError
			? (directories.data?.items ?? []).filter((row) => !denied || row.id !== id)
			: [],
	)
	let total = $derived(directories.data?.total ?? 0)
	let count = $derived(directories.data?.pages ?? 1)
	let listing = $state<HTMLElement>()
	const life = new AbortController()
	onDestroy(() => life.abort())
	watchNotebook(
		untrack(() => session),
		() => id,
		life.signal,
	)
	const ready = () =>
		!life.signal.aborted &&
		!creating &&
		!searching &&
		field === q &&
		!invalid &&
		!directories.isFetching &&
		!directories.isError &&
		!denied
	attachDirectory(
		untrack(() => session),
		() => {
			const visible = directories.data
			if (!ready() || !visible) return
			const active = id,
				origin = page,
				text = needle,
				pins = pinned,
				section = scope,
				filter = extended
			return {
				visible,
				page: origin,
				active,
				section,
				load: (n) => session.cache.fetchQuery(library(session, n, text, pins, filter, section)),
				current: () =>
					ready() &&
					id === active &&
					page === origin &&
					needle === text &&
					pinned === pins &&
					scope === section &&
					extended === filter &&
					directories.data === visible,
			}
		},
		life.signal,
	)
	$effect(() => {
		page = start
	})
	async function reload(checkingRemoval = false) {
		const previous = id
		const owner = session
		const result = await record.refetch()
		if (life.signal.aborted || owner.signal.aborted || owner !== session || id !== previous)
			throw new DOMException('Note changed', 'AbortError')
		if (result.error) {
			if (checkingRemoval && result.error instanceof Failure && unavailable(result.error.status))
				await forgetUnavailableNote(owner, previous, life.signal)
			throw result.error
		}
		if (result.data?.id !== previous) throw new Error('Unavailable')
		return result.data
	}
	$effect(() => {
		const pending = field
		const timer = setTimeout(() => {
			if (q !== pending) {
				q = pending
				page = 1
			}
		}, 275)
		return () => clearTimeout(timer)
	})
	$effect(() => {
		if (
			!invalid &&
			!lookup &&
			directories.data &&
			!directories.isFetching &&
			!directories.isError &&
			count < page
		)
			page = count
	})
	function flip(n: number) {
		page = n
		if (listing) listing.scrollTop = 0
		if (!id) nav.go(target(0, page, undefined, undefined, scope), true)
	}
	function switchScope(next: NoteScope) {
		const url = new URL(nav.url)
		if (next === 'all') url.searchParams.delete('scope')
		else url.searchParams.set('scope', next)
		url.searchParams.delete('page')
		if (nav.url.href !== url.href) {
			nav.go(url.href)
			if (nav.url.href !== url.href) return false
		}
		page = 1
		return true
	}
	function refine() {
		const today = localDate(zone, Date.now())
		form = lookup
			? { ...lookup }
			: { first: today, last: today, time_field: 'recorded', part: '', phrase: '' }
		searching = true
	}
	let query = $derived(searchBody(form, field, pinned))
	function apply() {
		if (!query || !switchScope('all')) return
		q = field
		lookup = { ...form }
		page = 1
		searching = false
	}
	async function create(another = false) {
		const name = title.trim()
		const owner = session
		const user = owner.user.id
		if (!isId(user) || adding || !name || [...name].length > 250 || creationError === 'conflict') return
		if (attempt && (attempt.user !== user || creationTimeRemaining(attempt) <= 0)) {
			retryExpired = true
			return
		}
		if (differentTitle && !another) return
		const unresolved = creationError === 'unknown' ? attempt : undefined
		const submitted =
			attempt && !another ? attempt : { id: creationKey(), user, title: name, ...startCreationWindow() }
		attempt = submitted
		const origin = nav.url.href
		adding = true
		creationError = ''
		try {
			const fresh = await add(owner, submitted.title, submitted.id, life.signal)
			if (!life.signal.aborted && !owner.signal.aborted && origin === nav.url.href) {
				closeCreation(false)
				nav.go(target(fresh.id, 1, undefined, voice ? 'transcript' : undefined))
			}
		} catch (error) {
			if (life.signal.aborted || owner.signal.aborted || origin !== nav.url.href) return
			const status = error instanceof Failure ? error.status : 0
			if (status === 409) creationError = 'conflict'
			else if (unresolved === submitted || !status || status === 408 || status === 429 || status >= 500) {
				creationError = 'unknown'
			} else {
				// A rejected separate creation does not resolve an earlier submission.
				attempt = unresolved
				creationError = unresolved ? 'unknown' : 'rejected'
			}
			if (attempt && creationTimeRemaining(attempt) <= 0) retryExpired = true
		} finally {
			adding = false
		}
	}
	function closeCreation(restore = true) {
		const trigger = createTrigger
		const owner = session
		const source = nav.url.href
		createTrigger = undefined
		creating = false
		attempt = undefined
		retryExpired = false
		creationError = ''
		if (restore && trigger)
			void tick().then(() => {
				if (
					trigger.isConnected &&
					!creating &&
					!life.signal.aborted &&
					!owner.signal.aborted &&
					source === nav.url.href
				)
					trigger.focus({ preventScroll: true })
			})
	}
	function checkLibrary() {
		closeCreation()
		field = q = ''
		pinned = false
		lookup = undefined
		page = 1
		changed(session)
		if (nav.url.pathname !== '/notes' || nav.url.search) nav.go('/notes')
	}
	function make(trigger: HTMLButtonElement, recording = false) {
		createTrigger = trigger
		voice = recording
		title = recording ? (zh ? '录音笔记' : 'Voice note') : zh ? '未命名笔记' : 'Untitled note'
		creating = true
		void tick().then(() => {
			if (creating && createTrigger === trigger) {
				titleInput?.focus()
				titleInput?.select()
			}
		})
	}
</script>

<section
	class={['notebook', { 'has-note': !!id, focused: !!id && focused }]}
	aria-label={localize('notes.writing.home', zh ? '笔记与协作' : 'Notes and collaboration')}
	bind:contentRect={notebookRect}
>
	<aside class="library">
		<header>
			<h1>{zh ? '笔记' : 'Notes'} <span class="digits">{invalid ? '—' : total}</span></h1>
			<button class="action yellow" onclick={(event) => make(event.currentTarget)}>
				<Plus size={16} />{zh ? '新建笔记' : 'New note'}
			</button>
		</header>
		{#if !id}
			<button class="voice" onclick={(event) => make(event.currentTarget, true)}>
				<span class="icon" aria-hidden="true"></span>
				<span>
					<strong>{zh ? '录音笔记' : 'Voice note'}</strong>
					<small>{zh ? '新建后，再点开始录音' : 'Start recording when ready'}</small>
				</span><ArrowUpRight size={17} />
			</button>
		{/if}
		<div class="toolbar">
			<label class="search">
				<Search size={16} /><input
					type="search"
					bind:value={field}
					placeholder={notebookWidth < 360 ? (zh ? '搜索笔记' : 'Search notes') : searchScope}
					aria-label={zh ? '搜索笔记' : 'Search notes'}
					title={searchScope}
				/>
			</label>
			<button
				class="icon-key"
				aria-label={zh ? '只看置顶' : 'Pinned only'}
				aria-pressed={pinned}
				onclick={() => {
					pinned = !pinned
					page = 1
				}}
			>
				{#if pinned}<PinOff size={17} />{:else}<Pin size={17} />{/if}
			</button>
			<button
				class="icon-key"
				aria-label={zh ? '筛选日期和录音' : 'Date and recording filters'}
				aria-pressed={!!lookup}
				onclick={refine}
			>
				<SlidersHorizontal size={17} />
			</button>
		</div>
		<nav class="scopes" aria-label={localize('notes.writing.scope', zh ? '笔记范围' : 'Note scope')}>
			{#each noteScopes as value}
				<button
					type="button"
					aria-pressed={scope === value && !(scope === 'all' && lookup)}
					onclick={() => {
						if (!switchScope(value)) return
						lookup = undefined
						if (listing) listing.scrollTop = 0
					}}
				>
					{options[value]}
				</button>
			{/each}
		</nav>
		{#if scope === 'all' && lookup}<button
				class="action criterion"
				onclick={() => {
					lookup = undefined
					page = 1
				}}
			>
				{lookup.first}{lookup.last !== lookup.first ? ' – ' + lookup.last : ''}<X size={15} />
			</button>{/if}
		<div
			class="directory"
			data-voice-scroll={!id ? 'library' : undefined}
			bind:this={listing}
			aria-busy={directories.isFetching}
		>
			{#if invalid}<p class="issue">
					{zh
						? '搜索词最多 240 字，请检查日期与转录条件。'
						: 'Use up to 240 characters. Check the recording filters.'}
				</p>
			{:else if directories.isError}<Issue
					{lang}
					error={directories.error}
					retry={() => directories.refetch()}
				/>
			{:else if !directories.data}<p role="status">{zh ? '正在读取目录…' : 'Loading notebook…'}</p>
			{:else if !rows.length}<div class="stage">
					<FileText size={28} />
					<p>
						{needle || pinned || lookup
							? zh
								? '找不到符合条件的笔记。'
								: 'No matches.'
							: scope === 'incoming'
								? localize(
										'notes.writing.noIncoming',
										zh ? '别人共享给你的笔记会出现在这里。' : 'Notes shared with you will appear here.',
									)
								: scope === 'shared'
									? localize(
											'notes.writing.noShared',
											zh
												? '打开一篇笔记，点「共享」即可邀请其他人一起写。'
												: 'Open a note and choose Share to invite a co-writer.',
										)
									: zh
										? '还没有笔记。先记下一个想法吧。'
										: 'Create your first note.'}
					</p>
				</div>
			{:else}
				{#each rows as row (row.id)}
					{const href = $derived(target(row.id!, page, row.matched_segment_id, undefined, scope))}
					<a
						{href}
						data-note={row.id}
						class={{ pinned: row.pinned }}
						aria-current={row.id === id ? 'page' : undefined}
						onclick={(e) => {
							if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
							e.preventDefault()
							nav.go(href)
						}}
					>
						<strong dir="auto">
							{#if row.pinned}<Pin size={13} />{/if}{row.title}
						</strong>
						{#if row.shared}
							<div class="authors">
								<UsersRound size={13} />
								<span>
									{row.role === 'owner'
										? localize('notes.writing.sent', zh ? '已共享' : 'Shared')
										: row.role === 'editor'
											? localize('notes.writing.editing', zh ? '可编辑' : 'Editor')
											: localize('notes.writing.reading', zh ? '仅查看' : 'Viewer')}
								</span>
								<span class="by">
									{row.role === 'owner'
										? localize('notes.writing.people', zh ? '共 %1 人' : '%1 people').replace(
												'%1',
												String(row.member_count),
											)
										: row.owner?.name ||
											row.owner?.username ||
											localize('notes.writing.document', zh ? '协作笔记' : 'Shared note')}
								</span>
							</div>
						{/if}
						{#if row.excerpt}<p>{row.excerpt}</p>{/if}
						<small>
							<time>{dateTime(row.updated, zone, lang)}</time>
							{#if row.matched_segment_id}<span>
									<AudioLines size={13} />{zh ? '定位分段' : 'Open match'}
								</span>
							{:else if row.segment_count}<span><AudioLines size={13} />{row.segment_count}</span>
							{:else if row.content_bytes}<span>{size(row.content_bytes)}</span>{/if}
						</small>
					</a>
				{/each}
				{#if lookup}<p class="tip">
						{zh
							? '精确查找最多显示 12 篇，可进一步缩小日期范围。'
							: 'Up to 12 results. Narrow the date range to refine them.'}
					</p>{/if}
			{/if}
		</div>
		{#if !lookup && count > 1}<footer>
				<button
					class="icon-key"
					disabled={page <= 1 || directories.isFetching}
					aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
					onclick={() => flip(page - 1)}
				>
					<ChevronLeft size={16} />
				</button>
				<span class="digits">{page} / {count}</span>
				<button
					class="icon-key"
					disabled={page >= count || directories.isFetching}
					aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
					onclick={() => flip(page + 1)}
				>
					<ChevronRight size={16} />
				</button>
			</footer>{/if}
	</aside>
	<div class="desk">
		{#if !id}
			<!-- Below this container breakpoint only the library is visible. -->
			{#if notebookWidth >= 861}
				<Cover {lang} {nav} {zone} {make} dictate={(trigger) => make(trigger, true)} {rows} {page} />
			{/if}
		{:else if !isId(id) || (denied && !missing) || (record.isError && !record.data)}
			<div class="stage">
				<p role="alert">
					{denied
						? zh
							? '笔记不存在或当前账号没有查看权限。'
							: 'This note does not exist or is unavailable.'
						: zh
							? '未能读取笔记。'
							: 'Could not load note.'}
				</p>
				<button class="action frame" onclick={() => nav.go(target(0, page, undefined, undefined, scope))}>
					{zh ? '返回目录' : 'Back to notes'}
				</button>
				{#if !denied && isId(id)}<button class="action solid" onclick={() => record.refetch()}>
						{localize('sharing.retry', zh ? '重试' : 'Retry')}
					</button>{/if}
			</div>
		{:else if record.data?.id === id}
			{#key id}<Workspace
					bind:focused
					{session}
					{lang}
					{nav}
					{page}
					{zone}
					note={record.data}
					{missing}
					{deleted}
					stale={record.isError}
					{reload}
				/>{/key}
		{:else}<div class="stage">
				<div class="tape"></div>
				<p role="status">{zh ? '正在读取笔记…' : 'Loading note…'}</p>
			</div>{/if}
	</div>
</section>
{#if creating}
	<Modal
		{lang}
		kicker="NOTES / NEW"
		title={zh ? '新建笔记' : 'New note'}
		locked={adding}
		close={() => closeCreation()}
	>
		<form
			id="new-note"
			onsubmit={(e) => {
				e.preventDefault()
				create()
			}}
		>
			<label class="field">
				{zh ? '标题' : 'Title'}<input
					type="text"
					required
					bind:value={title}
					disabled={adding}
					bind:this={titleInput}
				/>
			</label>
			<label class="start">
				<input type="checkbox" bind:checked={voice} disabled={adding} /><span>
					{zh ? '创建后打开转录页' : 'Open transcript after creation'}<small>
						{zh ? '点击开始后才会使用麦克风。' : 'The microphone stays off until you start recording.'}
					</small>
				</span>
			</label>
			{#if [...title.trim()].length > 250}<p class="issue">
					{zh ? '标题最多 250 个字。' : 'Use a title up to 250 characters.'}
				</p>{/if}
			{#if creationError}<p class="issue" role="alert">
					{retryExpired || creationError === 'conflict'
						? zh
							? '无法继续确认这次创建。请返回目录核对已经存在的笔记。'
							: 'This creation can no longer be verified here. Check the library for the note.'
						: differentTitle
							? zh
								? '先前提交的笔记可能已经创建。可以先核对目录，或用新标题另建一篇。'
								: 'The previous note may already exist. Check the library or create a separate note with the new title.'
							: creationError === 'unknown'
								? zh
									? '未能确认创建结果。可重试同一次创建，或查看目录。'
									: 'Could not confirm creation. Retry the same creation or check the library.'
								: zh
									? '未能创建笔记。请检查权限和标题。'
									: 'Could not create the note. Check access and title.'}
				</p>{/if}
		</form>
		{#snippet footer()}<button class="action" disabled={adding} onclick={() => closeCreation()}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			{#if creationError === 'unknown' || creationError === 'conflict'}<button
					class="action frame"
					onclick={checkLibrary}
				>
					{zh ? '查看目录' : 'Check library'}
				</button>{/if}
			{#if !retryExpired && creationError !== 'conflict'}
				{#if differentTitle}<button
						class="action highlight"
						disabled={adding || !title.trim() || [...title.trim()].length > 250}
						onclick={() => create(true)}
					>
						{zh ? '另建一篇' : 'Create a separate note'}
					</button>
				{:else}<button
						type="submit"
						form="new-note"
						class="action highlight"
						disabled={adding || !title.trim() || [...title.trim()].length > 250}
					>
						{creationError === 'unknown'
							? zh
								? '重试创建'
								: 'Retry creation'
							: localize('misc.create', zh ? '创建' : 'Create')}
					</button>{/if}
			{/if}
		{/snippet}
	</Modal>
{/if}
{#if searching}
	<Modal
		{lang}
		title={zh ? '筛选日期和录音' : 'Date and recording filters'}
		kicker={zone}
		close={() => (searching = false)}
	>
		<div class="criteria">
			<label class="field">
				{zh ? '时间依据' : 'Date field'}<select bind:value={form.time_field}>
					<option value="recorded">{zh ? '录音采集时间' : 'Recorded'}</option><option
						value="latest_recording"
					>
						{zh ? '最后一次录音' : 'Last recording'}
					</option>
					<option value="activity">{zh ? '笔记更新时间' : 'Last edit'}</option><option value="created">
						{zh ? '笔记创建时间' : 'Created'}
					</option>
				</select>
			</label>
			<label class="field">
				{zh ? '第一天' : 'First day'}<input
					type="date"
					min="1970-01-01"
					max="9998-12-30"
					bind:value={form.first}
				/>
			</label>
			<label class="field">
				{zh ? '最后一天（含当天）' : 'Last day, inclusive'}<input
					type="date"
					min={form.first}
					max="9998-12-30"
					bind:value={form.last}
				/>
			</label>
			<label class="field">
				{zh ? '时段（限单日）' : 'Time of day (one date only)'}<select bind:value={form.part}>
					<option value="">{zh ? '不限' : 'Any time'}</option><option value="morning">
						{zh ? '上午' : 'Morning'}
					</option><option value="afternoon">{zh ? '下午' : 'Afternoon'}</option><option value="evening">
						{zh ? '晚上' : 'Evening'}
					</option>
				</select>
			</label>
			{#if ['recorded', 'latest_recording'].includes(form.time_field)}
				<label class="field">
					{zh ? '分段包含的原话' : 'Phrase within a segment'}<input type="text" bind:value={form.phrase} />
				</label>
				<p class="hint">
					{zh
						? '只会找到有采集时间的分段。输入最多 120 个字，不含通配符。'
						: 'Matches only segments with known capture times. Up to 120 characters, no wildcards.'}
				</p>{/if}
			<p class={query ? 'hint' : 'issue'}>
				{zh
					? '可搜索同一时区内连续 1 至 31 天。选定时段时，起止日应相同。'
					: 'Choose 1–31 consecutive days. Select a single day to filter by time.'}
			</p>
		</div>
		{#snippet footer()}<button
				class="action"
				onclick={() => {
					lookup = undefined
					searching = false
					page = 1
				}}
			>
				{zh ? '清除' : 'Clear'}
			</button>
			<button class="action solid" disabled={!query} onclick={apply}>
				{zh ? '应用' : 'Apply'}
			</button>{/snippet}
	</Modal>
{/if}

<style>
	.notebook {
		display: flex;
		flex: 1;
		min-width: 0;
		min-height: 0;
		container: notes / inline-size;
	}
	.library,
	.desk {
		min-width: 0;
		min-height: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}
	.library {
		background: var(--surface);
		width: min(41cqw, clamp(16rem, 24cqw, 22rem));
		border-right: 1px solid var(--line);
	}
	header,
	footer,
	.toolbar,
	.search {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	header,
	footer {
		flex-wrap: wrap;
		justify-content: space-between;
		padding: 11px 12px;
	}
	h1 {
		font: 770 1.28rem var(--display);
		margin: 0;
	}
	.digits {
		color: var(--muted);
	}
	.toolbar {
		padding: 0 10px 10px;
		border-bottom: 1px solid var(--line);
	}
	.search {
		flex: 1;
		min-width: 0;
		border: 1px solid var(--line);
		padding-left: 9px;
		color: var(--muted);
	}
	.search input {
		flex: 1;
		border: 0;
		background: transparent;
		color: var(--ink);
		font-size: 0.86rem;
		height: 36px;
	}
	.search input::placeholder {
		color: var(--muted);
		opacity: 1;
	}
	[aria-pressed='true'] {
		color: var(--blue);
		background: var(--paper);
	}
	.criterion {
		justify-content: space-between;
		width: 100%;
		font-size: 0.78rem;
		color: var(--blue);
	}
	.directory {
		overflow: auto;
		overscroll-behavior: contain;
		flex: 1;
	}
	@media (max-height: 450px) {
		.directory .stage {
			min-height: 0;
			padding: 10px 12px;
			gap: 6px;
		}
	}
	.directory > a {
		display: grid;
		gap: 6px;
		padding: 14px 16px;
		text-decoration: none;
		border-bottom: 1px solid var(--dim);
		font-size: 0.91rem;
		overflow-wrap: anywhere;
		transition: background 0.15s;
	}
	.scopes {
		display: grid;
		grid-template-columns: 0.66fr 1.08fr 0.92fr 1.12fr;
		margin: 0 11px 9px;
		padding: 3px;
		background: var(--paper);
		border: 1px solid var(--line);
		border-radius: 6px;
	}
	.scopes button {
		padding: 5px 1px;
		min-height: 32px;
		font-size: 0.75rem;
		font-weight: 580;
		color: var(--muted);
		border-radius: 4px;
	}
	.scopes button:hover {
		color: var(--blue);
	}
	.scopes button[aria-pressed='true'] {
		background: var(--surface);
		color: var(--ink);
		font-weight: 750;
		box-shadow: 0 1px 3px #14213618;
	}
	@media (pointer: coarse) {
		.scopes button {
			min-height: 44px;
		}
	}
	.authors {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 0.75rem;
		color: var(--blue);
	}
	.authors span {
		flex-shrink: 0;
	}
	.authors .by {
		color: var(--muted);
		flex-shrink: 1;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.authors .by::before {
		content: '·';
		padding-right: 5px;
	}
	.directory > a[aria-current='page'] {
		box-shadow: inset 4px 0 0 var(--blue);
		background: var(--paper);
	}
	.directory > a:hover {
		background: var(--dim);
	}
	.directory > a:focus-visible {
		outline-offset: -3px;
	}
	.directory strong,
	.directory p {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		margin: 0;
	}
	.directory p,
	.tip,
	small {
		font-size: 0.79rem;
		line-height: 1.55;
		color: var(--muted);
	}
	.directory small {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	small :global(svg) {
		margin-right: 5px;
	}
	.directory > p {
		margin: 12px;
	}
	footer {
		padding: 4px 10px;
		border-top: 1px solid var(--line);
	}
	.desk {
		position: relative;
		flex: 1;
		background: radial-gradient(var(--line) 0.65px, transparent 0.7px) 0 0/14px 14px;
	}
	.start {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		margin-top: 1rem;
	}
	.start input {
		flex-shrink: 0;
		margin: 2px 0;
	}
	.start small,
	.voice small {
		display: block;
		color: var(--muted);
		font-size: 0.79rem;
		line-height: 1.55;
	}
	.voice {
		display: none;
	}
	.directory > a.pinned {
		background: linear-gradient(120deg, color-mix(in srgb, var(--accent) 11%, var(--surface)), transparent);
	}
	.directory > a.pinned:hover {
		background: var(--dim);
	}
	.directory > a.pinned[aria-current='page'] {
		background: var(--paper);
	}
	.directory strong :global(svg) {
		margin-right: 5px;
	}
	@container notes (min-width:861px) {
		.notebook.focused .library {
			display: none;
		}
	}

	.criteria {
		display: grid;
		gap: 12px;
	}
	@container notes (width < 861px) {
		.library {
			width: 100%;
			border: 0;
		}
		.notebook.has-note .library,
		.notebook:not(.has-note) .desk {
			display: none;
		}
		.search input {
			height: 42px;
			font-size: max(16px, 1rem);
		}
		.voice {
			display: flex;
			align-items: center;
			text-align: left;
			gap: 8px;
			margin: 0 10px 10px;
			padding: 4px 12px 4px 5px;
			background: linear-gradient(115deg, var(--dim), var(--paper));
			border: 1px solid var(--line);
			border-left: 4px solid var(--accent);
		}
		.voice:hover {
			border-color: var(--ink);
		}
		.voice :global(svg) {
			margin-left: auto;
			flex: none;
		}
		.icon {
			display: block;
			width: 4.7rem;
			height: 3.85rem;
			flex: none;
			background: url('./field-recorder-sm.webp') center / contain no-repeat;
		}
		@media (max-height: 520px) {
			.voice {
				display: none;
			}
		}
	}
</style>
