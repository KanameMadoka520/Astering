<script lang="ts">
	import { onMount, onDestroy, tick, untrack } from 'svelte'
	import { BookOpen, Save, Pin, PinOff, Eye, PenLine, Trash2, X } from '@lucide/svelte'
	import {
		can,
		kindName,
		themes,
		entryURL,
		problem,
		fields,
		writing,
		type Context,
		type Entry,
		type Space,
	} from './model'
	import {
		COMPASS_KINDS,
		COMPASS_ENTRY_THEMES,
		COMPASS_LIMITS,
		isCompassKind,
		runeLength,
		utf8Bytes,
	} from './constants'
	import {
		compassDraftKey,
		loadCompassDraft,
		saveCompassDraft,
		clearCompassDraft,
		changedCompassDraftFields,
		emptyCompassDraftFields,
		type CompassDraftFields,
	} from './drafts'
	import { draftLease, identity, localDraftKey, readCompassStorage } from './storage'
	import { compassImageIds } from './images'
	import { size } from '../drive/model'
	import { entryQuery, saveEntry } from './api'
	import { prepareCompassHtml } from './readerHtml'
	import { sanitizeCompass } from './sanitizeCompass'
	import Writing from './Writing.svelte'
	import Article from './Article.svelte'
	import Modal from '../drive/Modal.svelte'
	let { lang, session, nav, space, item }: Context & { space?: Space; item?: Entry } = $props()
	const detailId = $props.id()
	const sid = untrack(() => space!.id)
	const original = untrack(() => item)
	const id = original?.id ?? 0
	const kind = untrack(() => nav.url.searchParams.get('kind'))
	const key = untrack(() => localDraftKey(session, compassDraftKey(identity(session), sid, id)))
	const current = untrack(() => draftLease(session))
	let last = readCompassStorage(key)
	const owned = () => current() && readCompassStorage(key) === last
	const recovered = loadCompassDraft(key, sid, id)
	let zh = $derived(lang === 'zh-CN')
	const life = new AbortController()
	let base = $state.raw(original)
	let form = $state<CompassDraftFields>(
		recovered?.fields ??
			(original ? writing(original) : emptyCompassDraftFields(isCompassKind(kind) ? kind : 'note')),
	)
	let version = $state(recovered?.baseRevision ?? original?.revision ?? 0)
	let editKey = $state(0),
		working = $state(false),
		busy = $state(false),
		preview = $state(false),
		confirming = $state(false),
		orphan = $state(false),
		showMeta = $state(false)
	let tag = $state(''),
		error = $state(''),
		notice = $state(''),
		stored = $state<'edited' | 'memory' | 'stored' | 'restored' | 'clean'>(recovered ? 'restored' : 'clean')
	let savedRevision = $state(0)
	let bypass = false

	let remote = $derived(base && item && base.revision > item.revision ? base : item)
	let blocked = $derived(
		!can(space?.max_permission ?? 0).write || (!!item && !can(item.max_permission).write),
	)
	let stale = $derived(!!remote && remote.revision !== version)
	let changes = $derived(
		changedCompassDraftFields(
			form,
			remote ? writing(remote) : emptyCompassDraftFields(isCompassKind(kind) ? kind : 'note'),
		).filter((k) => !id || k !== 'pinned'),
	)
	let dirty = $derived(!!changes.length)
	let bodyBytes = $derived(utf8Bytes(form.content))
	let photos = $derived(compassImageIds(form.content).length)
	let invalidDetails = $derived(
		runeLength(form.quote) > COMPASS_LIMITS.quote ||
			runeLength(form.category) > COMPASS_LIMITS.category ||
			form.tags.length > COMPASS_LIMITS.tags ||
			form.tags.some((t) => runeLength(t) > COMPASS_LIMITS.tag),
	)
	let detailsOpen = $derived(showMeta || invalidDetails)
	let valid = $derived(
		form.title.trim() !== '' &&
			runeLength(form.title.trim()) <= COMPASS_LIMITS.entryTitle &&
			runeLength(form.subtitle) <= COMPASS_LIMITS.subtitle &&
			!invalidDetails &&
			bodyBytes <= COMPASS_LIMITS.contentBytes &&
			photos <= 100,
	)
	let ready = $derived(!working && !busy && !blocked && !stale && valid && (dirty || !!tag.trim()))
	let labels = $derived({
		clean:
			savedRevision && savedRevision === version
				? zh
					? '已保存 · 修订 ' + savedRevision
					: 'Saved · revision ' + savedRevision
				: zh
					? '没有未保存的更改'
					: 'No pending changes',
		edited: zh ? '有未保存的更改' : 'Unsaved changes',
		memory: zh ? '无法保存本机草稿，请勿关闭页面' : 'Draft not stored. Keep this page open.',
		stored: zh ? '草稿已存于本机' : 'Draft saved on this device',
		restored: zh ? '已恢复本机草稿' : 'Local draft restored',
	})
	function store() {
		if (!dirty || blocked || session.signal.aborted || life.signal.aborted || bypass) return false
		if (!owned()) {
			stored = 'memory'
			return false
		}
		const ok = saveCompassDraft(key, {
			v: 1,
			spaceId: sid,
			entryId: id,
			baseRevision: version,
			savedAt: new Date().toISOString(),
			fields: form,
		})
		if (ok) last = readCompassStorage(key)
		stored = ok ? 'stored' : 'memory'
		return ok
	}
	let first = true
	$effect(() => {
		void changes
		if (first) {
			first = false
			if (recovered) return
		}
		if (!dirty || blocked || stale) {
			if (!dirty && !stale && !blocked) {
				stored = 'clean'
				if (last !== null) dispose()
			}
			return
		}
		stored = 'edited'
		const timer = setTimeout(store, 800)
		return () => clearTimeout(timer)
	})
	function addTag() {
		const value = tag.replace(/^[#\s]+/, '').trim()
		if (!value) return true
		if (!form.tags.includes(value)) {
			if (runeLength(value) > 40 || form.tags.length >= 24 || /[\r\n]/.test(value)) return false
			form.tags.push(value)
		}
		tag = ''
		return true
	}
	function dispose() {
		if (owned()) {
			clearCompassDraft(key)
			last = null
		}
	}
	function reset() {
		if (!remote && !confirming) return
		dispose()
		base = remote
		version = remote?.revision ?? 0
		form = remote ? writing(remote) : emptyCompassDraftFields(isCompassKind(kind) ? kind : 'note')
		editKey++
		tag = ''
		error = ''
		notice = ''
		confirming = false
		stored = 'clean'
	}
	function keep() {
		if (!remote) return
		base = remote
		version = remote.revision
		form.pinned = remote.pinned
		error = ''
		notice = zh ? '请检查草稿，确认后再保存。' : 'Review this draft before saving.'
	}
	async function write(copy = false) {
		if (!ready || !addTag() || !dirty) return
		const existing = copy ? undefined : remote
		if (existing?.state === 'trashed') return
		const target = existing?.id
		const sent = {
			...form,
			content: sanitizeCompass(form.content),
			pinned: existing?.pinned ?? form.pinned,
			state: existing?.state ?? ('active' as const),
			revision: existing?.revision,
		}
		busy = true
		error = ''
		notice = ''
		try {
			const next = await saveEntry(session, sid, sent, life.signal, target)
			if (life.signal.aborted) return
			dispose()
			if (!target) {
				bypass = true
				nav.go(entryURL(next.id) + '/edit', true)
				return
			}
			base = next
			version = next.revision
			savedRevision = next.revision
			form = writing(next)
		} catch (e) {
			if (life.signal.aborted) return
			const response = e as { status: number; code: number }
			error = problem(e, zh)
			store()
			if (existing && response.status === 409 && response.code !== 20104) {
				try {
					const fresh = await session.cache.fetchQuery({ ...entryQuery(session, id), staleTime: 0 })
					if (!life.signal.aborted) base = fresh
				} catch {
					error = zh
						? '无法读取最新版本，草稿已保留。'
						: 'Could not load the current revision. Draft retained.'
				}
			}
			if (existing && response.status === 404) orphan = true
		} finally {
			busy = false
		}
	}
	async function shortcut(e: KeyboardEvent) {
		if (!(e.ctrlKey || e.metaKey) || (e.key.toLowerCase() !== 's' && e.key !== 'Enter') || e.isComposing)
			return
		e.preventDefault()
		if (document.querySelector('dialog[open]')) return
		const field = document.activeElement
		const selection = document.getSelection()
		const range =
			field instanceof HTMLElement && field.isContentEditable && selection?.rangeCount
				? selection.getRangeAt(0).cloneRange()
				: undefined
		await write(orphan)
		await tick()
		if (!(field instanceof HTMLElement) || !field.isConnected || document.activeElement !== document.body)
			return
		field.focus({ preventScroll: true })
		if (range && field.contains(range.commonAncestorContainer)) {
			selection?.removeAllRanges()
			selection?.addRange(range)
		}
	}
	onMount(() =>
		nav.guard((leaving) => {
			if (bypass || life.signal.aborted || session.signal.aborted || (!dirty && !working && !busy))
				return true
			if (working || busy) return false
			const saved = store()
			if (leaving) return false
			return window.confirm(
				saved
					? zh
						? '草稿已存于本机。保留草稿并离开吗？'
						: 'Keep the draft on this device and leave?'
					: zh
						? '本机不能保存草稿，离开将丢失所写文字。仍要离开吗？'
						: 'Storage unavailable. Leave and lose this draft?',
			)
		}),
	)
	onDestroy(() => life.abort())
</script>

<svelte:window onkeydown={shortcut} />
<div class="cs-page">
	<div class="cs-inner">
		{#if blocked}<p class="issue">{zh ? '没有写作权限。' : 'You cannot edit this writing.'}</p>
		{:else if stale && remote && !busy}
			<section class="cs-paper">
				<h2 class="cs-title">{zh ? '发现更新，已暂停编辑' : 'New revision found'}</h2>
				<p>
					{zh ? '这份草稿基于版本' : 'Draft based on'}
					{version} · {zh ? '存在差异的字段' : 'Different fields'}
					{changes.map((k) => fields[k][zh ? 0 : 1]).join(' / ') || '—'}
				</p>
				<div class="compare">
					{#each [form, remote] as doc, i}
						<article>
							<small>
								{i
									? (zh ? '服务器版本' : 'Saved') + ' · ' + remote.revision + ' · #' + remote.updated_by_id
									: zh
										? '本机草稿'
										: 'Draft'}
							</small>
							<h2>{doc.title}</h2>
							<p>{doc.subtitle}</p>
							<p>{doc.quote}</p>
							<p>{doc.category} · {doc.tags.join(' / ')}</p>
							<Article
								{lang}
								{session}
								space={sid}
								article={prepareCompassHtml(doc.content, 'version-' + i)}
							/>
						</article>
					{/each}
				</div>
				<div class="line">
					<button class="action frame" onclick={reset}>
						{zh ? '放弃草稿，使用新版本' : 'Discard draft and use saved'}
					</button>
					<button class="action solid" onclick={keep}>
						{zh ? '保留草稿，继续编辑' : 'Keep draft and edit'}
					</button>
				</div>
			</section>
		{:else if item?.state === 'trashed'}
			<p>{zh ? '回收站中只读，请先从阅读页恢复。' : 'Restore this entry before editing.'}</p>
			<button class="action solid" onclick={() => nav.go(entryURL(id))}>
				{zh ? '阅读条目' : 'Read entry'}
			</button>
		{:else}
			<div class="line controls">
				<small role="status">{busy ? (zh ? '保存中…' : 'Saving…') : labels[stored]}</small>
				<div class="grow"></div>
				{#if id}<button
						class="action read"
						disabled={working || busy}
						aria-label={zh ? '阅读条目' : 'Read entry'}
						onclick={() => nav.go(entryURL(id))}
					>
						<BookOpen size={16} /><span>{zh ? '阅读条目' : 'Read entry'}</span>
					</button>{/if}
				{#if dirty || stored === 'restored'}<button
						class="icon-key"
						disabled={busy || working}
						aria-label={zh ? '放弃草稿' : 'Discard draft'}
						onclick={() => (confirming = true)}
					>
						<Trash2 size={16} />
					</button>{/if}
				<button class="action" disabled={working || busy} onclick={() => (preview = !preview)}>
					{#if preview}<PenLine size={16} />{zh ? '编辑' : 'Edit'}{:else}<Eye size={16} />{zh
							? '预览'
							: 'Preview'}{/if}
				</button>
				<button class="action yellow" disabled={!ready} onclick={() => write(orphan)}>
					<Save size={16} />{orphan ? (zh ? '另存为新条目' : 'Save as new') : zh ? '保存' : 'Save'}
				</button>
			</div>
			{#if error}<p class="issue" role="alert">{error}</p>{/if}
			{#if notice}<p class="calm">{notice}</p>{/if}
			<div class="layout">
				<div class="primary cs-paper">
					<div class="line">
						<select
							aria-label={zh ? '类型' : 'Type'}
							class="type cs-field"
							disabled={busy}
							bind:value={form.kind}
						>
							{#each COMPASS_KINDS as k}<option value={k}>{kindName(k, zh)}</option>{/each}
						</select>
						{#if !id}<button
								class="action"
								aria-pressed={form.pinned}
								disabled={busy}
								onclick={() => (form.pinned = !form.pinned)}
							>
								{#if form.pinned}<PinOff size={16} />{:else}<Pin size={16} />{/if}{zh ? '置顶' : 'Pin'}
							</button>{/if}
						<div class="grow"></div>
						<small class="digits">{size(bodyBytes)} · {photos} / 100 {zh ? '图' : 'images'}</small>
					</div>
					{#if preview}
						<h1 class="cs-title">{form.title}</h1>
						<p>{form.subtitle}</p>
						{#if form.quote}<blockquote>{form.quote}</blockquote>{/if}
						<Article {lang} {session} space={sid} article={prepareCompassHtml(form.content)} />
					{/if}
					<div hidden={preview}>
						<input
							class="title"
							type="text"
							aria-label={zh ? '条目标题' : 'Entry title'}
							placeholder={zh ? '写下标题' : 'Title'}
							disabled={busy}
							bind:value={form.title}
						/>
						<input
							class="subtitle"
							type="text"
							aria-label={zh ? '副标题' : 'Subtitle'}
							placeholder={zh ? '副标题（可选）' : 'Subtitle (optional)'}
							disabled={busy}
							bind:value={form.subtitle}
						/>
						{#key editKey}
							<Writing
								{lang}
								{session}
								space={sid}
								content={form.content}
								change={(content) => (form.content = content)}
								disabled={busy}
								bind:working
							/>
						{/key}
					</div>
					{#if !valid}<small class="calm">
							{zh
								? '标题 1–200 字，副标题最多 600 字，题记 1000 字，分类 80 字，正文最多 2 MiB，图片最多 100 张。'
								: 'Use a 1–200 character title. Limits are 600 for subtitles, 1000 for epigraphs, 80 for categories, 2 MiB of text and 100 images.'}
						</small>{/if}
				</div>
				<div>
					<button
						class="action frame detail-toggle"
						aria-expanded={detailsOpen}
						aria-controls={detailId}
						onclick={() => (showMeta = !showMeta)}
					>
						{zh ? '条目详情' : 'Entry details'}
					</button>
					<fieldset class={['cs-paper details', { revealed: detailsOpen }]} id={detailId} disabled={busy}>
						<label class="cs-label">
							{zh ? '题记' : 'Epigraph'}<textarea rows="4" bind:value={form.quote}></textarea>
						</label>
						<label class="cs-label">{zh ? '分类' : 'Category'}<input bind:value={form.category} /></label>
						<label class="cs-label">
							{zh ? '标签' : 'Tags'} ({form.tags.length}/24)<input
								bind:value={tag}
								placeholder={zh ? '最多 40 字，回车确认' : '40 chars, press Enter'}
								onkeydown={(e) => {
									if (['Enter', ',', '，'].includes(e.key) && !e.isComposing) {
										e.preventDefault()
										addTag()
									}
								}}
								onblur={addTag}
							/>
						</label>
						{#if runeLength(tag.trim()) > 40 || (tag.trim() && form.tags.length >= 24)}<small class="issue">
								{zh ? '最多 24 个标签，每个 40 字。' : 'Up to 24 tags, 40 characters each.'}
							</small>{/if}
						<div class="line">
							{#each form.tags as name, i}<button class="chip" onclick={() => form.tags.splice(i, 1)}>
									{name}<X size={12} />
								</button>{/each}
						</div>
						<label class="cs-label">
							{zh ? '阅读主题' : 'Reading theme'}<select bind:value={form.theme}>
								{#each COMPASS_ENTRY_THEMES as t}<option value={t}>{themes[t][zh ? 0 : 1]}</option>{/each}
							</select>
						</label>
						<p class="calm">
							{zh
								? '保存会生成可恢复的修订。草稿只保存在本机浏览器，切勿在公共设备留下私密草稿。'
								: 'Saving keeps a revision. Drafts remain in this browser. Discard sensitive drafts on shared devices.'}
						</p>
					</fieldset>
				</div>
			</div>
		{/if}
	</div>
</div>
{#if confirming}
	<Modal
		{lang}
		kicker="COMPASS"
		title={zh ? '放弃本机草稿？' : 'Discard local draft?'}
		close={() => (confirming = false)}
	>
		<p>
			{zh
				? '未提交的文字将被移除，已保存版本保持不变。'
				: 'Removes unsaved text. Saved versions are unchanged.'}
		</p>
		{#snippet footer()}<button class="action solid" onclick={reset}>
				{zh ? '放弃草稿' : 'Discard draft'}
			</button>{/snippet}
	</Modal>
{/if}

<style>
	.layout,
	.compare {
		display: grid;
		grid-template-columns: minmax(0, 1fr) clamp(242px, 24cqw, 348px);
		align-items: start;
		gap: 14px;
	}
	.primary,
	.details {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 12px;
		margin: 0;
	}
	.primary .type {
		width: auto;
	}
	.detail-toggle {
		display: none;
	}
	.title,
	.subtitle {
		display: block;
		color: var(--ink);
		border: 0;
		width: 100%;
		background: var(--surface);
		padding: 10px 0;
	}
	.title {
		font: 740 clamp(1.4rem, 2.4cqw, 2.6rem)/1.4 var(--book);
	}
	.subtitle {
		font-size: 1rem;
		border-bottom: 1px solid var(--line);
		margin-bottom: 14px;
	}
	.controls {
		position: sticky;
		z-index: 4;
		top: 0;
		background: var(--paper);
		padding: 8px 0;
		margin-bottom: 4px;
	}
	.controls small {
		flex: 1;
		min-width: 13ch;
	}
	.read :global(svg) {
		display: none;
	}
	.compare {
		grid-template-columns: repeat(2, minmax(0, 1fr));
		margin-bottom: 20px;
	}
	.compare article {
		max-height: 52dvh;
		overflow: auto;
		background: var(--paper);
		padding: 16px;
	}
	.chip {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 0.81rem;
		padding: 5px;
		background: var(--paper);
	}
	@container compass (max-width:820px) {
		.layout,
		.compare {
			grid-template-columns: minmax(0, 1fr);
		}
		.controls {
			gap: 4px;
		}
		.controls small {
			font-size: 0.77rem;
		}
		.detail-toggle {
			display: inline-flex;
			margin-bottom: 8px;
		}
		.details:not(.revealed) {
			display: none;
		}
	}
	@container compass (max-width:490px) {
		.controls {
			flex-wrap: wrap;
			justify-content: flex-end;
		}
		.controls small {
			order: 1;
			flex: 0 0 100%;
			min-height: 1.25em;
			line-height: 1.25;
		}
	}
	@container compass (max-width:370px) {
		.read :global(svg) {
			display: block;
		}
		.read span {
			display: none;
		}
	}
</style>
