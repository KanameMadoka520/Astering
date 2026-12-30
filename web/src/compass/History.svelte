<script module lang="ts">
	// Retain the focus request if an asynchronously loaded view remounts for this navigation.
	const pendingFocus = new WeakMap<URL, 'list' | 'detail'>()
</script>

<script lang="ts">
	import { onDestroy } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ChevronRight, ChevronLeft, RotateCcw } from '@lucide/svelte'
	import { entryQuery, snapshot, revisions, restore, revoke } from './api'
	import { changedCompassDraftFields, compassDraftKey, loadCompassDraft } from './drafts'
	import { identity, localCompassKey } from './storage'
	import {
		entryURL,
		problem,
		page,
		denied,
		can,
		kindName,
		bins,
		writing,
		type Context,
		type Entry,
		type Space,
	} from './model'
	import { dateTime } from '../notes/model'
	import { localize } from '../i18n/messages.svelte'
	import { changeLabel } from './credit'
	import { zoneFor } from '../history/dates'
	import { size } from '../drive/model'
	import { prepareCompassHtml } from './readerHtml'
	import Modal from '../drive/Modal.svelte'
	import Issue from '../shell/Issue.svelte'
	import Article from './Article.svelte'
	import Signature from './Signature.svelte'
	let { session, lang, nav, space, item }: Context & { space?: Space; item?: Entry } = $props()
	const life = new AbortController()
	onDestroy(() => life.abort())
	let row = $derived(item!),
		zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let n = $derived(page(nav.url.searchParams.get('page')))
	let explicit = $derived(nav.url.searchParams.has('revision'))
	let revision = $derived(explicit ? page(nav.url.searchParams.get('revision')) : row.revision)
	let split = $state(false)
	let listTitle = $state<HTMLElement>()
	let detailTitle = $state<HTMLElement>()
	let returnLink = $state<HTMLAnchorElement>()
	const index = createQuery(() => ({
		...revisions(session, row.id, n),
		// A revision deep link can finish loading the index before the list panel is visible.
		notifyOnChangeProps: ['data', 'error', 'isError'],
	}))
	const version = createQuery(() => {
		const options = snapshot(session, row, revision)
		return { ...options, enabled: options.enabled && (explicit || split) }
	})
	let history = $derived(version.data?.revision === revision ? version.data : undefined)
	let missingFailure = $derived((version.error as { status?: number } | null)?.status === 404)
	let checked = $state.raw<unknown>()
	let missing = $derived(missingFailure && checked === version.error)
	let restoreDenied = $state(false)
	let stale = $derived(restoreDenied || denied(index.error) || (denied(version.error) && !missing))
	let chosen = $state.raw<{ item: Entry; revision: number; hasDraft: boolean }>()
	let busy = $state(false),
		recheck = $state(false),
		error = $state(''),
		restoreIssue = $state('')
	let selected = $state<HTMLElement>()
	let list = $derived(zh ? '保存的版本' : 'Saved versions')
	let unknownAction = $derived(
		localize('compass.history.action.unknown', zh ? '操作未记录' : 'Action not recorded'),
	)
	function watchLayout(layout: HTMLElement) {
		const wide = () => layout.clientWidth >= 760
		let frame = 0
		const observer = new ResizeObserver(() => {
			if (frame || wide() === split) return
			// Switching panels can resize the observed element. Commit the latest width after observation.
			frame = requestAnimationFrame(() => {
				frame = 0
				const next = wide()
				if (next === split) return
				const focused = document.activeElement
				if (next && focused === returnLink) detailTitle?.focus({ preventScroll: true })
				if (!next && explicit && listTitle?.parentElement?.contains(focused))
					detailTitle?.focus({ preventScroll: true })
				if (!next && !explicit && selected?.contains(focused)) listTitle?.focus({ preventScroll: true })
				split = next
			})
		})
		observer.observe(layout)
		return () => {
			observer.disconnect()
			cancelAnimationFrame(frame)
		}
	}
	let authorized = $derived(
		can(Math.min(row.max_permission, space!.max_permission)).write && row.state !== 'trashed',
	)
	let needsRead = $derived(!!chosen && (recheck || row.revision !== chosen.item.revision))
	let fieldNames = $derived({
		kind: zh ? '类型' : 'Kind',
		title: zh ? '标题' : 'Title',
		subtitle: zh ? '副标题' : 'Subtitle',
		quote: zh ? '题记' : 'Epigraph',
		content: zh ? '正文' : 'Body',
		category: zh ? '分类' : 'Category',
		tags: zh ? '标签' : 'Tags',
		theme: zh ? '主题' : 'Theme',
	})
	function textChanges(before: Entry, after: Entry) {
		return changedCompassDraftFields(writing(before), writing(after)).filter((field) => field !== 'pinned')
	}
	let summary = $derived.by(() => {
		if (!history) return ''
		if (history.revision === row.revision) return zh ? '这是当前版本。' : 'This is the current version.'
		const fields = textChanges(history, row).map((field) => fieldNames[field])
		if (!fields.length) return zh ? '与当前版本的内容相同。' : 'Same as the current version.'
		const names = new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(fields)
		return zh ? '与当前版本相比有变更：' + names : 'Changed compared with the current version: ' + names
	})
	$effect(() => {
		if (!missingFailure || missing || denied(index.error)) return
		// A revision 404 can also mean the entry is gone. Check access again before showing the list.
		const failure = version.error
		const controller = new AbortController()
		const options = revisions(session, row.id, n)
		void options
			.queryFn({ signal: controller.signal })
			.then((result) => {
				if (controller.signal.aborted) return
				session.cache.setQueryData(options.queryKey, result)
				checked = failure
			})
			.catch(() => {})
		return () => controller.abort()
	})
	$effect(() => {
		const url = nav.url
		const target = pendingFocus.get(url)
		const heading = target === 'list' ? listTitle : target === 'detail' ? detailTitle : undefined
		if (!heading) return
		const frame = requestAnimationFrame(() => {
			if (nav.url !== url || !heading.isConnected) return
			heading.focus({ preventScroll: true })
			pendingFocus.delete(url)
		})
		return () => cancelAnimationFrame(frame)
	})
	function address(selectedRevision?: number, page = n) {
		const params = new URLSearchParams()
		if (selectedRevision) params.set('revision', String(selectedRevision))
		if (page > 1) params.set('page', String(page))
		return entryURL(row.id) + '/history' + (params.size ? '?' + params : '')
	}
	function navigate(href: string, focus?: 'list' | 'detail', replace = false) {
		const previous = nav.url
		nav.go(href, replace)
		if (focus && previous !== nav.url) pendingFocus.set(nav.url, focus)
	}
	function pick(event: MouseEvent, selectedRevision?: number) {
		if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return
		event.preventDefault()
		navigate(address(selectedRevision), split ? undefined : selectedRevision ? 'detail' : 'list')
		if (selected) selected.scrollTop = 0
	}
	function askRestore() {
		const key = localCompassKey(session, compassDraftKey(identity(session), row.space_id, row.id))
		chosen = { item: row, revision, hasDraft: !!loadCompassDraft(key, row.space_id, row.id) }
		recheck = false
		restoreIssue = ''
		error = ''
	}
	function handleDenied() {
		chosen = undefined
		restoreDenied = true
		revoke(session, row.space_id, row.id)
		void session.cache.resetQueries({ queryKey: entryQuery(session, row.id).queryKey, exact: true })
	}
	async function checkLatest(choice: NonNullable<typeof chosen>) {
		recheck = true
		try {
			const request = entryQuery(session, choice.item.id)
			await session.cache.cancelQueries({ queryKey: request.queryKey, exact: true })
			const current = await session.cache.fetchQuery({ ...request, staleTime: 0 })
			if (life.signal.aborted || session.signal.aborted || chosen !== choice) return
			if (current.state === 'trashed' || !can(current.max_permission).write) {
				chosen = undefined
				error =
					current.state === 'trashed'
						? zh
							? '请先从废纸篓恢复条目。'
							: 'Restore the entry from the trash first.'
						: zh
							? '已无法恢复这一版。'
							: 'You no longer have permission to restore this version.'
				return
			}
			if (
				history &&
				current.revision > choice.item.revision &&
				textChanges(history, choice.item).length &&
				!textChanges(history, current).length
			) {
				chosen = undefined
				navigate(address(current.revision, 1), 'detail', true)
				return
			}
			chosen = { ...choice, item: current }
			recheck = false
			restoreIssue = zh
				? '条目已经变更。已读取最新版本，请核对后再次确认。'
				: 'This entry changed. The latest version is loaded. Review it and confirm again.'
			void index.refetch()
		} catch (e) {
			if (life.signal.aborted || session.signal.aborted) return
			if (denied(e)) handleDenied()
			else restoreIssue = zh ? '无法读取最新版本，请重试。' : 'Could not load the latest version. Try again.'
		}
	}
	async function submit() {
		const choice = chosen
		if (!choice || busy || stale || !authorized || revision !== choice.revision || session.signal.aborted)
			return
		busy = true
		restoreIssue = ''
		try {
			if (needsRead) {
				await checkLatest(choice)
				return
			}
			const restored = await restore(session, choice.item, choice.revision, life.signal)
			if (!life.signal.aborted && !session.signal.aborted) {
				chosen = undefined
				navigate(address(restored.revision, 1), 'detail', true)
			}
		} catch (e) {
			if (life.signal.aborted || session.signal.aborted) return
			if (denied(e)) handleDenied()
			else if ((e as { status?: number })?.status === 409) await checkLatest(choice)
			else {
				recheck = true
				restoreIssue = problem(e, zh)
			}
		} finally {
			busy = false
		}
	}
</script>

<div class="cs-page">
	<div class="cs-inner">
		{#if stale}<p class="issue">{zh ? '已无法访问该版本。' : 'Version unavailable.'}</p>
		{:else}
			<div class="line tools">
				<h1 class="cs-title">{zh ? '版本历史' : 'Version history'}</h1>
				<div class="grow"></div>
				{#if authorized && history && revision !== row.revision}
					<button class="action yellow" onclick={askRestore}>
						<RotateCcw size={15} />{zh ? '恢复这一版' : 'Restore version'}
					</button>
				{/if}
			</div>
			{#if error}<p role="alert" class="issue">{error}</p>{/if}
			<div class={['layout', { split }]} {@attach watchLayout}>
				{#if split || !explicit}
					<section class="versions" aria-label={list}>
						<h2 class="list-title" tabindex="-1" bind:this={listTitle}>{list}</h2>
						{#if index.isError}<Issue {lang} error={index.error} retry={() => index.refetch()} />{/if}
						{#each index.data?.rows ?? [] as r (r.revision)}
							<a
								class="version"
								aria-current={r.revision === revision ? 'true' : undefined}
								href={address(r.revision)}
								onclick={(event) => pick(event, r.revision)}
							>
								<small class="digits">
									REV {r.revision} · {size(r.content_bytes)}
									{#if r.revision === row.revision}
										· {zh ? '当前版本' : 'Current'}{/if}
								</small>
								<b dir="auto">{r.title}</b>
								<small class="event">
									<span>
										{changeLabel(r, zh) || unknownAction} ·
										<Signature person={r.updated_by} account={r.updated_by_id} source={r.source} {zh} />
									</span>
									{#if dateTime(r.created, zone, lang, true)}
										<time datetime={r.created}>{dateTime(r.created, zone, lang, true)}</time>
									{/if}
								</small>
							</a>
						{/each}
						{#if (index.data?.pages || 1) > 1}<div class="line pager">
								<button
									class="icon-key"
									aria-label={zh ? '上一页' : 'Previous'}
									disabled={n === 1}
									onclick={() => nav.go(address(explicit ? revision : undefined, n - 1))}
								>
									<ChevronLeft size={16} />
								</button>{n} / {index.data?.pages}
								<button
									class="icon-key"
									aria-label={zh ? '下一页' : 'Next'}
									disabled={n >= (index.data?.pages ?? 1)}
									onclick={() => nav.go(address(explicit ? revision : undefined, n + 1))}
								>
									<ChevronRight size={16} />
								</button>
							</div>{/if}
					</section>{/if}
				{#if split || explicit}
					<section
						class="cs-paper"
						aria-label={zh ? `版本 ${revision}` : `Version ${revision}`}
						bind:this={selected}
					>
						{#if !split}<a
								class="action return"
								href={address()}
								onclick={(event) => pick(event)}
								bind:this={returnLink}
							>
								<ChevronLeft size={16} />{zh ? '返回版本列表' : 'Back to the list'}
							</a>{/if}
						<h2 class="list-title" tabindex="-1" bind:this={detailTitle}>
							{zh ? `版本 ${revision}` : `Version ${revision}`}
						</h2>
						{#if missing}<p role="status">{zh ? '该版本不存在。' : 'This revision does not exist.'}</p>
						{:else if version.isError}<Issue {lang} error={version.error} retry={() => version.refetch()} />
						{:else if history}
							<small>
								{kindName(history.kind, zh)} · {bins[history.state][zh ? 0 : 1]}
							</small>
							<p class="event detail-event">
								<span>
									{changeLabel(history, zh) || unknownAction} ·
									<Signature
										person={history.updated_by}
										account={history.updated_by_id}
										source={history.source}
										{zh}
									/>
								</span>
								{#if dateTime(history.updated, zone, lang, true)}
									<time datetime={history.updated}>{dateTime(history.updated, zone, lang, true)}</time>
								{/if}
							</p>
							<p class="comparison">{summary}</p>
							<h3>{history.title}</h3>
							{#if row.state === 'trashed'}<p class="issue">
									{zh ? '请先从废纸篓恢复条目。' : 'Restore the entry from the trash first.'}
								</p>{/if}
							{#if history.subtitle}<p>{history.subtitle}</p>{/if}
							{#if history.quote}<blockquote>{history.quote}</blockquote>{/if}
							{#if history.category || history.tags.length}
								<p>{[history.category, history.tags.join(' / ')].filter(Boolean).join(' · ')}</p>
							{/if}
							<Article {session} {lang} space={row.space_id} article={prepareCompassHtml(history.content)} />
						{:else}<p role="status">{zh ? '读取修订…' : 'Loading revision…'}</p>{/if}
					</section>{/if}
			</div>
		{/if}
	</div>
</div>
{#if chosen}<Modal
		{lang}
		kicker={'REV ' + chosen.revision}
		title={zh ? '恢复这一版？' : 'Restore version?'}
		close={() => (chosen = undefined)}
		locked={busy}
	>
		<p><strong>{chosen.item.title}</strong></p>
		<p>
			{zh
				? `将以此版内容生成版本 ${chosen.item.revision + 1}。现有历史、置顶和归档状态都会保留。`
				: `This creates a new revision ${chosen.item.revision + 1}. History, pinning and archive state are preserved.`}
		</p>
		{#if chosen.hasDraft}<p class="issue">
				{zh ? '此设备上有这篇条目未保存的草稿。' : 'This device has an unsaved draft of this entry.'}
			</p>{/if}
		{#if restoreIssue}<p role="alert" class="issue">{restoreIssue}</p>
		{:else if needsRead}<p role="alert" class="issue">
				{zh ? '最新版本已变化，请重新查看。' : 'Current revision changed. Review first.'}
			</p>{/if}
		{#snippet footer()}<button
				class="action solid"
				aria-disabled={busy || !chosen || !authorized || stale || revision !== chosen.revision}
				onclick={submit}
			>
				{needsRead ? (zh ? '读取最新版本' : 'Check latest') : zh ? '确认恢复' : 'Confirm restore'}
			</button>{/snippet}
	</Modal>{/if}

<style>
	.tools {
		margin-bottom: 16px;
	}
	.comparison {
		font-size: 0.875rem;
		color: var(--muted);
	}
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 14px;
		align-items: start;
	}
	.layout.split {
		grid-template-columns: clamp(218px, 24cqw, 350px) minmax(0, 1fr);
	}
	.split .versions,
	.split .cs-paper {
		max-height: calc(100dvh - 245px);
		min-height: 120px;
		overflow: auto;
	}
	.version {
		display: grid;
		gap: 7px;
		padding: 14px 12px;
		width: 100%;
		text-align: left;
		text-decoration: none;
		background: var(--surface);
		border-bottom: 1px solid var(--line);
		border-left: 4px solid transparent;
	}
	.version b {
		text-decoration: underline;
		text-underline-offset: 0.18em;
		overflow-wrap: anywhere;
	}
	.event {
		display: flex;
		flex-wrap: wrap;
		gap: 3px 12px;
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.event time {
		white-space: nowrap;
	}
	.detail-event {
		margin: 8px 0;
		padding: 8px 10px;
		border-inline-start: 2px solid var(--cs-accent);
		background: var(--paper);
		font-size: 0.84rem;
	}
	.version[aria-current='true'] {
		border-left-color: var(--blue);
		color: var(--blue);
	}
	.version:hover {
		background: color-mix(in srgb, var(--blue) 5%, var(--surface));
	}
	.pager {
		justify-content: center;
	}
	.list-title {
		font-size: 1.05rem;
		margin: 0 0 10px;
	}
	.return {
		width: fit-content;
		margin-bottom: 10px;
	}
</style>
