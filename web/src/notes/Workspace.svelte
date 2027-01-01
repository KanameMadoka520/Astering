<script lang="ts">
	import { noteScope } from './link'
	import { localize } from '../i18n/messages.svelte'
	import { Failure } from '../core/session'
	import { openView } from '../core/viewLoader'
	import Preview from './Preview.svelte'
	import { onDestroy, onMount, tick, untrack } from 'svelte'
	import {
		ArrowLeft,
		PanelLeftClose,
		PanelLeftOpen,
		Pin,
		PinOff,
		Save,
		Ellipsis,
		FileText,
		AudioLines,
		Sparkles,
		Trash2,
		ArrowDownToLine,
		PanelTop,
		Check,
		TriangleAlert,
	} from '@lucide/svelte'
	import Modal from '../drive/Modal.svelte'
	import { downloadBlob } from '../drive/service'
	import { size } from '../drive/model'
	import {
		plain,
		same,
		validate,
		bytes,
		dateTime,
		target,
		isId,
		type Article,
		type Context,
		type Text,
	} from './model'
	import { remove, save, record, pages, changed, forgetUnavailableNote } from './api'
	import SharingBar from './SharingBar.svelte'
	import type { LiveActions, Writer } from './sharedWriting'
	import type { NoteCollaboration, NotePeer } from '@sdk/types.gen'
	import type { CollaborationTab } from './collabPanel'
	let {
		session,
		lang,
		nav,
		focused = $bindable(false),
		note,
		missing,
		deleted,
		stale,
		page,
		reload,
		zone,
	}: Context & {
		focused: boolean
		note: Article
		missing: boolean
		deleted: boolean
		page: number
		stale: boolean
		reload: (checkingRemoval?: boolean) => Promise<Article>
		zone: string
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	const life = new AbortController()
	let base = $state.raw(untrack(() => note))
	let form = $state(untrack(() => plain(note)))
	let articleTitle = $derived(form.title.trim() || (zh ? '未命名笔记' : 'Untitled note'))
	let dirty = $derived(!same(base, form))
	let draftTitle = $derived(form.title !== base.title)
	let draftArticle = $derived(form.content !== base.content)
	let keptDraft = $derived(draftTitle || draftArticle)
	let saving = $state(false),
		deleting = $state(false),
		loading = $state(false),
		recording = $state(false),
		pendingCaption = $state(false),
		segmentDraft = $state(false),
		applying = $state(false)
	let latest = $state.raw<Article>()
	let conflict = $state(false)
	let message = $state<
		'title' | 'content' | 'network' | 'compare' | 'deleted' | 'review' | 'refresh' | 'append' | ''
	>('')
	let tab = $state<'article' | 'transcript'>('article'),
		preview = $state(false)
	let more = $state(false),
		confirming = $state(false),
		comparing = $state(false),
		organizing = $state(false)
	let removalCheck = $state<'' | 'pending' | 'present'>('')
	let area = $state<HTMLTextAreaElement>()
	let moreButton = $state<HTMLButtonElement>()
	let touch = $state(false)
	let sectionBar = $state<HTMLElement>()
	let transcriptPanel = $state<HTMLElement>()
	const panelID = $props.id()
	let owner = $derived(!note.role || note.role === 'owner')
	let viewer = $derived(note.role === 'viewer')
	let peers = $state.raw<NotePeer[]>([])
	let connectivity = $state<'online' | 'offline' | 'retry' | 'failed'>('online')
	let collaboration = $state<CollaborationTab>()
	let openedFrom: HTMLButtonElement | undefined
	let editor = $state<Writer>()
	let incarnation = $state(0)
	let observed = untrack(() => note.collab_version ?? 0)
	$effect(() => {
		const version = note.collab_version ?? 0
		if (!version || version === observed || missing) return
		observed = version
		const members = ['notes', 'collaboration', note.id]
		const previous = session.cache.getQueryData<NoteCollaboration>(members)
		if (previous && previous.version < version) {
			void session.cache.invalidateQueries({ queryKey: members })
		}
		void session.cache.invalidateQueries({ queryKey: ['notes', 'activity', note.id] })
	})
	function showCollaboration(tab: CollaborationTab, button: HTMLButtonElement) {
		openedFrom = button
		collaboration = tab
	}
	function closeCollaboration() {
		collaboration = undefined
		const from = openedFrom
		void tick().then(() => {
			if (!missing && from?.isConnected) from.focus({ preventScroll: true })
		})
	}
	function membership(result: NoteCollaboration | null) {
		if (missing || life.signal.aborted || session.signal.aborted) return
		if (!result) {
			closeCollaboration()
			const id = note.id
			void forgetUnavailableNote(session, id, life.signal).catch(() => {})
			void reload().catch(() => {})
			return
		}
		if ((note.collab_version ?? 0) >= result.version) return
		const total = result.members.length
		session.cache.setQueryData<Article>(record(note.id), (current) =>
			!current || (current.collab_version ?? 0) >= result.version
				? current
				: {
						...current,
						shared: total > 1,
						role: result.role,
						member_count: total,
						collab_version: result.version,
					},
		)
		changed(session, true)
	}
	const writing: LiveActions = {
		get session() {
			return session
		},
		base: () => base,
		form: () => form,
		active: () => !missing && !conflict && !deleting && !life.signal.aborted && !session.signal.aborted,
		writable: () => !viewer && !missing && !applying && !deleting && !conflict,
		saving: (working) => {
			saving = working
		},
		status: (state) => {
			connectivity = state
		},
		showPeers: (list) => {
			peers = list
		},
		refresh: () => reload(),
		conflict(next) {
			latest = next
			conflict = true
		},
		commit(confirmed, fields) {
			if (missing || life.signal.aborted || session.signal.aborted) return
			const previous = base
			base = confirmed
			if (!same(form, fields)) form = fields
			session.cache.setQueryData<Article>(record(confirmed.id), confirmed)
			if (previous.segment_count !== confirmed.segment_count)
				void session.cache.invalidateQueries({ queryKey: pages(confirmed.id) })
			if (!session.realtime) void session.cache.invalidateQueries({ queryKey: ['notes', 'list'] })
			void session.cache.invalidateQueries({ queryKey: ['storage'], refetchType: 'none' })
		},
	}
	$effect(() => {
		if (!note.shared) {
			peers = []
			connectivity = 'online'
		}
		if (viewer || missing) {
			organizing = false
			confirming = false
			applying = false
		}
		if (missing) {
			collaboration = undefined
			peers = []
		}
	})

	let lock = $derived(saving || deleting || loading || applying)
	let reason = $derived({
		title: zh ? '标题不能为空，最多 250 个字。' : 'Enter a title of 1–250 characters.',
		content: zh ? '正文不能超过 8 MiB 或包含空字符。' : 'Text must be at most 8 MiB with no null characters.',
		network: zh
			? '保存未确认。草稿已保留，请重试。'
			: 'Save unconfirmed. Your draft is retained. Retry to check.',
		compare: zh
			? '无法读取最新版本，请检查网络和权限。'
			: 'Could not read the latest version. Check access and connection.',
		deleted: zh ? '删除未确认。请重新读取后核对。' : 'Deletion not confirmed. Reload to check.',
		pending: zh
			? '删除未确认。请核对服务器中的笔记。'
			: 'Deletion not confirmed. Check the note on the server.',
		present: zh
			? '删除未确认。服务器仍可读取这篇笔记。'
			: 'Deletion not confirmed. The note is still available.',
		review: zh ? '已保留草稿，请先检查内容，再点保存。' : 'Draft kept. Review before saving.',
		refresh: zh ? '无法刷新笔记。请检查网络。' : 'Refresh failed. Check your connection.',
		append: zh ? '本次追加会超过 8 MiB，正文未修改。' : 'Appending would exceed 8 MiB. No changes were made.',
	})
	let status = $derived(
		conflict
			? zh
				? '版本冲突'
				: 'Version conflict'
			: saving
				? zh
					? '正在保存'
					: 'Saving'
				: dirty
					? zh
						? '草稿未保存'
						: 'Unsaved'
					: zh
						? '已保存'
						: 'Saved',
	)
	let match = $derived(Number(nav.url.searchParams.get('segment')))
	let initial = $derived(nav.url.searchParams.get('section') || '')
	let route = $derived(nav.url.href)
	let expanded = $state(false)
	let bypass = false
	let newest: Article | undefined
	let unconfirmed: { revision: number; fields: Text } | undefined
	let retryTranscript = $state(0)
	function edit() {
		if (message === 'title' || message === 'content' || message === 'append') message = ''
	}
	function sync(next: Article) {
		base = next
		form = plain(next)
		conflict = false
		latest = undefined
		unconfirmed = undefined
		message = ''
	}
	function confirmSave(next: Article) {
		const attempt = unconfirmed
		if (!attempt || next.revision <= attempt.revision) return false
		unconfirmed = undefined
		if (!same(next, { ...attempt.fields, title: attempt.fields.title.trim() })) return false
		if (same(form, attempt.fields)) sync(next)
		else {
			base = next
			message = dirty ? 'review' : ''
		}
		return true
	}
	function reconcile(next: Article) {
		if (next.id !== base.id || missing || life.signal.aborted || session.signal.aborted) return
		if (next.shared && editor) {
			if (
				next.revision > base.revision ||
				next.segment_count > base.segment_count ||
				next.collab_version !== base.collab_version
			)
				editor.readSoon()
			return
		}
		if (saving) {
			if (!newest || newest.revision < next.revision) newest = next
			return
		}
		if (next.revision === base.revision) {
			base = next
			return
		}
		if (next.revision < base.revision) return
		if (confirmSave(next)) return
		if (dirty) {
			conflict = true
			latest = next
		} else sync(next)
	}
	$effect(() => {
		const incoming = note
		untrack(() => reconcile(incoming))
	})
	$effect(() => {
		void route
		const transcript = isId(match) || initial === 'transcript'
		tab = transcript ? 'transcript' : 'article'
		preview = initial === 'preview'
		if (transcript) expanded = true
	})
	// Coalesce bursts without holding an entire paragraph until the writer pauses.
	let startedTyping: number | undefined
	$effect(() => {
		if (
			viewer ||
			!dirty ||
			lock ||
			conflict ||
			message ||
			confirming ||
			stale ||
			missing ||
			(note.shared && (!editor || connectivity !== 'online'))
		) {
			startedTyping = undefined
			return
		}
		void form.title
		void form.content
		void form.pinned
		const now = performance.now()
		startedTyping ??= now
		const delay = note.shared ? Math.min(330, Math.max(0, 1200 - (now - startedTyping))) : 1200
		const timer = setTimeout(() => {
			startedTyping = undefined
			void write()
		}, delay)
		return () => clearTimeout(timer)
	})
	onMount(() => {
		const pointer = matchMedia('(pointer: coarse)')
		const updatePointer = () => (touch = pointer.matches)
		updatePointer()
		pointer.addEventListener('change', updatePointer)
		const unguard = nav.guard((leaving) => {
			if (bypass || life.signal.aborted || session.signal.aborted) return true
			const pending = dirty || recording || segmentDraft || pendingCaption || lock
			if (missing ? !deleted || !keptDraft : !pending) return true
			if (leaving) return false
			if (lock && !missing) return false
			return window.confirm(
				recording && !missing
					? zh
						? '录音尚未结束，离开可能丢失未确认的片段或未保存的编辑。仍要离开吗？'
						: 'Recording in progress. Unconfirmed audio and unsaved edits may be lost. Leave?'
					: pendingCaption && !missing
						? zh
							? '仍有未确认的字幕。你可以留下核对或复制，或离开并舍弃草稿。仍要离开吗？'
							: 'There are unconfirmed captions. Stay to check or copy them, or leave and discard the drafts. Leave?'
						: zh
							? '仍有未保存的内容，确认离开并放弃草稿吗？'
							: 'Leave and discard unsaved changes?',
			)
		})
		return () => {
			pointer.removeEventListener('change', updatePointer)
			unguard()
		}
	})
	onDestroy(() => life.abort())
	async function refresh() {
		if (loading || deleting) return
		loading = true
		try {
			const fresh = await reload()
			if (life.signal.aborted) return
			reconcile(fresh)
			if (conflict) {
				latest = fresh
				comparing = true
			} else message = unconfirmed ? 'network' : ''
		} catch {
			message = 'compare'
		} finally {
			loading = false
		}
	}
	function adopt(keep: boolean) {
		if (!latest || lock) return
		if (keep && viewer) return
		if (note.shared) incarnation++
		if (keep) {
			base = latest
			conflict = false
			latest = undefined
			message = dirty ? 'review' : ''
		} else sync(latest)
		comparing = false
	}
	async function write() {
		if (lock || conflict || !dirty || missing || viewer) return
		const problem = validate(form)
		if (problem) {
			message = problem
			return
		}
		if (note.shared) {
			message = ''
			await editor?.save()
			return
		}
		const sent = plain(form)
		saving = true
		message = ''
		try {
			if (unconfirmed) {
				const fresh = await reload()
				if (life.signal.aborted || session.signal.aborted || missing) return
				if (fresh.revision !== base.revision) {
					if (!confirmSave(fresh)) {
						unconfirmed = undefined
						conflict = true
						latest = fresh
					}
					return
				}
				unconfirmed = undefined
			}
			const final = await save(session, base.id, sent, base.revision, life.signal)
			if (life.signal.aborted || session.signal.aborted) return
			if (same(form, sent)) sync(final)
			else base = final
		} catch (e) {
			if (life.signal.aborted || session.signal.aborted || missing) return
			const status = e instanceof Failure ? e.status : 0
			if (status === 409) conflict = true
			else {
				if (!status || status === 408 || status >= 500)
					unconfirmed ??= { revision: base.revision, fields: sent }
				message = 'network'
				if (status === 403 || status === 404) void reload().catch(() => {})
			}
		} finally {
			saving = false
			if (newest) {
				const next = newest
				newest = undefined
				reconcile(next)
			}
		}
	}
	function shortcut(e: KeyboardEvent) {
		if (missing) return
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !e.isComposing) {
			e.preventDefault()
			if (!document.querySelector('dialog[open]')) void write()
		}
	}
	async function focusMore() {
		await tick()
		if (!more && !confirming && !missing && !life.signal.aborted && !session.signal.aborted) {
			moreButton?.focus({ preventScroll: true })
		}
	}
	function closeMore() {
		more = false
		void focusMore()
	}
	function closeDelete() {
		confirming = false
		void focusMore()
	}
	function download(ext: 'txt' | 'md') {
		const title = form.title.replace(/[\r\n]/g, ' ')
		const heading = (ext === 'md' ? '# ' : '') + title + '\n\n'
		const body = deleted
			? (draftTitle ? heading : '') + (draftArticle ? form.content : '')
			: heading + form.content + '\n'
		const name =
			(deleted && !draftTitle ? '' : form.title.trim().slice(0, 120)) || (deleted ? 'draft' : 'note')
		downloadBlob(session, new Blob([body], { type: 'text/plain;charset=utf-8' }), name + '.' + ext)
		closeMore()
	}
	let removal = $state.raw<Article>()
	const removalBlocked = $derived(
		lock || recording || dirty || conflict || segmentDraft || pendingCaption || removalCheck === 'pending',
	)
	function ask() {
		if (!owner || removalBlocked) return
		more = false
		removal = note
		confirming = true
	}
	async function erase() {
		if (
			removalBlocked ||
			!owner ||
			!removal ||
			removal?.revision !== note.revision ||
			removal?.segment_count !== note.segment_count
		)
			return
		deleting = true
		removalCheck = ''
		try {
			await remove(session, removal, life.signal)
			if (life.signal.aborted || session.signal.aborted) return
			confirming = false
			bypass = true
			nav.go(target(0, page, undefined, undefined, noteScope(nav.url.searchParams.get('scope'))), true)
		} catch (e) {
			if (life.signal.aborted || session.signal.aborted) return
			closeDelete()
			const status = e instanceof Failure ? e.status : 0
			if (!status || [401, 403, 404, 408, 429].includes(status) || status >= 500) await checkRemoval()
			else {
				message = 'deleted'
				if (status === 409) void reload().catch(() => {})
			}
		} finally {
			deleting = false
		}
	}
	async function checkRemoval() {
		if (loading || life.signal.aborted || session.signal.aborted) return
		loading = true
		removalCheck = 'pending'
		try {
			const fresh = await reload(true)
			if (life.signal.aborted || session.signal.aborted) return
			reconcile(fresh)
			removalCheck = 'present'
		} catch {
			// The detail query hides an inaccessible note. Other failures leave the check open.
		} finally {
			loading = false
		}
	}
	function append(value: string) {
		if (viewer || lock || !value.trim() || conflict || (note.shared && !editor)) return false
		const suffix = form.content
			? (form.content.endsWith('\n\n') ? '' : form.content.endsWith('\n') ? '\n' : '\n\n') + value
			: value
		const combined = form.content + suffix
		if (bytes(combined) > 8388608) {
			message = 'append'
			return false
		}
		if (note.shared) editor?.append(suffix)
		else form.content = combined
		tab = 'article'
		preview = false
		message = ''
		tick().then(() => {
			if (area) {
				area.focus()
				area.setSelectionRange(form.content.length, form.content.length)
				area.scrollTop = area.scrollHeight
			}
		})
		return true
	}
	function showPanel(section: 'article' | 'transcript') {
		tab = section
		if (section === 'transcript') expanded = true
	}
	function focusTranscript() {
		showPanel('transcript')
		if (matchMedia('(min-width: 900px)').matches) {
			void tick().then(() => transcriptPanel?.focus({ preventScroll: true }))
		}
	}
	function sectionKey(event: KeyboardEvent, at: number) {
		const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
		const next =
			event.key === 'Home' ? 0 : event.key === 'End' ? 2 : direction ? (at + direction + 3) % 3 : at
		if (next === at || !sectionBar) return
		event.preventDefault()
		if (next === 2) showPanel('transcript')
		else {
			preview = next === 1
			showPanel('article')
		}
		sectionBar.querySelectorAll('button')[next]?.focus()
	}
</script>

<svelte:window onkeydown={shortcut} />
{#snippet offline(action: () => void)}
	<div class="stage">
		<p role="alert">
			{zh ? '组件暂时无法加载，草稿仍在当前页面。' : 'Could not load this section. Your draft is still here.'}
		</p>
		<button class="action frame" onclick={action}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
	</div>
{/snippet}
<div class="workspace" data-note-role={missing ? undefined : (note.role ?? 'owner')}>
	{#if missing}
		<div class={['stage', { recovery: deleted }]}>
			<p role={deleted ? 'status' : 'alert'}>
				{#if !deleted}
					{zh ? '笔记不存在或当前账号没有查看权限。' : 'This note does not exist or is unavailable.'}
				{:else}{keptDraft
						? zh
							? '笔记已删除，草稿仍在此标签页。'
							: 'Note deleted. Your draft is still in this tab.'
						: zh
							? '笔记已删除。'
							: 'Note deleted.'}{/if}
			</p>
			{#if deleted && draftTitle}<input
					class="title"
					readonly
					value={form.title}
					aria-label={zh ? '草稿标题' : 'Draft title'}
				/>{/if}
			{#if deleted && draftArticle}<textarea
					rows="5"
					readonly
					value={form.content}
					aria-label={zh ? '草稿正文' : 'Draft article'}></textarea>{/if}
			<div class="exports">
				{#if deleted && keptDraft}<button class="action frame" onclick={() => download('md')}>
						{zh ? '导出 Markdown' : 'Export Markdown'}
					</button>{/if}
				<button
					class="action frame"
					onclick={() =>
						nav.go(target(0, page, undefined, undefined, noteScope(nav.url.searchParams.get('scope'))))}
				>
					{zh ? '返回目录' : 'Back to notes'}
				</button>
			</div>
		</div>
	{:else}
		<header class="toolbar" data-voice-reference={'/notes/' + note.id}>
			<button
				class="icon-key fold"
				aria-label={focused
					? zh
						? '显示笔记目录'
						: 'Show note list'
					: zh
						? '收起笔记目录'
						: 'Hide note list'}
				aria-expanded={!focused}
				onclick={() => (focused = !focused)}
			>
				{#if focused}<PanelLeftOpen size={17} />{:else}<PanelLeftClose size={17} />{/if}
			</button>
			<button
				class="icon-key back"
				aria-label={zh ? '返回目录' : 'Back to notes'}
				onclick={() =>
					nav.go(target(0, page, undefined, undefined, noteScope(nav.url.searchParams.get('scope'))))}
			>
				<ArrowLeft size={18} />
			</button>
			{#if !viewer}
				<button
					class="icon-key"
					aria-label={zh ? '置顶笔记' : 'Pin note'}
					aria-pressed={form.pinned}
					disabled={deleting || applying}
					onclick={() => (form.pinned = !form.pinned)}
				>
					{#if form.pinned}<PinOff size={17} />{:else}<Pin size={17} />{/if}
				</button>
			{/if}
			<div role="status" class={['status', { warning: dirty || conflict || connectivity !== 'online' }]}>
				{#if connectivity !== 'online'}{connectivity === 'offline'
						? localize('notes.writing.offline', zh ? '离线' : 'Offline')
						: connectivity === 'failed'
							? localize('notes.writing.failed', zh ? '保存失败' : 'Save failed')
							: localize('notes.writing.retrying', zh ? '重连中' : 'Retrying')}
				{:else if viewer && !dirty}{zh ? '只读笔记' : 'Read-only note'}
				{:else}
					{#if conflict}<TriangleAlert size={14} />{:else if !dirty}<Check size={14} />{/if}{status}
				{/if}
			</div>
			{#if !viewer}
				<button
					class="action arona"
					aria-label={zh ? '整理' : 'Organize'}
					title={zh ? '整理' : 'Organize'}
					onclick={() => (organizing = true)}
				>
					<Sparkles size={16} /><span>{zh ? '整理' : 'Organize'}</span>
				</button>
				<button
					class="action solid"
					aria-label={localize('misc.save', zh ? '保存' : 'Save')}
					title={localize('misc.save', zh ? '保存' : 'Save')}
					disabled={lock || !dirty || conflict}
					onclick={write}
				>
					<Save size={16} /><span>{localize('misc.save', zh ? '保存' : 'Save')}</span>
				</button>
			{/if}
			<button
				class="icon-key"
				bind:this={moreButton}
				aria-label={zh ? '更多操作' : 'More actions'}
				aria-haspopup="dialog"
				onclick={() => (more = true)}
			>
				<Ellipsis size={18} />
			</button>
		</header>
		{#if (viewer && dirty) || (connectivity !== 'online' && note.shared && dirty)}
			<div class="notice" role="status">
				<span>
					{viewer
						? localize(
								'notes.writing.toReader',
								zh
									? '你已改为仅查看。未同步的编辑仍在本页，可从更多操作导出。'
									: 'You can now only view this note. Export your unsynced draft from More actions.',
							)
						: localize(
								'notes.writing.unsent',
								zh
									? '改动保留在当前标签页，请在保存成功前保持页面打开。'
									: 'Changes are in this tab. Keep it open until they sync.',
							)}
				</span>
				{#if !viewer}<button class="action frame" disabled={saving} onclick={write}>
						{localize('sharing.retry', zh ? '重试' : 'Retry')}
					</button>{/if}
			</div>
		{/if}
		{#if conflict || message || stale || removalCheck}<div class="notice" role="alert">
				<span>
					{removalCheck === 'pending'
						? reason.pending
						: conflict
							? zh
								? '服务器已有更新。自动保存已暂停，草稿已保留。'
								: 'The server has a new version. Autosave paused. Draft retained.'
							: reason[message || removalCheck || 'refresh']}
				</span>
				{#if removalCheck === 'pending'}<button class="action frame" disabled={lock} onclick={checkRemoval}>
						{zh ? '核对删除结果' : 'Check deletion'}
					</button>{:else if conflict || stale || message === 'deleted'}<button
						class="action frame"
						disabled={lock}
						onclick={refresh}
					>
						{conflict ? (zh ? '比较版本' : 'Compare') : localize('sharing.retry', zh ? '重试' : 'Retry')}
					</button>{/if}
			</div>{/if}
		<div class="sheet">
			{#if focused}
				<h1 class="article-heading">{articleTitle}</h1>
			{:else}
				<h1 class="article-heading narrow-title">{articleTitle}</h1>
				<h2 class="article-heading wide-title">{articleTitle}</h2>
			{/if}
			<input
				class="title"
				title={form.title}
				aria-label={zh ? '笔记标题' : 'Note title'}
				disabled={applying || deleting}
				readonly={viewer}
				placeholder={zh ? '标题' : 'Title'}
				oninput={edit}
				bind:value={form.title}
			/>
			<SharingBar {note} {zh} me={session.user.id ?? 0} {peers} open={showCollaboration} />
			<nav
				class="tabs"
				data-note-sections={note.id}
				aria-label={zh ? '笔记分区' : 'Note sections'}
				bind:this={sectionBar}
			>
				<button
					class="action"
					data-voice-section="article"
					aria-pressed={tab === 'article' && !preview}
					aria-controls={panelID + '-article'}
					onkeydown={(event) => sectionKey(event, 0)}
					onclick={() => {
						preview = false
						showPanel('article')
					}}
				>
					<FileText size={15} />{zh ? '正文' : viewer ? 'Text' : 'Edit'}
				</button>
				<button
					class="action"
					data-voice-section="preview"
					aria-pressed={tab === 'article' && preview}
					aria-controls={panelID + '-article'}
					onkeydown={(event) => sectionKey(event, 1)}
					onclick={() => {
						preview = true
						showPanel('article')
					}}
				>
					<PanelTop size={15} />{zh ? '预览' : 'Read'}
				</button>
				<button
					class="action"
					data-voice-section="transcript"
					aria-pressed={tab === 'transcript'}
					aria-controls={expanded ? panelID + '-transcript' : undefined}
					aria-describedby={recording ? panelID + '-recording' : undefined}
					onkeydown={(event) => sectionKey(event, 2)}
					onclick={focusTranscript}
				>
					<AudioLines size={16} />{zh ? '转录' : 'Transcript'}
					{#if !viewer}<span class="dictate">
							{localize('notes.writing.dictate', zh ? '· 听写' : '· Dictate')}
						</span>{/if}
					<span class="digits">{note.segment_count}</span>{#if recording}<i aria-hidden="true"></i>{/if}
				</button>
				{#if recording}<span id={panelID + '-recording'} hidden>
						{zh ? '正在进行听写' : 'Recording in progress'}
					</span>{/if}
				<span class="digits version">REV {base.revision} · {size(note.content_bytes)}</span>
			</nav>
			<div class={['panels', { source: tab === 'transcript' }]} data-note-panel={note.id} data-active={tab}>
				<div class="article" id={panelID + '-article'}>
					{#if note.shared}
						{#key incarnation}
							{#await openView('notes/SharedEditor', () => import('./SharedEditor.svelte'), incarnation > 0)}
								{#if !preview}<div class="stage" role="status">
										{localize('notes.writing.opening', zh ? '正在连接协作文档…' : 'Opening shared editor…')}
									</div>{/if}
							{:then module}
								<module.default
									bind:this={editor}
									actions={writing}
									{zh}
									hidden={preview}
									readonly={viewer || applying || deleting}
									oninput={(value) => {
										form.content = value
										edit()
									}}
								/>
							{:catch}
								{@render offline(() => incarnation++)}
							{/await}
						{/key}
					{/if}
					{#if preview}
						<Preview {lang} {nav} text={form.content} />
					{:else if !note.shared}
						<textarea
							data-voice-scroll="article"
							aria-label={zh ? '笔记正文' : 'Article'}
							spellcheck={false}
							disabled={applying || deleting}
							bind:this={area}
							oninput={edit}
							bind:value={form.content}
							placeholder={touch
								? zh
									? '从这里开始写。支持 Markdown，点按顶部的「保存」。'
									: 'Start writing. Supports Markdown. Tap Save above.'
								: zh
									? '从这里开始写。支持 Markdown，按 Ctrl / ⌘ + S 保存。'
									: 'Start writing. Supports Markdown. Press Ctrl / ⌘ + S to save.'}></textarea>
					{/if}
				</div>
				{#if expanded}
					<div
						class="transcript"
						id={panelID + '-transcript'}
						role="region"
						aria-label={zh ? '原始转录' : 'Raw transcript'}
						tabindex="-1"
						bind:this={transcriptPanel}
					>
						{#key retryTranscript}{#await openView('notes/Transcript', () => import('./Transcript.svelte'))}<div
									class="stage"
								>
									{zh ? '正在读取分段…' : 'Loading transcript…'}
								</div>{:then panel}
								<panel.default
									{session}
									{lang}
									{nav}
									{note}
									{append}
									bind:recording
									bind:pendingCaption
									bind:segmentDraft
									active={tab === 'transcript'}
									locked={lock || conflict}
									match={isId(match) ? match : undefined}
								/>
							{:catch}{@render offline(() => retryTranscript++)}{/await}{/key}
					</div>
				{/if}
			</div>
		</div>
	{/if}
</div>
{#if collaboration && !missing}
	<Modal
		{lang}
		bodyOnly
		wide
		title={localize('notes.writing.dialog', zh ? '笔记协作' : 'Note collaboration')}
		kicker="NOTES"
		close={closeCollaboration}
	>
		{#await openView('notes/Collaboration', () => import('./Collaboration.svelte'))}
			<div class="stage" role="status">
				{localize('notes.writing.panelLoading', zh ? '正在读取协作信息…' : 'Loading collaboration…')}
			</div>
		{:then module}
			<module.default
				{session}
				id={note.id}
				{zh}
				{zone}
				initial={collaboration}
				onchange={membership}
				onclose={closeCollaboration}
			/>
		{:catch}
			<div class="stage">
				<p role="alert">
					{localize(
						'notes.writing.panelFailed',
						zh
							? '无法打开协作面板。请检查网络后重试。'
							: 'Unable to load collaboration. Check your connection.',
					)}
				</p>
				<button class="action frame" onclick={closeCollaboration}>
					{localize('misc.close', zh ? '关闭' : 'Close')}
				</button>
			</div>
		{/await}
	</Modal>
{/if}
{#if more && !missing}
	<Modal {lang} title={zh ? '笔记信息' : 'Note information'} kicker={'NOTES / ' + note.id} close={closeMore}>
		<p>{note.title}</p>
		<p class="hint">
			{zh ? '正文' : 'Article'} · {size(note.content_bytes)}<br />{zh ? '原始转录' : 'Original transcript'} · {note.segment_count}
			· {size(note.transcript_bytes)}<br />{zh ? '更新于' : 'Updated'}
			{dateTime(note.updated, zone, lang, true)}
		</p>
		<div class="exports">
			{#each ['md', 'txt'] as format}<button
					class="action frame"
					onclick={() => download(format === 'md' ? 'md' : 'txt')}
				>
					<ArrowDownToLine size={16} />{zh ? '导出' : 'Export'}
					{format.toUpperCase()}
				</button>{/each}
		</div>
		<p class="hint">
			{zh ? '导出编辑器中的当前正文，包含尚未保存的更改。' : 'Exports current text including unsaved edits.'}
		</p>
		{#if pendingCaption}
			<p class="hint" role="status">
				{zh
					? '未确认的字幕不在导出正文里。删除笔记前，请先到「转录」核对字幕，保留需要的文字后再清除草稿。'
					: 'Unconfirmed captions are excluded from the export. Before deleting this note, review them in Transcript, keep the text you need and clear the drafts.'}
			</p>
		{/if}
		{#snippet footer()}{#if owner}<button class="action danger" disabled={removalBlocked} onclick={ask}>
					<Trash2 size={16} />{zh ? '删除笔记' : 'Delete note'}
				</button>{/if}{/snippet}
	</Modal>
{/if}
{#if confirming && removal && !missing}
	<Modal
		{lang}
		title={zh ? '永久删除笔记？' : 'Permanently delete note?'}
		kicker={'NOTES / ' + removal.id}
		locked={deleting}
		close={closeDelete}
	>
		<p>{removal.title}</p>
		<p>
			{zh
				? '将同时删除正文、原始转录及整理记录，无法恢复。'
				: 'The article, transcript, and organization records will be erased permanently.'}
		</p>
		<p class="notice">
			{removal?.segment_count}
			{zh ? '段原始转录' : removal?.segment_count === 1 ? 'original segment' : 'original segments'} · {size(
				removal.transcript_bytes + (removal.content_bytes ?? 0),
			)}
		</p>
		{#if removal?.revision !== note.revision || removal?.segment_count !== note.segment_count}<p
				class="issue"
			>
				{zh ? '笔记已更新，请重新检查。' : 'Note changed. Review it again.'}
			</p>{/if}
		{#snippet footer()}<button class="action" disabled={deleting} onclick={closeDelete}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button
				class="action danger"
				disabled={removalBlocked ||
					removal?.revision !== note.revision ||
					removal?.segment_count !== note.segment_count}
				onclick={erase}
			>
				{zh ? '永久删除' : 'Delete permanently'}
			</button>{/snippet}
	</Modal>
{/if}
{#if comparing && latest && !missing}
	<Modal
		{lang}
		wide
		title={zh ? '比较版本' : 'Compare versions'}
		kicker={'NOTES / ' + note.id}
		close={() => (comparing = false)}
	>
		<div class="compare">
			{#each [form, latest] as side, i}
				<div>
					<h3>
						{i ? (zh ? '服务器版本' : 'Server') : zh ? '本地草稿' : 'Draft'} · {i
							? latest.revision
							: base.revision}
					</h3>
					<strong>
						{side.title}
						{#if side.pinned}<Pin size={16} />{/if}
					</strong>
					<textarea
						readonly
						aria-label={i ? (zh ? '服务器正文' : 'Server article') : zh ? '草稿正文' : 'Draft article'}
						value={side.content}></textarea>
				</div>
			{/each}
		</div>
		<p class="hint">
			{zh
				? '保留草稿后请手动保存。使用服务器版本将放弃本地修改。'
				: 'Save manually after keeping your draft. Using the server version discards your edits.'}
		</p>
		{#snippet footer()}<button class="action frame" onclick={() => adopt(false)}>
				{zh ? '使用服务器版本' : 'Use server version'}
			</button><button class="action solid" disabled={viewer} onclick={() => adopt(true)}>
				{zh ? '保留草稿' : 'Keep draft'}
			</button>{/snippet}
	</Modal>
{/if}
{#if organizing && !missing && !viewer}
	{#await openView('notes/Organize', () => import('./Organize.svelte'))}
		<Modal {lang} title={zh ? '正在打开整理…' : 'Opening…'} kicker="NOTES" close={() => (organizing = false)}>
			<div class="tape"></div>
		</Modal>
	{:then modal}
		<modal.default
			{session}
			{nav}
			{lang}
			{note}
			locked={lock || dirty || conflict || recording}
			bind:applying
			close={() => (organizing = false)}
		/>
	{:catch}
		<Modal
			{lang}
			title={zh ? '无法打开整理' : 'Could not open'}
			kicker="NOTES"
			close={() => (organizing = false)}
		>
			<p role="alert">{zh ? '请检查网络后重试。' : 'Check your network and try again.'}</p>
		</Modal>
	{/await}
{/if}

<style>
	.workspace,
	.sheet,
	.article,
	.transcript {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
		min-height: 0;
	}
	.transcript {
		overflow: auto;
		overscroll-behavior: contain;
	}
	.workspace {
		padding: 0 clamp(10px, 2.4cqw, 42px) 16px;
	}
	.article-heading {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: 0;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.wide-title {
		display: none;
	}
	@container notes (min-width: 861px) {
		.narrow-title {
			display: none;
		}
		.wide-title {
			display: block;
		}
	}
	.recovery {
		width: min(100%, 36rem);
		margin: clamp(14px, 4cqw, 40px) auto;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		text-align: left;
	}
	.recovery textarea {
		width: 100%;
		padding: 10px 12px;
		resize: vertical;
	}
	.sheet {
		max-width: 96rem;
		width: 100%;
		margin-inline: auto;
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 0;
		box-shadow: 0 6px 12px #00000006;
	}
	.sheet::before {
		content: '';
		flex: none;
		height: 5px;
		background: linear-gradient(90deg, var(--accent) 0 42px, var(--ink) 42px);
	}
	.toolbar,
	.tabs,
	.status,
	.notice,
	.exports {
		display: flex;
		gap: 6px;
		align-items: center;
	}
	.toolbar {
		padding: 8px 0;
	}
	.toolbar button[aria-pressed='true'] {
		color: var(--blue);
	}
	.status {
		font-size: 0.77rem;
		line-height: 1.28;
		color: var(--success);
		margin-right: auto;
		gap: 3px;
	}
	.status.warning,
	.notice {
		color: var(--warn);
	}
	.notice {
		background: var(--surface);
		padding: 10px 12px;
		justify-content: space-between;
		font-size: 0.81rem;
		border-inline-start: 3px solid var(--warn);
		margin-bottom: 6px;
	}
	.title {
		font-size: clamp(1.25rem, 2cqw, 2rem);
		font-weight: 730;
		letter-spacing: -0.02em;
		color: var(--ink);
		background: var(--surface);
		border: 0;
		padding: 16px max(clamp(14px, 2cqw, 35px), (100% - 51rem) / 2) 9px;
		width: 100%;
	}
	.title:not(:focus) {
		text-overflow: ellipsis;
	}
	@media (forced-colors: none) {
		.sheet > .title:not(:focus, :disabled, [readonly]) {
			outline: 1px solid var(--ghost);
			outline-offset: -3px;
		}
	}
	.tabs {
		padding: 0 max(clamp(12px, 1.6cqw, 26px), (100% - 52rem) / 2);
		gap: 2px;
		border-bottom: 1px solid var(--line);
	}
	.tabs .action {
		color: var(--muted);
		gap: 6px;
		border-bottom: 2px solid transparent;
	}
	.tabs button[aria-pressed='true'] {
		border-bottom-color: var(--blue);
		color: var(--blue);
	}
	.tabs .version {
		margin-left: auto;
		color: var(--muted);
	}
	.tabs i {
		width: 7px;
		height: 7px;
		background: var(--error);
		border-radius: 100%;
	}
	.panels {
		display: flex;
		flex: 1;
		min-height: 0;
		container: note-panels / inline-size;
	}
	.article textarea {
		display: block;
		width: 100%;
		flex: 1;
		min-height: 0;
		resize: none;
		padding: 17px max(clamp(14px, 2cqw, 35px), (100% - 51rem) / 2);

		border: 0;
		font: 400 1rem/1.82 var(--font);
		color: var(--ink);
		background: repeating-linear-gradient(
				transparent 0 calc(1.82em - 1px),
				color-mix(in srgb, var(--line) 33%, transparent) calc(1.82em - 1px) 1.82em
			)
			local 0 17px var(--surface);
		tab-size: 4;
		overflow-wrap: anywhere;
	}
	textarea:focus-visible,
	.title:focus-visible {
		outline-offset: -1px;
	}
	.panels.source .article,
	.panels:not(.source) .transcript {
		display: none;
	}
	.back {
		display: none;
	}
	.exports {
		margin: 18px 0 8px;
		flex-wrap: wrap;
	}
	.compare {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(20rem, 100%), 1fr));
		gap: 12px;
	}
	.compare textarea {
		display: block;
		width: 100%;
		resize: vertical;
		min-height: 30dvh;
		padding: 14px;
		line-height: 1.6;
		background: var(--surface);
		margin-top: 8px;
	}
	@container note-panels (min-width:44rem) {
		.panels.source .article {
			display: flex;
			flex: 1.17;
			border-right: 1px solid var(--line);
		}
	}
	@container notes (width < 861px) {
		.workspace {
			padding: 0;
		}
		.fold {
			display: none;
		}
		.back {
			display: inline-flex;
		}
		.toolbar {
			background: var(--surface);
			padding: 4px 8px;
			gap: 2px;
		}
		.sheet {
			border-inline: 0;
			border-bottom: 0;
		}
	}
	@media (max-height: 450px) {
		.workspace {
			overflow: auto;
			overscroll-behavior: contain;
		}
		.sheet {
			flex-shrink: 0;
		}
		.panels {
			/* Let the text area scroll its own lines in landscape. A tall
			   minimum makes focusing it scroll the Save button off screen. */
			flex-basis: 7rem;
			flex-shrink: 0;
		}
		.panels.source {
			flex-basis: 260px;
		}
		.transcript > :global(.recorder) {
			flex-shrink: 0;
		}
		.transcript > :global(.stage) {
			flex: 1;
			min-height: 0;
			margin: 0;
			padding: 8px;
			place-content: start center;
			overflow: auto;
		}
	}
	@container notes (max-width:540px) {
		.version {
			display: none;
		}
		.tabs {
			padding: 0 7px;
		}
		.tabs .action,
		.toolbar .action {
			font-size: 0.81rem;
			padding: 5px 8px;
			gap: 4px;
		}
		.toolbar {
			padding: 3px 4px;
			gap: 1px;
		}
		.toolbar .status {
			font-size: 0.72rem;
		}
		.title {
			padding-top: 12px;
		}
	}
	@container notes (max-width:376px) or (max-width:26rem) {
		.toolbar .action :global(svg),
		.status :global(svg),
		.tabs button:not([data-voice-section='transcript']) :global(svg) {
			display: none;
		}
	}

	@container notes (max-width:370px) or (max-width:23rem) {
		.tabs .dictate:lang(en) {
			display: none;
		}
	}
	@container notes (max-width:19rem) {
		.toolbar .action {
			flex: 0 0 44px;
			min-height: 44px;
		}
		.toolbar .action :global(svg) {
			display: inline;
		}
		.toolbar .action span {
			display: none;
		}
		.toolbar .status {
			overflow-wrap: anywhere;
		}
		.tabs .action {
			padding-inline: 5px;
			min-width: 0;
			overflow-wrap: anywhere;
		}
		.tabs .digits {
			font-size: 0.72rem;
		}
	}
</style>
