<script lang="ts">
	import { cameraAccept, cameraCandidate, cameraHint } from '../core/cameraPhoto'
	import { localize } from '../i18n/messages.svelte'
	import Deferred from '../shell/Deferred.svelte'
	import { openView } from '../core/viewLoader'
	import { onDestroy, onMount, tick, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowUpFromLine,
		ArrowRight,
		ChevronDown,
		LayoutGrid,
		List,
		LockKeyhole,
		FolderOpen,
		FolderInput,
		RotateCcw,
		Check,
		Pin,
		PinOff,
		RefreshCw,
		Search,
		SlidersHorizontal,
		Inbox,
		Images,
		PackageOpen,
		Link2,
		ChartPie,
		SquareCheck,
		Square,
		Trash2,
		X,
	} from '@lucide/svelte'
	import type { DriveFile } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import { readPreference } from '../shell/prefs'
	import { displayPreference } from '../core/displayPreference'
	import { zoneFor } from '../history/dates'
	import { directoryQuery, invalidateDrive } from './service'
	import {
		criteria,
		boundedText,
		nativeCategories,
		entry,
		pathFor,
		pageSize,
		formatDate,
		sourceCaption,
		originKinds,
		originKind,
		originName,
		legacyChatScope,
		positive,
		size,
		failure,
		explain,
		actions,
		trashed,
		type Action,
		type Entry,
		type Reason,
		type Scope,
		type Filter,
	} from './model'
	import { holdToSelect } from './hold'
	import { previews } from './previews'
	import Pager from './Pager.svelte'
	import DriveTabs from './DriveTabs.svelte'
	import TypeSelect from './TypeSelect.svelte'
	import Handoff from './Handoff.svelte'
	import Categories from './Categories.svelte'
	import Thumb from './Thumb.svelte'
	import Inspector from './Inspector.svelte'
	import FirstUpload from './FirstUpload.svelte'
	import Selection from './Selection.svelte'
	import './controls.css'

	let {
		nav,
		session,
		lang,
		images = false,
		multiple = false,
		onpick,
		onclose,
	}: {
		nav?: Navigation
		session: Session
		lang: Lang
		images?: boolean
		multiple?: boolean
		onpick?: (files: DriveFile[]) => Promise<void>
		onclose?: () => void
	} = $props()
	const emptyResultsId = $props.id()
	let picker = $derived(!!onpick)
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let local = $state.raw(criteria(new URLSearchParams()))
	let filter = $derived(nav ? criteria(nav.url.searchParams) : { ...local, images: images || local.images })
	let scope = $derived(nav?.url.href ?? pathFor(filter))
	let trash = $derived(filter.mode === 'trash')
	let canUpload = $derived(!picker || !trash)
	let title = $derived(picker ? (zh ? '从网盘选择' : 'Choose from Drive') : zh ? '我的网盘' : 'My Drive')
	let options = $derived<Action[]>(trash ? ['restore'] : [
		'pin', 'unpin', 'category', filter.mode === 'temporary' ? 'unstage' : 'stage', 'trash',
	])
	let q = $state('')
	let timer: ReturnType<typeof setTimeout>
	let composing = false
	let choosing = $state(false)
	let categoryButton = $state<HTMLButtonElement>()
	let clearEmptyFilters = $state<HTMLButtonElement>()
	let body = $state<HTMLElement>()
	let fileInput = $state<HTMLInputElement>()
	let originSelect = $state<HTMLSelectElement>()
	let drag = $state(false)
	let depth = 0
	const layoutPreference = untrack(() =>
		displayPreference(session, 'drive.layout', ['grid', 'list'] as const,
			readPreference('drive-layout', ['grid', 'list'] as const, 'grid')),
	)
	let layout = $state(layoutPreference.load())
	onMount(() => layoutPreference.watch((value) => (layout = value)))
	const hold = holdToSelect()
	onDestroy(hold.cancel)
	onMount(() => previews(session).mount())
	let manage = $state(false)
	let batch = $state<Action>()
	let files = $state.raw<File[]>()
	let detail = $state.raw<Entry>()
	let legacyChat = $state(false)
	let legacyButton = $state<HTMLButtonElement>()
	let selected = $state.raw<Entry[]>([])
	let selecting = $derived(picker ? multiple : manage)
	let busy = $state(false)
	let error = $state<Reason>()
	let pageFocus = $state<{ path: string; control: string }>()
	let fileFocus = $state<{ scope: string; file?: number; action?: Action }>()
	let prior = $state('')
	let active = $derived(
		filter.search || filter.type || filter.category || filter.origin || filter.file || (filter.images && !images),
	)
	const request = createQuery(() => directoryQuery(session, filter, !!nav && !picker))
	let records = $derived(request.data?.files ?? [])
	let legacyCount = $derived(request.isError ? undefined : request.data?.legacy_chat_count)
	let legacyTitle = $derived(localize('drive.legacyChat.title', zh ? '早期聊天图片' : 'Earlier chat images'))
	let inspected = $derived.by(() => {
		const open = detail
		return open && (records.find((item) => item.file_id === open.file_id && item.revision === open.revision) ?? open)
	})
	let emptyTrash = $derived(
		trash && request.isSuccess && !request.isPlaceholderData && request.data?.total === 0,
	)
	let repeatedNames = $derived.by(() => {
		const seen = new Set<string>()
		const repeated = new Set<string>()
		for (const item of records) {
			const name = item.file.name
			if (seen.has(name)) repeated.add(name)
			seen.add(name)
		}
		return repeated
	})
	let total = $derived(request.data?.total)
	let pages = $derived(Math.max(1, Math.ceil((total ?? 0) / pageSize)))
	let categories = $derived(request.data?.categories ?? [])
	let idle = $derived(
		!request.isFetching &&
			!request.isError &&
			!request.isPlaceholderData &&
			!!request.data &&
			!detail &&
			!files &&
			!batch &&
			!busy &&
			q === filter.search,
	)
	let eligible = $derived(
		records.filter(
			(item) =>
				!item.purging &&
				trashed(item) === trash &&
				(!filter.images ||
					item.file.mime?.startsWith('image/') ||
					cameraHint(item.file.mime, item.file.name)),
		),
	)
	let selectedIds = $derived(new Set(selected.map((item) => item.file_id)))
	let stale = $derived(
		selected.some(
			(item) => !eligible.some((other) => other.file_id === item.file_id && other.revision === item.revision),
		),
	)
	let all = $derived(eligible.length > 0 && selected.length === eligible.length && !stale)
	let ready = $derived(idle && !stale && selected.length > 0)

	$effect(() => {
		if (scope !== prior) {
			hold.cancel()
			prior = scope
			choosing = false
			clearTimeout(timer)
			selected = []
			error = undefined
			if (pageFocus?.path !== pathFor(filter)) pageFocus = undefined
			fileFocus = undefined
			manage = false
			batch = undefined
			detail = undefined
			legacyChat = false
			files = undefined
			q = filter.search
			if (body) body.scrollTop = 0
		}
	})
	$effect(() => {
		if (!idle || total === undefined || filter.page <= pages) return
		const returnToRecords = fileFocus?.scope === scope
		const path = change({ page: pages })
		if (returnToRecords) pageFocus = { path, control: 'record' }
	})
	$effect(() => {
		const pending = fileFocus
		if (!pending || request.isFetching || (total !== undefined && filter.page > pages)) return
		fileFocus = undefined
		if (pending.scope === scope) void restoreFileFocus(pending.file, pending.action)
	})
	onDestroy(() => clearTimeout(timer))
	async function refresh() {
		const started = scope
		selected = []
		error = undefined
		const result = await request.refetch()
		if (result.isSuccess && body?.isConnected && !session.signal.aborted && started === scope)
			previews(session).retryFailed()
	}
	function change(patch: Partial<Filter>) {
		clearTimeout(timer)
		pageFocus = undefined
		const next = { ...filter, page: 1, file: undefined, ...patch }
		const path = pathFor(next)
		selected = []
		error = undefined
		if (nav) nav.go(path, true)
		else local = next
		return path
	}
	function goToPage(page: number) {
		const active = document.activeElement
		const control =
			active instanceof HTMLElement && active.matches(':focus-visible') ? active.dataset.drivePage : undefined
		const path = change({ page })
		if (control) pageFocus = { path, control }
	}
	// A cold page has no pager until the total arrives. Restore a keyboard
	// user's place only if they have not already moved to another control.
	$effect(() => {
		if (!pageFocus || pathFor(filter) !== pageFocus.path || (!idle && !request.isError)) return
		const { control } = pageFocus
		pageFocus = undefined
		if (document.activeElement !== document.body || !body?.parentElement) return
		const next =
			control === 'record'
				? body.querySelector<HTMLElement>('.record:enabled')
				: (body.parentElement.querySelector<HTMLElement>(`[data-drive-page="${control}"]:enabled`) ??
					body.parentElement.querySelector<HTMLElement>('footer [data-drive-page="number"]:enabled'))
		const fallback =
			next ??
			body.querySelector<HTMLElement>('button:enabled') ??
			(emptyTrash ? selectedTrashButton() : undefined)
		fallback?.focus()
	})
	function clear(mode: Scope = 'all') {
		if (mode === 'team') {
			clearTimeout(timer)
			nav?.go('/drive?view=team')
			return
		}
		q = ''
		change({ ...criteria(new URLSearchParams(), images), mode })
	}
	function selectedTrashButton() {
		return body?.parentElement?.querySelector<HTMLButtonElement>('.modes button[aria-pressed="true"]:enabled')
	}
	function clearEmpty() {
		if (emptyTrash && document.activeElement === clearEmptyFilters) selectedTrashButton()?.focus()
		clear(filter.mode)
	}
	function clearOrigin(event: MouseEvent) {
		if (document.activeElement === event.currentTarget) originSelect?.focus({ preventScroll: true })
		change({ origin: undefined, file: filter.file })
	}
	async function closeCategories(category?: string) {
		choosing = false
		if (category !== undefined && category !== filter.category) change({ category })
		await tick()
		if (document.activeElement === document.body) categoryButton?.focus({ preventScroll: true })
	}
	function search(text: string) {
		clearTimeout(timer)
		selected = []
		q = composing ? text : boundedText(text, 255)
		if (!composing) timer = setTimeout(() => change({ search: q }), 240)
	}
	function style(value: 'grid' | 'list') {
		layout = layoutPreference.save(value)
	}
	function toggle() {
		manage = !manage
		selected = []
	}
	function allFiles() {
		if (!idle) return
		selected = all ? [] : eligible.map(entry)
	}
	function flip(item: Entry) {
		if (!idle || !eligible.includes(item)) return
		selected = selectedIds.has(item.file_id)
			? selected.filter((v) => v.file_id !== item.file_id)
			: [...selected, entry(item)]
	}
	function startHold(e: PointerEvent, item: Entry) {
		const card = e.currentTarget as HTMLButtonElement
		hold.start(
			e,
			item.file_id,
			picker || selecting || !idle || !eligible.includes(item)
				? undefined
				: () => {
						if (!idle || selecting || !eligible.includes(item)) return false
						manage = true
						selected = [entry(item)]
						void tick().then(() => {
							if (card.isConnected && selectedIds.has(item.file_id))
								card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
						})
						return true
					},
		)
	}
	function open(item: Entry) {
		if (!idle) return
		if (selecting) flip(item)
		else if (onpick) void choose([entry(item)])
		else detail = entry(item)
	}
	async function restoreFileFocus(file?: number, action?: Action) {
		const started = scope
		const owner = session
		await tick()
		if (
			started !== scope ||
			owner !== session ||
			owner.signal.aborted ||
			detail ||
			batch ||
			files ||
			!body?.isConnected ||
			document.activeElement !== document.body
		)
			return
		// A list refresh temporarily disables both the file buttons and the batch commands.
		if (request.isFetching && (trash || action)) {
			fileFocus = { scope: started, file, action }
			return
		}
		const previous =
			file === undefined ? null : body.querySelector<HTMLButtonElement>(`[data-file="${file}"]:enabled`)
		const opener = action
			? body.parentElement?.querySelector<HTMLButtonElement>(`[data-drive-action="${action}"]:enabled`)
			: undefined
		const next =
			opener ??
			previous ??
			body.querySelector<HTMLButtonElement>('.record:enabled') ??
			(emptyTrash ? (active ? clearEmptyFilters : selectedTrashButton()) : undefined)
		next?.focus()
	}
	function closeDetail() {
		const file = detail?.file_id
		detail = undefined
		if (trash) fileFocus = { scope, file }
		else void restoreFileFocus(file)
	}
	async function closeLegacyChat() {
		const owner = session
		const opener = legacyButton
		legacyChat = false
		await tick()
		if (!legacyChat && !owner.signal.aborted && owner === session && document.activeElement === document.body)
			opener?.focus({ preventScroll: true })
	}
	function closeBatch(reset: boolean, inspect?: Entry) {
		const action = batch
		batch = undefined
		if (reset) {
			manage = false
			selected = []
		}
		detail = inspect
		if (inspect) return
		if (!reset) void restoreFileFocus(undefined, action)
		else if (trash) fileFocus = { scope }
	}
	async function choose(items: Entry[]) {
		if (!idle || !onpick || !items.length || stale || items.some((item) => item.purging || trashed(item)))
			return
		busy = true
		error = undefined
		const started = scope
		try {
			await onpick(items)
		} catch (err) {
			if (!session.signal.aborted && started === scope) {
				error = failure(err)
				selected = []
				await invalidateDrive(session)
			}
		} finally {
			busy = false
		}
	}
	function stage(newFiles: File[]) {
		if (!canUpload || busy || detail || batch || files) return
		const valid = images
			? newFiles.filter((f) => f.type.startsWith('image/') || cameraCandidate(f))
			: newFiles
		if (valid.length) {
			clearTimeout(timer)
			files = valid
			selected = []
			manage = false
		}
	}
	function dragFiles(e: DragEvent) {
		return canUpload && !busy && !files && !detail && !batch && e.dataTransfer?.types.includes('Files')
	}
	function enter(e: DragEvent) {
		if (!dragFiles(e)) return
		e.preventDefault()
		depth++
		drag = true
	}
	function leave() {
		if (--depth <= 0) {
			drag = false
			depth = 0
		}
	}
	function drop(e: DragEvent) {
		if (!dragFiles(e)) return
		e.preventDefault()
		drag = false
		depth = 0
		stage(Array.from(e.dataTransfer?.files ?? []))
	}
</script>

<div
	class={['drive-ui browser', { picker }]}
	{@attach hold.capture}
	role="region"
	aria-label={title}
	ondragenter={enter}
	ondragleave={leave}
	ondragover={(e) => {
		if (dragFiles(e)) e.preventDefault()
	}}
	ondrop={drop}
>
	<header>
		<div class="mast">
			<div class="brand">
				<div class="kicker digits">A / 06<span></span> ASSET LIBRARY</div>
				<h1>{title}</h1>
			</div>
			<div class="meter">
				<div>{zh ? '网盘总占用' : 'Storage used'}</div>
				<b>{size(request.data?.bytes)}</b>
			</div>
			<span class="space"></span>
			{#if !picker}
				{#if nav}
					<button
						class="action frame disk-control"
						disabled={busy}
						title={zh ? '存储空间' : 'Storage'}
						aria-label={zh ? '存储空间' : 'Storage'}
						onclick={() => nav?.go('/user/settings/storage')}
					>
						<ChartPie size={16} /><span>{zh ? '存储空间' : 'Storage'}</span>
					</button>
				{/if}
				{#if manage || records.length}
					<button class="action frame manage" aria-pressed={manage} disabled={busy} onclick={toggle}>
						<SquareCheck size={16} />{manage ? (zh ? '退出多选' : 'Cancel') : zh ? '多选管理' : 'Select'}
					</button>
				{/if}
			{/if}
			{#if canUpload}
				<input
					type="file"
					hidden
					bind:this={fileInput}
					multiple
					accept={images ? 'image/*,' + cameraAccept : undefined}
					onchange={(e) => {
						stage(Array.from(e.currentTarget.files ?? []))
						e.currentTarget.value = ''
					}}
				/>
				<button class="action highlight add" disabled={busy} onclick={() => fileInput?.click()}>
					<ArrowUpFromLine size={17} />{zh ? '上传' : 'Upload'}
				</button>
			{/if}
			{#if picker}<button
					class="icon-key"
					disabled={busy}
					aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
					onclick={onclose}
				>
					<X size={20} />
				</button>{/if}
		</div>
		<DriveTabs
			{zh} {picker} disabled={busy} mode={filter.mode}
			change={clear} emptyTrash={emptyTrash && !active ? emptyResultsId : undefined}
		/>
		<div class="bar">
			<div class="tools">
				<label class="search">
					<Search size={16} /><input
						aria-label={zh ? '搜索文件名' : 'Search files'}
						type="search"
						placeholder={zh ? '搜索' : 'Find'}
						value={q}
						maxlength="510"
						disabled={busy}
						oninput={(e) => {
							search(e.currentTarget.value)
							if (!composing && q !== e.currentTarget.value) e.currentTarget.value = q
						}}
						oncompositionstart={() => (composing = true)}
						oncompositionend={(e) => {
							composing = false
							search(e.currentTarget.value)
						}}
					/>
				</label>
				{#if categories.length > nativeCategories || choosing}
					<button
						type="button"
						class="action frame choose-category"
						aria-label={zh ? '选择分类' : 'Choose category'}
						aria-haspopup="dialog"
						title={filter.category || (zh ? '全部分类' : 'All categories')}
						disabled={busy}
						bind:this={categoryButton}
						onclick={() => (choosing = true)}
					>
						<bdi>{filter.category || (zh ? '全部分类' : 'Categories')}</bdi><ChevronDown size={15} />
					</button>
					{#if choosing}
						<Categories
							{lang}
							values={categories}
							current={filter.category}
							pick={closeCategories}
							close={closeCategories}
						/>
					{/if}
				{:else}
					<select
						aria-label={zh ? '分类' : 'Category'}
						value={filter.category}
						disabled={busy}
						onchange={(e) => change({ category: e.currentTarget.value })}
					>
						<option value="">{zh ? '全部分类' : 'Categories'}</option>
						{#if filter.category && !categories.includes(filter.category)}<option value={filter.category}>
								{filter.category}
							</option>{/if}
						{#each categories as c}<option value={c}>{c}</option>{/each}
					</select>{/if}
				{#if !images}
					<TypeSelect {zh} disabled={busy} value={filter.type ?? (filter.images ? 'image' : undefined)}
						select={(type) => change({ type, images: false })} />
				{/if}
				{#if !picker}
					<label
						class={['icon-key', 'origin-filter', { active: filter.origin }]}
						title={localize('drive.origin', zh ? '上传来源' : 'Upload source')}
					>
						<SlidersHorizontal size={16} aria-hidden="true" />
						<select
							bind:this={originSelect}
							aria-label={localize('drive.origin', zh ? '上传来源' : 'Upload source')}
							value={filter.origin ?? ''}
							disabled={busy}
							onchange={(e) => change({ origin: originKind(e.currentTarget.value) })}
						>
							<option value="">{localize('drive.allOrigins', zh ? '全部来源' : 'All sources')}</option>
							{#each originKinds as option (option)}
								<option value={option}>{originName(option, zh)}</option>
							{/each}
						</select>
					</label>
				{/if}
			</div>
			<div class="views">
				<button
					class="icon-key"
					aria-label={zh ? '网格视图' : 'Grid view'}
					title={zh ? '网格视图' : 'Grid view'}
					aria-pressed={layout === 'grid'}
					onclick={() => style('grid')}
				>
					<LayoutGrid size={16} />
				</button>
				<button
					class="icon-key"
					aria-label={zh ? '列表视图' : 'List view'}
					title={zh ? '列表视图' : 'List view'}
					aria-pressed={layout === 'list'}
					onclick={() => style('list')}
				>
					<List size={17} />
				</button>
				<button
					class="icon-key"
					aria-label={zh ? '刷新' : 'Refresh'}
					title={zh ? '刷新' : 'Refresh'}
					disabled={busy || request.isFetching}
					onclick={refresh}
				>
					<RefreshCw size={15} />
				</button>
			</div>
		</div>
		{#if !selecting && (trash || filter.file || filter.origin)}
			<div class="strip">
				{#if filter.file}<button class="action" onclick={() => change({})}>
						#{filter.file}
						<X size={15} />
					</button>{/if}
				{#if filter.origin}<button
						class="action"
						aria-label={localize('drive.clearOrigin', zh ? '清除上传来源筛选' : 'Clear upload source filter') + ' · ' + originName(filter.origin, zh)}
						onclick={clearOrigin}
					>
						{originName(filter.origin, zh)}
						<X size={15} />
					</button>{/if}
				{#if trash}
					{const instructions = $derived(
						zh
							? '回收站仍占空间。永久删除前须核对引用并输入完整文件名。'
							: 'Trash uses storage. Check references and type the file name to permanently delete.',
					)}
					<span class="trash-instructions">{instructions}</span>
					<details class="trash-rules">
						<summary>{zh ? '回收站仍占空间 · 删除规则' : 'Trash uses storage · Deletion rules'}</summary>
						<p>{instructions}</p>
					</details>
				{/if}
			</div>
		{/if}
	</header>
	{#if error}<p class="issue" role="alert">{explain(error, lang)}</p>{/if}
	<div class={['results', { rows: layout === 'list' }]} bind:this={body} aria-busy={request.isFetching}>
		{#if nav && !picker && !selecting && legacyChatScope(filter) && positive(legacyCount)}
			<button
				class="action frame legacy-chat"
				aria-haspopup="dialog"
				bind:this={legacyButton}
				onclick={() => (legacyChat = true)}
			>
				<Images size={17} />{legacyTitle}<span class="digits">{legacyCount.toLocaleString(lang)}</span>
			</button>
		{/if}
		{#if filter.mode === 'temporary'}
			<p class="notice shelf">
				{zh ? '暂存方便稍后使用。取消暂存会保留原件，文件不会到期自动删除。' : 'Keep files here for later. They never expire. Removing the temporary flag keeps the original.'}
			</p>
		{:else if filter.mode === 'orphan'}
			<p class="notice shelf">
				{zh ? '这些文件当前没有引用。删除前会再次核对任务、历史版本、会话和其他使用位置。' : 'No references found. Tasks, versions, conversations and other uses are checked again before removal.'}
			</p>
		{:else if !picker && !trash}
			<details class="access">
				<summary>
					<LockKeyhole size={14} />
					{zh ? '只有你能浏览自己的网盘。' : 'Your drive is private.'}
					<ChevronDown size={16} />
				</summary>
				<p class="hint">
					{zh
						? '把文件用作附件、封面、插图或头像后，能查看相应任务、项目、星图或个人资料的人也能查看该文件。你可以在文件详情里核对使用位置。'
						: 'People who can see a task, project, Compass space or profile can view the files you display there. Open a file’s details to check where it’s used.'}
				</p>
			</details>
		{/if}
		{#if request.isError}
			<div class="stage" role="alert">
				<p class="issue">{explain(failure(request.error, false), lang)}</p>
				<button class="action frame" onclick={() => request.refetch()}>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			</div>
		{:else if request.isPending}
			<div class="stage">
				<div class="tape"></div>
				<p role="status">{filter.mode === 'orphan'
					? (zh ? '正在核对任务、星图、历史版本和会话引用…' : 'Checking tasks, Compass, versions and chat references…')
					: (zh ? '正在读取文件目录…' : 'Loading files…')}</p>
			</div>
		{:else if !records.length && !picker && !active && filter.mode === 'all'}
			<FirstUpload {zh} {busy} choose={() => fileInput?.click()} />
		{:else if !records.length}
			<div class="stage">
				<div><FolderOpen size={42} strokeWidth={1.4} /></div>
				<h2 id={emptyTrash ? emptyResultsId : undefined}>
					{active
						? zh
							? '没有匹配的文件'
							: 'No results'
						: trash
							? zh
								? '回收站为空'
								: 'Trash is empty'
							: filter.mode === 'pinned'
								? zh
									? '暂无置顶文件'
									: 'Nothing pinned'
								: zh
									? '还没有文件'
									: 'No files yet'}
				</h2>
				{#if active}<button
						bind:this={clearEmptyFilters}
						class="action frame"
						aria-describedby={emptyTrash ? emptyResultsId : undefined}
						onclick={clearEmpty}
					>
						{localize('filters.clear', zh ? '清除筛选' : 'Clear filters')}
					</button>
				{:else if filter.mode === 'pinned' && !picker}<p class="hint">
						{zh ? '可在文件详情中置顶。' : 'Pin files in Details.'}
					</p>{/if}
			</div>
		{:else}
			<ul class="library">
				{#each records as item (item.file_id)}
					{const checked = $derived(selectedIds.has(item.file_id))}
					{const disabled = $derived(!idle || ((selecting || picker) && !eligible.includes(item)))}
					{const reference = $derived(String(item.file_id).padStart(5, '0'))}
					<li class={{ checked }}>
						<button
							class="record"
							type="button"
							{disabled}
							aria-pressed={selecting ? checked : undefined}
							aria-label={repeatedNames.has(item.file.name)
								? `${item.file.name} · ${zh ? '文件编号' : 'File number'} ${reference}`
								: item.file.name}
							title={item.file.name}
							data-file={item.file_id}
							onpointerdown={(e) => startHold(e, item)}
							onpointermove={hold.move}
							onpointerup={hold.cancel}
							onpointercancel={hold.cancel}
							oncontextmenu={(e) => {
								if (hold.active(item.file_id)) e.preventDefault()
							}}
							onclick={() => open(item)}
						>
							<span class="sample"><Thumb {session} {item} compact={layout === 'list'} /></span>
							<span class="ref digits">{reference}</span>
							<span class="name" dir="auto">{item.file.name}</span>
							<span class="category" title={[sourceCaption(item, zh), item.category].filter(Boolean).join(' · ')}>
								{#if item.in_use}<Link2 size={13} aria-label={zh ? '使用中' : 'In use'} />{/if}
								{#if item.temporary}<Inbox size={13} aria-label={zh ? '暂存' : 'Temporary'} />{/if}
								{sourceCaption(item, zh)}{item.category ? ' · ' + item.category : ''}
							</span>
							<span class="meta">{size(item.file.size)}</span><time>
								{formatDate(trash ? item.trashed_at : item.file.created, lang, zone)}
							</time>
							<span class="right">
								{#if item.purging}<span class="critical">{zh ? '待重试' : 'Retry'}</span>
								{:else if selecting}
									{#if checked}<Check size={18} strokeWidth={3} />{:else}<Square size={19} />{/if}
								{:else if item.pinned}<Pin
										size={15}
										fill="currentColor"
										aria-label={zh ? '已置顶' : 'Pinned'}
									/>
								{:else}<ArrowRight size={16} class="visit" />{/if}
							</span>
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
	{#if !picker && nav}
		<div id="page-network-slot" data-network-slot="main"></div>
	{/if}
	{#if selecting}
		<section class={['bulk', { reviewing: !!batch }]} aria-label={zh ? '多选管理' : 'Selection'}>
			<div class="count">
				<button class="action" disabled={!idle || !eligible.length} aria-pressed={all} onclick={allFiles}>
					{#if all}<SquareCheck size={18} />{:else}<Square size={18} />{/if}{all
						? zh
							? '取消本页'
							: 'Deselect page'
						: zh
							? '全选本页'
							: 'Select page'}
				</button>
				<strong aria-live="polite" aria-atomic="true">
					{zh ? '本页已选' : 'Selected'}
					{selected.length} / {eligible.length}
				</strong>
			</div>
			{#if picker}
				<button class="action highlight" disabled={!ready} onclick={() => choose(selected)}>
					{zh ? '使用所选文件' : 'Use selection'}
				</button>
			{:else}
				<div class={['commands', { restore: trash }]}>
					{#if !trash && nav}
						<Handoff {zh} {nav} {session} items={selected} disabled={!ready} />
					{/if}
					{#each options as action}
						{const Icon = $derived(
							{ pin: Pin, unpin: PinOff, category: FolderInput, stage: Inbox, unstage: PackageOpen, trash: Trash2, restore: RotateCcw }[action],
						)}
						<button
							class={['action', { critical: action === 'trash' }]}
							disabled={!ready}
							aria-label={actions[action][zh ? 0 : 1]}
							data-drive-action={action}
							onclick={() => (batch = action)}
						>
							<Icon size={17} />
							{#if !zh && (action === 'category' || action === 'trash')}
								<span class="long">{actions[action][1]}</span><span class="short">
									{action === 'category' ? 'Category' : 'Trash'}
								</span>
							{:else}{actions[action][zh ? 0 : 1]}{/if}
						</button>
					{/each}
				</div>
			{/if}
			{#if stale}<p class="issue">
					{zh ? '文件已有变更，请重新选择。' : 'Files changed. Reselect them to continue.'}
				</p>{/if}
		</section>
	{/if}
	{#if !selecting || pages > 1 || busy || request.isFetching}
		<footer>
			<span class="digits">
				{total === undefined ? '—' : total.toLocaleString(lang)}
				{zh ? '项' : total === 1 ? 'file' : 'files'}
			</span>
			<span class="space"></span>
			{#if request.isFetching || busy}<span role="status">
					{busy ? (zh ? '正在附加…' : 'Attaching…') : zh ? '读取中…' : 'Loading…'}
				</span>{/if}
			{#if pages > 1}
				<Pager {zh} page={filter.page} {pages} disabled={!idle} go={goToPage} />
			{:else if !picker}<span class="drop-msg">
					{zh ? '拖放文件到此处上传' : 'Drop files here to upload'}
				</span>
				{#if idle && !selecting && eligible.length}<span class="hold-msg">
						{zh ? '长按文件可多选' : 'Touch and hold to select'}
					</span>{/if}
			{/if}
		</footer>
	{/if}
	{#if drag}<div class="overlay">
			<ArrowUpFromLine size={34} />{zh ? '松开以上传到网盘' : 'Drop to upload'}
		</div>{/if}
	{#key scope}
		{#if legacyChat && nav}<Deferred
				{lang}
				title={legacyTitle}
				load={(manual) => openView('drive/LegacyChat', () => import('./LegacyChat.svelte'), manual)}
				close={closeLegacyChat}
			>
				{#snippet children(dialog)}
					<dialog.default {nav} {session} {lang} title={legacyTitle} close={closeLegacyChat} />
				{/snippet}
			</Deferred>{/if}
		{#if inspected && nav}<Inspector
				{session}
				{lang}
				{nav}
				item={inspected}
				{categories}
				onclose={closeDetail}
			/>{/if}
		{#if batch}<Selection
				{nav}
				{session}
				{lang}
				action={batch}
				items={selected}
				{categories}
				onclose={closeBatch}
			/>{/if}
		{#if files}<Deferred
				{lang}
				title={zh ? '上传文件' : 'Upload files'}
				load={() => openView('drive/Uploader', () => import('./Uploader.svelte'))}
				close={() => (files = undefined)}
			>
				{#snippet children(dialog)}<dialog.default
						{nav}
						{session}
						{lang}
						files={files!}
						imagesOnly={images}
						destination={filter.mode === 'temporary' ? 'temporary' : 'drive'}
						onclose={(uploaded) => {
							files = undefined
							if (uploaded.length) clear(filter.mode === 'temporary' ? 'temporary' : 'all')
							else if (q !== filter.search) change({ search: q })
						}}
					/>{/snippet}
			</Deferred>{/if}
	{/key}
</div>

<style>
	.browser {
		container-type: inline-size;
		display: flex;
		flex-direction: column;
		position: relative;
		min-width: 0;
		min-height: 0;
		flex: 1;
		background: var(--paper);
		color: var(--ink);
		isolation: isolate;
	}
	header {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		padding: clamp(10px, 1.65cqw, 22px) clamp(10px, 2.4cqw, 32px) 0;
		background: var(--surface);
		border-bottom: 1px solid var(--ink);
	}
	.mast,
	.bar,
	.meter,
	.tools,
	.search,
	.views,
	footer,
	.bulk,
	.strip,
	.overlay {
		display: flex;
		align-items: center;
	}
	.mast {
		gap: 10px;
		padding-bottom: 8px;
	}
	.kicker {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 0.61rem;
		letter-spacing: 0.08em;
		color: var(--muted);
	}
	.kicker span {
		width: 24px;
		height: 7px;
		background: repeating-linear-gradient(-55deg, var(--ink) 0 2px, transparent 2.5px 4px);
	}
	h1 {
		margin: 0.28em 0 0;
		font: 800 clamp(1.45rem, 3cqw, 2.15rem)/1.15 var(--display);
		letter-spacing: -0.03em;
	}
	h2 {
		margin: 0;
		font: 700 1rem var(--font);
	}
	.space {
		flex: 1;
	}
	.meter {
		flex-direction: column;
		align-items: flex-start;
		gap: 4px;
		padding-inline-start: 18px;
		border-left: 1px solid var(--line);
		margin-left: clamp(6px, 3cqw, 58px);
		color: var(--muted);
		font-size: 0.77rem;
	}
	.meter b {
		font: 650 0.9rem var(--mono);
		letter-spacing: -0.04em;
		color: var(--ink);
	}
	.bar {
		gap: 10px;
		justify-content: space-between;
	}
	.shelf {
		margin: 12px clamp(10px, 2.4cqw, 32px) 2px;
		background: var(--surface);
	}
	.legacy-chat {
		align-self: flex-start;
		flex: none;
		margin: 12px clamp(10px, 2.4cqw, 32px) 2px;
		background: var(--surface);
	}
	.category :global(svg) {
		vertical-align: -2px;
		margin-right: 3px;
	}
	.bar {
		border-top: 1px solid var(--dim);
		min-width: 0;
	}
	.tools {
		margin-inline-start: 0;
		min-width: 0;
		gap: 6px;
		max-width: 44rem;
		flex: 1;
		padding-block: 4px;
	}
	.origin-filter {
		position: relative;
		flex: none;
	}
	.origin-filter.active {
		background: var(--ink);
		color: var(--surface);
	}
	.origin-filter:focus-within {
		outline: 2px solid var(--blue);
		outline-offset: 2px;
	}
	.tools .origin-filter select {
		position: absolute;
		inset: 0;
		width: 100%;
		min-width: 0;
		height: 100%;
		opacity: 0;
		cursor: pointer;
	}
	.tools .choose-category,
	.tools select {
		width: min(27%, 164px);
		min-width: 7rem;
	}
	.tools .choose-category {
		justify-content: space-between;
		font-size: 0.86rem;
	}
	.tools .choose-category bdi {
		flex: 1;
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		text-align: start;
	}
	.search {
		position: relative;
		flex: 1;
		min-width: 0;
	}
	.search :global(svg) {
		position: absolute;
		left: 10px;
		color: var(--muted);
	}
	.search input {
		padding-left: 34px;
		background: var(--paper);
	}
	.icon-key[aria-pressed='true'],
	.manage[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	.strip {
		gap: 8px;
		flex-wrap: wrap;
		font-size: 0.8rem;
		color: var(--muted);
		min-height: 42px;
		padding: 4px 0;
	}
	.strip button {
		background: var(--paper);
	}
	.trash-rules {
		display: none;
	}
	.results {
		overflow: auto;
		overscroll-behavior: contain;
		flex: 1;
		min-height: 0;
		scrollbar-gutter: stable;
		display: flex;
		flex-direction: column;
	}
	.access {
		flex: none;
		padding-inline: clamp(10px, 2.4cqw, 32px);
		font-size: 0.81rem;
		color: var(--muted);
	}
	.access summary {
		display: flex;
		align-items: center;
		gap: 6px;
		width: fit-content;
		cursor: pointer;
		min-height: 38px;
	}
	.access summary::-webkit-details-marker {
		display: none;
	}
	.access[open] summary :global(svg:last-child) {
		transform: rotate(180deg);
	}
	.access p {
		max-width: 68ch;
		padding-bottom: 12px;
	}
	.access + .library {
		padding-top: 0;
	}
	.library {
		margin: 0;
		padding: clamp(10px, 2.4cqw, 32px);
		list-style: none;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr));
		gap: clamp(8px, 1.3cqw, 18px);
	}
	.library li {
		min-width: 0;
		background: var(--surface);
		position: relative;
		border: 1px solid var(--line);
	}
	.library .checked {
		border-color: var(--blue);
		box-shadow: 0 0 0 1px var(--blue);
		background: color-mix(in srgb, var(--blue) 8%, var(--surface));
	}
	.record {
		display: grid;
		width: 100%;
		height: 100%;
		grid-template-columns: 1fr auto;
		grid-template-areas: 'img img' 'name name' 'cat cat' 'meta date';
		text-align: start;
		position: relative;
		align-content: start;
		isolation: isolate;
		min-width: 0;
		line-height: 1.35;
		transition:
			box-shadow 0.16s,
			background-color 0.12s;
		touch-action: manipulation;
		-webkit-touch-callout: none;
		user-select: none;
	}
	.record:active:not(:disabled) {
		background: color-mix(in srgb, var(--blue) 12%, transparent);
		box-shadow: inset 0 0 0 2px var(--blue);
	}
	.record:active:not(:disabled) .sample {
		filter: brightness(0.86);
	}
	.record:disabled {
		opacity: 0.9;
	}
	.sample {
		grid-area: img;
		display: block;
		position: relative;
		aspect-ratio: 1.6;
		border-bottom: 1px solid var(--dim);
		width: 100%;
		overflow: hidden;
	}
	.name {
		grid-area: name;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
		min-height: 2.7em;
		font-weight: 650;
		margin: 10px 12px 0;
	}
	.category {
		grid-area: cat;
		color: var(--blue);
		min-height: 1.35em;
		font-size: 0.8rem;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		margin: 5px 12px 0;
	}
	.meta,
	time {
		font-size: 0.775rem;
		font-variant-numeric: tabular-nums;
		color: var(--muted);
		min-width: 0;
	}
	.meta {
		grid-area: meta;
		margin: 8px 0 10px 12px;
	}
	time {
		grid-area: date;
		margin: 8px 12px 10px 0;
	}
	.ref,
	.right {
		position: absolute;
		background: var(--surface);
		z-index: 1;
	}
	.ref {
		left: 6px;
		bottom: auto;
		top: 6px;
		color: var(--muted);
		font-size: 0.62rem;
		padding: 4px 5px;
	}
	.right {
		right: 6px;
		top: 6px;
		height: 28px;
		display: grid;
		place-items: center;
		min-width: 28px;
	}
	.right:has(:global(.visit)) {
		opacity: 0;
	}
	.checked .right {
		background: var(--blue);
		color: var(--surface);
	}
	.rows .library {
		display: block;
		padding-block: 12px;
	}
	.rows li + li {
		margin-top: -1px;
	}
	.rows .checked {
		z-index: 1;
	}
	.rows .record {
		grid-template-columns: 4rem 48px minmax(0, 2fr) minmax(0, 1fr) 6rem 7rem auto;
		grid-template-areas: 'ref img name cat meta date right';
		align-items: center;
		gap: 14px;
		padding: 8px 14px;
	}
	.rows .sample {
		aspect-ratio: 1;
		border: 0;
	}
	.rows .ref,
	.rows .right {
		position: static;
		background: none;
	}
	.rows .ref {
		grid-area: ref;
	}
	.rows .right {
		grid-area: right;
	}
	.rows .checked .right {
		color: var(--surface);
		background: var(--blue);
	}
	.checked .right :global(svg) {
		animation: mark 0.16s var(--ease);
	}
	@keyframes mark {
		from {
			transform: scale(0.62);
		}
	}
	.rows .record > span,
	.rows time {
		margin: 0;
	}
	.rows .name {
		min-height: 0;
	}
	.rows .meta {
		text-align: right;
	}
	footer {
		flex-wrap: wrap;
		row-gap: 2px;
		border-top: 1px solid var(--line);
		gap: 10px;
		color: var(--muted);
		padding: 2px clamp(10px, 2.4cqw, 32px);
		min-height: 38px;
		font-size: 0.8rem;
	}
	.bulk {
		justify-content: space-between;
		gap: 4px;
		background: var(--surface);
		border-top: 2px solid var(--ink);
		padding: 6px clamp(10px, 2.4cqw, 32px);
		flex-wrap: wrap;
		flex-shrink: 0;
	}
	.bulk.reviewing {
		visibility: hidden;
	}
	.bulk .issue {
		flex-basis: 100%;
	}
	.commands { flex-wrap: wrap; min-width: 0; }
	.count,
	.commands {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.count strong {
		font-variant-numeric: tabular-nums;
		font-size: 0.875rem;
		color: var(--blue);
	}
	.bulk .action {
		padding: 7px 10px;
	}
	.commands .critical {
		margin-inline-start: 5px;
		border-inline-start: 1px solid var(--line);
	}
	.short {
		display: none;
	}
	.issue {
		margin: 8px 12px;
	}
	.overlay {
		position: absolute;
		inset: 10px;
		z-index: 5;
		pointer-events: none;
		justify-content: center;
		flex-direction: column;
		gap: 12px;
		background: color-mix(in srgb, var(--surface) 93%, transparent);
		border: 2px dashed var(--blue);
		color: var(--blue);
		font-size: 1.15rem;
		font-weight: 700;
	}
	@media (hover: hover) {
		.record:not(:disabled):hover {
			box-shadow: inset 0 -3px 0 var(--ink);
		}
		.record:not(:disabled):hover .name {
			color: var(--blue);
		}
		.record:not(:disabled):hover .right {
			opacity: 1;
		}
	}
	.hold-msg {
		display: none;
	}
	@media (max-height: 450px) {
		.browser:not(.picker) {
			overflow: auto;
			overscroll-behavior: contain;
		}
		.browser:not(.picker) .results {
			min-height: min(128px, 42dvh);
		}
		.browser:not(.picker) .results > .stage[role='alert'] {
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			justify-content: center;
			min-height: 0;
			margin: 0;
			padding-block: 8px;
		}
		.mast {
			padding-bottom: 6px;
		}
		.mast h1 {
			margin: 0;
		}
		.mast .kicker,
		.mast .meter {
			display: none;
		}
		.strip {
			padding-block: 0;
		}
		.trash-instructions {
			display: none;
		}
		.trash-rules {
			display: block;
			min-width: 0;
		}
		.trash-rules summary {
			cursor: pointer;
			min-height: 44px;
			padding-block: 7px;
		}
		.trash-rules p {
			margin: 0 0 8px;
		}
		.browser:not(.picker) .library {
			padding-block-start: 8px;
		}
	}
	@media (pointer: coarse) {
		.hold-msg {
			display: inline;
		}
		.drop-msg {
			display: none;
		}
	}
	@container (max-width:885px) {
		.disk-control span {
			display: none;
		}
		.mast .disk-control.action {
			padding: 0;
			min-width: 44px;
			min-height: 44px;
			justify-content: center;
		}

		.rows .record {
			grid-template-columns: 48px minmax(0, 2fr) minmax(0, 1fr) 5rem 6rem auto;
			grid-template-areas: 'img name cat meta date right';
		}
		.rows .ref {
			display: none;
		}
	}
	@container (max-width:630px) {
		.meter,
		.kicker {
			display: none;
		}
		h1 {
			margin: 0;
			font-size: 1.35rem;
		}
		.mast {
			gap: 5px;
			padding-bottom: 6px;
		}
		.mast .action,
		.bulk .action {
			padding: 5px 8px;
			gap: 5px;
			font-size: 0.813rem;
		}
		.views .icon-key {
			min-width: 44px;
			padding-inline: 1px;
		}
		.library {
			grid-template-columns: repeat(auto-fill, minmax(min(100%, 10rem), 1fr));
		}
		.name,
		.category {
			margin-left: 8px;
			margin-right: 8px;
		}
		.name {
			font-size: 0.875rem;
		}
		.meta {
			margin-left: 8px;
		}
		time {
			margin-right: 8px;
		}
		time,
		.meta {
			font-size: 0.72rem;
		}
		.rows .record {
			grid-template-columns: 48px minmax(0, 1fr) auto auto;
			grid-template-areas: 'img name name right' 'img cat meta date';
			padding: 8px;
			gap: 3px 8px;
		}
		.rows .category {
			font-size: 0.74rem;
		}
		.rows .right {
			justify-self: end;
		}
		.bulk {
			gap: 0;
			padding: 0 10px 5px;
		}
		.count {
			justify-content: space-between;
			flex: 1;
			gap: 10px;
		}
		.count .action {
			padding-inline: 0;
		}
		.count strong {
			margin-right: 6px;
		}
		.commands {
			display: grid;
			grid-template-columns: repeat(5, minmax(0, 1fr));
			width: 100%;
			gap: 0;
			padding-top: 4px;
			border-top: 1px solid var(--line);
		}
		.commands :global(.handoff) {
			grid-column: 1/-1;
			min-height: 36px;
		}
		.commands.restore {
			grid-template-columns: 1fr;
		}
		.commands .action {
			padding: 3px 1px;
			min-height: 46px;
			flex-direction: column;
			gap: 4px;
			line-height: 1.2;
			font-size: 0.8125rem;
		}
		.commands .critical {
			margin: 0;
		}
		.long {
			display: none;
		}
		.short {
			display: inline;
		}
		.commands.restore .action {
			flex-direction: row;
		}
	}
	@container (max-width:460px) {
		.library {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.mast .manage :global(svg) {
			display: none;
		}
		.tools .choose-category,
		.tools select {
			min-width: 5.8rem;
			padding: 4px;
		}
		.tools .choose-category {
			font-size: 0.85rem;
		}
		.tools select {
			font-size: max(16px, 1rem);
		}
		.tools .choose-category:lang(en),
		.tools select:lang(en) {
			min-width: 7.6rem;
		}
		.tools input {
			font-size: 1rem;
			min-height: 44px;
		}
		.ref {
			display: none;
		}
		.right {
			right: 2px;
			top: 2px;
			min-width: 24px;
			height: 24px;
		}
		.strip {
			font-size: 0.72rem;
		}
	}
	@container (max-width:365px) {
		h1 {
			font-size: 1.16rem;
		}
		.mast .action {
			font-size: 0.75rem;
		}
		.mast .action {
			padding-inline: 6px;
		}
		.record {
			grid-template-areas: 'img img' 'name name' 'cat cat' 'meta meta' 'date date';
		}
		.meta {
			margin-bottom: 0;
		}
		time {
			margin-top: 0;
			margin-inline-start: 8px;
		}
		.rows .record {
			grid-template-columns: 38px 1fr auto;
			grid-template-areas: 'img name right' 'img cat cat' 'img meta date';
			gap: 1px 5px;
		}
		.rows .meta {
			text-align: left;
		}
	}
	@container (max-width:335px) {
		.mast .action {
			line-height: 1.1;
			overflow-wrap: anywhere;
		}
	}
	@container (max-width:22rem) {
		.brand {
			min-width: 0;
		}
		h1 {
			font-size: clamp(1rem, 6.1cqw, 1.16rem);
		}
		.mast .action {
			flex-shrink: 0;
			white-space: nowrap;
		}
		.mast .add :global(svg),
		.search :global(svg) {
			display: none;
		}
		.tools .search input {
			padding-inline: 6px;
		}
		.tools select:lang(en),
		.tools .choose-category:lang(en) {
			min-width: min(7.6rem, 46cqw);
		}
		.count strong {
			white-space: nowrap;
			margin-right: 0;
		}
		.commands:not(.restore):lang(en) {
			grid-template-columns: 0.75fr .96fr 1.33fr 1.15fr .9fr;
		}
	}
	@container (max-width:590px) {
		.bar {
			display: grid;
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
			gap: 5px;
			padding-block: 4px;
		}
		.bar .tools {display: contents;}
		.bar .tools select, .bar .tools .choose-category, .bar .tools :global(select.type-filter) {
			min-width: 0;
			width: 100%;
			max-width: 100%;
		}
		.views {grid-area: 1 / 2; justify-self: end;}
		.browser:not(.picker) .bar {grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;}
		.browser:not(.picker) .views {grid-column: 2 / -1;}
		.views .icon-key {min-width: clamp(30px, 11cqw, 44px);}
		.search { grid-area: 1 / 1; }
	}
	@media (max-height:490px) {
		.commands :global(.handoff) {grid-column: auto;}
	}
</style>
