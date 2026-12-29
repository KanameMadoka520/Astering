<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { onMount, tick } from 'svelte'
	import {
		HardDrive,
		MessagesSquare,
		RefreshCw,
		Search,
		SlidersHorizontal,
		ChevronLeft,
		ChevronRight,
		ChevronDown,
		Pin,
		ArrowUpDown,
		ArrowRight,
		Info,
		X,
	} from '@lucide/svelte'
	import { size, formatDate } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import {
		bytes,
		cap,
		eligible,
		groups,
		initial,
		key,
		label,
		labels,
		selections,
		tabAction,
		type Filter,
		type Item,
		type Context,
		type Selection,
	} from './model'
	import { summary, rows } from './service'
	import Meter from './Meter.svelte'
	import Detail from './Detail.svelte'
	import Review from './Review.svelte'
	import { Failure } from '../core/session'
	import Issue from '../shell/Issue.svelte'
	import './storage.css'
	let { nav, session, lang }: Context = $props()
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let filter = $state<Filter>({ ...initial })
	let query = $state(''),
		hint = $state(''),
		advanced = $state(false)
	let listTop = $state<HTMLElement>(),
		viewport = $state<HTMLElement>(),
		reviewButton = $state<HTMLButtonElement>()
	let picked = $state.raw<Item[]>([]),
		show = $state(''),
		request = $state.raw<Selection[]>()
	const snapshot = createQuery(() => summary(session))
	const listing = createQuery(() => rows(session, filter))
	// A failed refresh can retain data from before a cleanup request reached the server.
	let currentList = $derived(listing.isError ? undefined : listing.data)
	let list = $derived(currentList?.items ?? [])
	let pages = $derived(currentList?.pages || 1)
	let action = $derived(tabAction(filter))
	let files = $derived(filter.tab === 'files')
	let scoped = $derived(
		files
			? filter.category !== 'all' || filter.files !== 'all'
			: filter.chats !== 'all' || filter.running !== 'all',
	)
	let chosen = $derived(new Set(picked.map(key)))
	let selectable = $derived(list.filter((item) => eligible(item, action)))
	let all = $derived(!!selectable.length && selectable.every((item) => chosen.has(key(item))))
	let total = $derived(picked.reduce((n, item) => n + bytes(item, action), 0))
	let stale = $derived(!!listing.isError || !!snapshot.isError)
	let waiting = $derived(!!listing.isFetching || query.trim() !== filter.search)
	let refresh = $derived(snapshot.isFetching || listing.isFetching)
	let searchTimer: ReturnType<typeof setTimeout> | undefined
	const titles = ['images', 'video', 'audio', 'documents', 'other', 'previews'] as const
	const invalid = $derived(
		[snapshot.error, listing.error].some((e) => e instanceof Failure && [401, 403, 404].includes(e.status)),
	)
	function reset() {
		picked = []
		show = ''
		hint = ''
	}
	function focusTab() {
		listTop?.querySelector<HTMLButtonElement>('.tabs [aria-pressed=true]')?.focus()
	}
	async function top() {
		await tick()
		if (!viewport?.isConnected || !listTop?.isConnected) return
		focusTab()
		viewport.scrollTop += listTop.getBoundingClientRect().top - viewport.getBoundingClientRect().top
	}
	function set(next: Partial<Filter>) {
		if (request) return
		reset()
		filter = { ...filter, ...next, page: 1 }
	}
	// Only pagination keeps a batch. A preset also includes a page number.
	function goToPage(page: number, scroll = true) {
		if (request || waiting) return
		show = ''
		filter = { ...filter, page }
		if (scroll) void top()
	}
	function choose(next: Filter) {
		clearTimeout(searchTimer)
		query = ''
		advanced = false
		set(next)
		void top()
	}
	async function closeReview() {
		request = undefined
		await tick()
		if (!listTop?.isConnected) return
		if (reviewButton?.isConnected && !reviewButton.disabled) reviewButton.focus()
		else focusTab()
	}
	async function reload() {
		if (request || refresh) return
		const trigger = document.activeElement
		reset()
		void snapshot.refetch()
		await listing.refetch()
		await tick()
		if (
			trigger instanceof HTMLButtonElement &&
			!trigger.isConnected &&
			document.activeElement === document.body
		)
			focusTab()
	}
	function search(value: string) {
		query = value
		clearTimeout(searchTimer)
		searchTimer = setTimeout(() => {
			if (query.trim() !== filter.search) set({ search: query.trim() })
		}, 275)
	}
	onMount(() => () => clearTimeout(searchTimer))
	$effect(() => {
		if (!currentList || request) return
		if (filter.page > pages) goToPage(pages, false)
	})
	async function one(item: Item, checkbox: HTMLInputElement) {
		if (stale || request || waiting || !eligible(item, action)) return
		const id = key(item)
		if (chosen.has(id)) {
			picked = picked.filter((row) => key(row) !== id)
			hint = ''
			return
		}
		if (picked.length >= cap) return
		picked = [...picked, item]
		// The batch bar can shrink the viewport under the newly selected row.
		await tick()
		if (checkbox.isConnected && checkbox.checked)
			checkbox.closest('.record')?.scrollIntoView({ block: 'nearest' })
	}
	function selectPage() {
		if (stale || request || waiting) return
		if (all) {
			const keys = new Set(selectable.map(key))
			picked = picked.filter((item) => !keys.has(key(item)))
			hint = ''
		} else {
			const next = [...picked, ...selectable.filter((item) => !chosen.has(key(item)))]
			if (next.length > cap)
				hint = zh
					? '本次最多选择 50 项，请先核对当前批次。'
					: 'Review this batch before selecting more than 50 items.'
			picked = next.slice(0, cap)
		}
	}
	function submit() {
		if (request || stale || waiting || !picked.length) return
		try {
			request = selections(picked, action)
		} catch {
			reset()
			reload()
		}
	}
	function target(mode: Filter['action']) {
		if (mode === 'purge')
			set({
				files: 'trash',
				action: mode,
				category: filter.category === 'previews' ? 'all' : filter.category,
			})
		else if (mode === 'trash')
			set({
				files: 'active',
				action: mode,
				category: filter.category === 'previews' ? 'all' : filter.category,
			})
		else set({ files: 'all', action: mode, category: 'previews', fileOrder: 'preview_bytes' })
	}
	function stateOf(row: Item) {
		if (row.kind === 'file') {
			if (!row.in_drive) return zh ? '应用管理' : 'App managed'
			return row.trash ? (zh ? '回收站' : 'Trash') : zh ? '网盘' : 'Drive'
		}
		return row.compacting
			? zh
				? '压缩中'
				: 'Compacting'
			: row.running
				? zh
					? '运行中'
					: 'Running'
				: row.archived
					? zh
						? '已归档'
						: 'Archived'
					: zh
						? '会话'
						: 'Chat'
	}
	function notice(row: Item) {
		if (eligible(row, action)) return ''
		if (row.kind === 'conversation') return zh ? '工作结束后再试' : 'Wait until idle'
		if (action === 'clear_previews') return zh ? '无磁盘缩略图' : 'No thumbnails on disk'
		if (!row.in_drive) return zh ? '仅允许清理缩略图' : 'Only previews can be removed'
		return row.trash ? (zh ? '已在回收站' : 'Already in trash') : zh ? '先移入回收站' : 'Move to trash first'
	}
</script>

<section class="storage-ui" aria-label={zh ? '存储空间' : 'Storage'}>
	<div class="scroll" bind:this={viewport}>
		<div class="shell">
			<header>
				<div>
					<small class="digits">ASTERING / PERSONAL</small>
					<h1>{zh ? '存储空间' : 'Storage'}</h1>
				</div>
				<button class="action frame" aria-disabled={refresh} onclick={reload}>
					<RefreshCw size={15} />{refresh ? (zh ? '正在清点' : 'Scanning') : zh ? '重新清点' : 'Rescan'}
				</button>
			</header>
			{#if invalid}
				<p role="alert">
					{zh ? '当前登录状态无法查看个人空间。' : 'Storage is unavailable for this session.'}
				</p>
			{:else}
				{#if snapshot.isError}<Issue {lang} error={snapshot.error} retry={reload} />
				{:else if snapshot.data}<Meter {lang} {nav} summary={snapshot.data} {zone} {choose} />
				{:else}<p class="loading" role="status">
						{zh ? '正在核对原件和应用文件占用…' : 'Measuring originals and app data…'}
					</p>{/if}
				<div class="inventory" bind:this={listTop}>
					<div class="tabs">
						<button class="action" aria-pressed={files} onclick={() => choose({ ...initial })}>
							<HardDrive size={16} />{zh ? '文件' : 'Files'}
						</button>
						<button class="action" aria-pressed={!files} onclick={() => choose({ ...initial, tab: 'chats' })}>
							<MessagesSquare size={16} />{zh ? '会话' : 'Chats'}
						</button>
						<span class="space"></span>
						<button class="action frame" aria-expanded={advanced} onclick={() => (advanced = !advanced)}>
							<SlidersHorizontal size={15} />{zh ? '筛选与排序' : 'Filters'}
						</button>
					</div>
					<div class="method">
						{#if files}
							<select
								aria-label={zh ? '清理方式' : 'Action'}
								value={filter.action}
								onchange={(e) => target(e.currentTarget.value as Filter['action'])}
							>
								{#each ['trash', 'purge', 'clear_previews'] as const as id}
									<option value={id}>{labels[id][zh ? 0 : 1]}</option>
								{/each}
							</select>
						{:else}<b>{labels.delete[zh ? 0 : 1]}</b>{/if}
						<span><Info size={15} />{labels[action][zh ? 2 : 3]}</span>
					</div>
					<div class={['filters', { compact: !advanced && !scoped }]}>
						<label class="find">
							<Search size={16} /><input
								aria-label={files
									? zh
										? '搜索文件名'
										: 'Search files'
									: zh
										? '搜索会话标题'
										: 'Search chats'}
								placeholder={files
									? zh
										? '搜索文件名'
										: 'Search files'
									: zh
										? '搜索会话标题'
										: 'Search chats'}
								maxlength="255"
								value={query}
								oninput={(e) => search(e.currentTarget.value)}
							/>{#if query}<button
									aria-label={zh ? '清空搜索' : 'Clear search'}
									class="icon-key"
									onclick={() => search('')}
								>
									<X size={15} />
								</button>{/if}
						</label>
						{#if files}
							<select
								aria-label={zh ? '文件类型' : 'File type'}
								value={filter.category}
								onchange={(e) => {
									const category = e.currentTarget.value as Filter['category']
									if (category === 'previews') target('clear_previews')
									else set({ category })
								}}
							>
								<option value="all">{zh ? '全部类型' : 'All types'}</option>
								{#each titles as id}<option value={id}>{groups[id][zh ? 0 : 1]}</option>{/each}
							</select>
							<select
								aria-label={zh ? '文件范围' : 'File scope'}
								value={filter.files}
								onchange={(e) => {
									const files = e.currentTarget.value as Filter['files']
									set({
										files,
										action:
											action === 'clear_previews' ? 'clear_previews' : files === 'trash' ? 'purge' : 'trash',
									})
								}}
							>
								<option value="all">{zh ? '全部文件' : 'All files'}</option><option value="active">
									{zh ? '未回收' : 'Active'}
								</option><option value="trash">{zh ? '回收站' : 'Trash'}</option>
							</select>
						{:else}
							<select
								aria-label={zh ? '会话范围' : 'Chat scope'}
								value={filter.chats}
								onchange={(e) => set({ chats: e.currentTarget.value as Filter['chats'] })}
							>
								<option value="all">{zh ? '全部会话' : 'All chats'}</option><option value="active">
									{zh ? '未归档' : 'Active'}
								</option><option value="archived">{localize('project.archived', zh ? '已归档' : 'Archived')}</option>
							</select>
							<select
								aria-label={zh ? '执行状态' : 'Status'}
								value={filter.running}
								onchange={(e) => set({ running: e.currentTarget.value as Filter['running'] })}
							>
								<option value="all">{zh ? '全部状态' : 'Any status'}</option><option value="idle">
									{zh ? '空闲' : 'Idle'}
								</option><option value="running">{zh ? '工作中' : 'Running'}</option>
							</select>
						{/if}
					</div>
					{#if advanced}
						<div class="filters extended">
							{#if files}
								<select
									aria-label={localize('project.list.sort', zh ? '排序' : 'Sort')}
									value={filter.fileOrder}
									onchange={(e) => set({ fileOrder: e.currentTarget.value as Filter['fileOrder'] })}
								>
									<option value="bytes">{zh ? '原件大小' : 'Original size'}</option><option
										value="preview_bytes"
									>
										{zh ? '缩略图大小' : 'Thumbnail size'}
									</option><option value="created">{zh ? '创建时间' : 'Created'}</option><option value="name">
										{zh ? '文件名' : 'Filename'}
									</option>
								</select>
							{:else}
								<select
									aria-label={localize('project.list.sort', zh ? '排序' : 'Sort')}
									value={filter.chatOrder}
									onchange={(e) => set({ chatOrder: e.currentTarget.value as Filter['chatOrder'] })}
								>
									<option value="bytes">{zh ? '占用大小' : 'Size'}</option><option value="updated">
										{zh ? '更新时间' : 'Updated'}
									</option><option value="title">{zh ? '标题' : 'Title'}</option>
								</select>
							{/if}
							<button
								class="action frame"
								onclick={() => set({ order: filter.order === 'desc' ? 'asc' : 'desc' })}
							>
								<ArrowUpDown size={16} />{filter.order === 'desc'
									? zh
										? '降序'
										: 'Descending'
									: zh
										? '升序'
										: 'Ascending'}
							</button>
							<button class="action" onclick={() => choose({ ...initial, tab: filter.tab })}>
								{zh ? '重置' : 'Reset'}
							</button>
						</div>
					{/if}
					{#if listing.isError}<Issue {lang} error={listing.error} retry={reload} />{/if}
					{#if currentList && !currentList.complete}
						<p role="status" class="warning">
							{#if files}
								{zh
									? '未能清点全部文件。请缩小搜索范围，或稍后重新清点。'
									: 'Some files could not be counted. Narrow the search or try again later.'}
							{:else}
								{zh
									? '未能清点全部会话，无法读取的会话未列出。'
									: 'Scan incomplete. Unreadable chats are excluded.'}
								{#if currentList.unreadable}
									{zh ? `无法读取 ${currentList.unreadable} 条。` : `${currentList.unreadable} unreadable.`}
								{/if}
							{/if}
						</p>
					{/if}
					<div class="summary">
						<button class="action" disabled={stale || waiting || !selectable.length} onclick={selectPage}>
							{all ? (zh ? '取消本页选择' : 'Clear page') : zh ? '选择本页' : 'Select page'}
						</button>
						<span class="space"></span>
						<span role="status">
							{#if waiting}
								{localize('misc.loading', zh ? '正在读取…' : 'Loading…')}
							{:else if listing.isError}
								{zh ? '清单不可用' : 'List unavailable'}
							{:else if currentList}
								{currentList.complete ? '' : '≥ '}{currentList.total.toLocaleString(lang)}
								{zh ? '项' : currentList.total === 1 ? 'item' : 'items'}
								{#if pages > 1}<span class="digits">{filter.page} / {pages}</span>{/if}
							{/if}
						</span>
					</div>
					{#if !list.length && !waiting && !listing.isError}
						<p class="loading">{zh ? '没有符合条件的内容。' : 'No matches.'}</p>
					{/if}
					{#each list as row (key(row))}
						<div class="unit" data-item={key(row)}>
							<div class="record">
								<label>
									<input
										type="checkbox"
										aria-label={label(row) || '#' + row.id}
										checked={chosen.has(key(row))}
										disabled={stale ||
											waiting ||
											!eligible(row, action) ||
											(!chosen.has(key(row)) && picked.length >= cap)}
										onchange={(e) => one(row, e.currentTarget)}
									/>
								</label>
								<button
									class="describe"
									disabled={waiting}
									aria-expanded={show === key(row)}
									onclick={() => (show = show === key(row) ? '' : key(row))}
								>
									<span class="name">
										<bdi>{label(row) || '#' + row.id}</bdi>
										<span class="meta">
											{#if row.pinned}<Pin size={12} />{zh ? '置顶' : 'Pinned'} ·
											{/if}
											{stateOf(row)} · {row.kind === 'file'
												? row.mime || '—'
												: row.attachment_count + (zh ? ' 个附件' : ' attachments')}
											{#if notice(row)}
												· {notice(row)}{/if}
											{#if row.kind === 'file' && !row.storage_complete}
												· <span class="warning">{zh ? '占用未核实' : 'Size unverified'}</span>
											{/if}
										</span>
									</span>
									<span class="stamp">
										{formatDate(row.kind === 'file' ? row.created : row.updated, lang, zone)}
									</span>
									<span class="weight">
										<b>{size(bytes(row, action))}</b>
										{#if row.kind === 'file' && action !== 'clear_previews' && row.preview_bytes > 0}
											<small>{zh ? '缩略图' : 'Thumbnails'} · {size(row.preview_bytes)}</small>
										{/if}
									</span>
									<ChevronDown size={17} />
								</button>
							</div>
							{#if show === key(row)}<Detail {row} {zone} {session} {nav} {lang} />{/if}
						</div>
					{/each}
					{#if pages > 1}<div class="pager">
							<button
								class="icon-key"
								aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
								disabled={waiting || filter.page === 1}
								onclick={() => goToPage(filter.page - 1)}
							>
								<ChevronLeft size={17} />
							</button>
							<span class="digits">{filter.page} / {pages}</span>
							<button
								class="icon-key"
								aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
								disabled={waiting || filter.page >= pages}
								onclick={() => goToPage(filter.page + 1)}
							>
								<ChevronRight size={17} />
							</button>
						</div>{/if}
				</div>
			{/if}
		</div>
	</div>
	{#if picked.length && !invalid}
		<div class="selected">
			<div role="status">
				<b>{zh ? '已选' : 'Selected'} {picked.length} / {cap} · <span>{size(total)}</span></b>
				<small>{hint || labels[action][zh ? 0 : 1]}</small>
			</div>
			<span class="space"></span>
			<button
				class="action"
				onclick={() => {
					reset()
					focusTab()
				}}
			>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button class="action solid" bind:this={reviewButton} disabled={stale || waiting} onclick={submit}>
				{zh ? '预览清理' : 'Review'}<ArrowRight size={15} />
			</button>
		</div>
	{/if}
	{#if request && !invalid}
		<Review {lang} {nav} {session} selection={request} changed={reset} close={closeReview} />
	{/if}
</section>
