<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { anticipateFormatting, loadTranscript as transcriptModule } from './loadTranscript'
	import { openView } from '../core/viewLoader'
	import { createQuery } from '@tanstack/svelte-query'
	import { onMount, tick, untrack } from 'svelte'
	import {
		Archive,
		ArchiveRestore,
		ArrowUpRight,
		Download,
		Ellipsis,
		FileDown,
		Files,
		History as HistoryIcon,
		Menu,
		PenLine,
		Pin,
		PinOff,
		Plus,
		Printer,
		Trash2,
		X,
	} from '@lucide/svelte'
	import type { Conversation, ConversationSummary, ChatAttachment, DriveFile } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import Issue from '../shell/Issue.svelte'
	import SourceLink from '../shell/SourceLink.svelte'
	import Attachment from './Attachment.svelte'
	import * as api from './api'
	import { HistoryReader } from './history-reader.svelte'
	import { readingEntry, rememberedReading, rememberReading, type ReadingPosition } from './reading-position'
	import { supportsHistoryWindow } from './history-window'
	import { size, stamp } from './format'
	import { takeDriveFiles } from './driveHandoff'
	import Transfers from './Transfers.svelte'
	import { listen, limit } from './transfers'
	import History from './History.svelte'
	import { chatLink, type Dock } from './companion'
	import portrait from './portrait'
	import CompactionEvidence from './CompactionEvidence.svelte'
	import Agent from './Agent.svelte'
	import './conversations.css'
	import { takeDraft } from '../notes/handoff'
	import { promote } from './composition.svelte'
	import { invalidateDrive } from '../drive/service'

	let {
		session,
		lang,
		nav,
		openMenu,
		dock,
		visible = true,
	}: {
		dock?: Dock
		session: Session
		lang: 'zh-CN' | 'en'
		nav: Navigation
		openMenu?: () => void
		visible?: boolean
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let id = $derived(dock?.id ?? nav.url.searchParams.get('chat') ?? '')
	let routeKey = $derived(dock ? id : nav.url.href)
	let filter = $state(''),
		q = $state(''),
		page = $state(1),
		scope = $state<api.Scope>('active')
	let historyDialog = $state<HTMLDialogElement>(),
		modal = $state<HTMLDialogElement>()
	let app = $state<HTMLDivElement>()
	let narrow = $state(untrack(() => !!dock) || matchMedia('(max-width: 760px)').matches)
	let hidden = $state(false),
		inHistory = $state(false),
		covered = $state(false)
	let command = $state<Command>(),
		target = $state.raw<ConversationSummary>({}),
		title = $state('')
	let choosing = $state(false)
	let handoff = $state.raw<number[]>([])
	let handoffCreated = ''
	let picker = $state.raw<(typeof import('../drive/DrivePicker.svelte'))['default']>()
	let input = $state<HTMLInputElement>(),
		files = $state.raw<File[]>([])
	let failure = $state(''),
		progress = $state(''),
		working = $state(false)
	let request = $state.raw<AbortController>()
	let serial = 0
	let opening = $state(false)
	let localManager = $state(false)
	let manager = $derived(dock ? localManager : nav.url.searchParams.get('panel') === 'preferences')
	function preferences(open: boolean) {
		if (dock) {
			localManager = open
			return
		}
		const url = new URL(nav.url)
		if (open) url.searchParams.set('panel', 'preferences')
		else url.searchParams.delete('panel')
		nav.go(url.href, true)
	}
	let noteDraft = $state.raw<{ id?: string; text: string }>()
	type Command = 'create' | 'manage' | 'details' | 'rename' | 'erase' | 'export' | 'upload' | 'drive'
	$effect.pre(() => {
		if (id) anticipateFormatting()
	})
	let reader = $derived(new HistoryReader(session, id))
	const current = createQuery(() => api.record(session, id, reader.mode === 'full', reader.seeded))
	let detailError = $derived(reader.openError ?? (reader.mode === 'full' ? current.error : undefined))
	let record = $derived.by(() => {
		if (reader.mode === 'window') return reader.head?.conversation
		if (reader.mode !== 'full') return
		return current.data === null || current.data?.id === id ? current.data : reader.fullSnapshot
	})
	let chat = $derived(record?.id === id && !denied(detailError) ? record : undefined)
	let totalTurns = $derived(reader.head?.total_turns ?? chat?.turns?.length ?? 0)
	let turnLabel = $derived(zh ? '轮' : totalTurns === 1 ? 'turn' : 'turns')
	$effect(() => {
		const selected = reader
		untrack(() => {
			if (selected.id)
				void selected.open(returning?.chat === selected.id ? returning.position.index : undefined)
			else void supportsHistoryWindow(selected.session).catch(() => undefined)
		})
		return () => selected.close()
	})
	$effect(() => {
		const selected = reader
		const refresh = () => {
			if (visible && document.visibilityState === 'visible') void selected.refresh()
		}
		window.addEventListener('focus', refresh)
		document.addEventListener('visibilitychange', refresh)
		return () => {
			window.removeEventListener('focus', refresh)
			document.removeEventListener('visibilitychange', refresh)
		}
	})
	$effect(() => {
		const selected = reader
		if (visible) untrack(() => void selected.refresh())
	})
	$effect(() => {
		if (reader.mode === 'full') reader.attached(current.data)
	})
	let active = $derived(!!chat?.compacting || chat?.turns?.at(-1)?.status === 'running')
	let attachmentsLocked = $derived(
		!!chat?.compacting ||
			['running', 'paused', 'awaiting_input', 'awaiting_approval'].includes(
				chat?.turns?.at(-1)?.status ?? '',
			),
	)
	let targetActive = $derived(target.id === chat?.id ? active : target.running === true)
	// A direct link in the compact reader needs only the requested conversation.
	// Only the landing page renders recent titles with the directory closed.
	let showingHistory = $derived(narrow ? inHistory : !hidden)
	let needsHistory = $derived(!id || showingHistory)
	const result = createQuery(() => ({
		...api.directory(session, scope, page, q, visible && showingHistory),
		enabled: needsHistory,
	}))
	let filtering = $derived(filter.trim() !== q)
	let data = $derived(filtering || result.isLoadingError || denied(result.error) ? undefined : result.data)
	let recentReplies = $derived(data?.items?.slice(0, 3).some((item) => item.latest_reply_id))
	function prepareReader() {
		if (!document.hidden && navigator.onLine && !session.signal.aborted && anticipateFormatting())
			void transcriptModule()
	}
	// The directory can render now. Only prepare public code for a likely
	// next action once the title list has painted. Replies stay private.
	$effect(() => {
		if (id || dock || !visible || !recentReplies || manager) return
		let idle: number | undefined
		let frame = requestAnimationFrame(() => {
			if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function')
				idle = requestIdleCallback(prepareReader)
			else frame = requestAnimationFrame(prepareReader)
		})
		return () => {
			cancelAnimationFrame(frame)
			if (idle !== undefined) cancelIdleCallback(idle)
		}
	})
	let unnamed = $derived(zh ? '未命名对话' : 'Untitled chat')
	let chatTitle = $derived(chat?.title || unnamed)
	let transfers = $state<ReturnType<typeof Transfers>>()
	type TranscriptModule = Awaited<ReturnType<typeof transcriptModule>>
	let transcriptCode = $state.raw<Promise<TranscriptModule>>()
	let readerSlot = $state<HTMLElement>()
	let transcript = $state<ReturnType<TranscriptModule['default']>>()
	let priorReading: { owner: Session; key: string; chat: string } | undefined
	let returning = $state.raw<{ chat: string; position: ReadingPosition }>()
	$effect.pre(() => {
		const owner = session
		const chat = dock || nav.url.pathname !== '/ai' ? '' : id
		// Run before the old keyed transcript is removed from the document.
		untrack(() => {
			const key = chat ? readingEntry() : undefined
			if (priorReading?.owner === owner && priorReading.key === key && priorReading.chat === chat) return
			if (priorReading) {
				const previous = priorReading
				const position = transcript?.readingPosition(previous.chat)
				if (position !== undefined)
					rememberReading(previous.owner, previous.key, previous.chat, position ?? undefined)
			}
			priorReading = key ? { owner, key, chat } : undefined
			const position = key ? rememberedReading(owner, key, chat) : undefined
			returning = position ? { chat, position } : undefined
		})
	})
	let receiptLocation = $state.raw<{ reader: HistoryReader; index: number }>()
	function retryTranscript(event: MouseEvent) {
		if (event.detail === 0) readerSlot?.focus({ preventScroll: true })
		transcriptCode = transcriptModule(true)
	}
	$effect.pre(() => {
		if (id) untrack(() => (transcriptCode = transcriptModule()))
	})
	let agent = $state<ReturnType<typeof Agent>>()
	function locate(index: number) {
		receiptLocation = { reader, index }
		close()
	}
	$effect(() => {
		const location = receiptLocation
		if (!location) return
		if (location.reader !== reader) {
			receiptLocation = undefined
			return
		}
		const target = transcript
		if (!target) return
		receiptLocation = undefined
		void tick().then(() => {
			if (target === transcript && location.reader === reader && !session.signal.aborted) {
				void target.move(location.index)
			}
		})
	})
	let dragging = $state(false)

	function denied(error: unknown) {
		return error instanceof Failure && [401, 403, 404].includes(error.status)
	}
	function close() {
		if (noteDraft && !noteDraft.id) noteDraft = undefined
		serial++
		request?.abort()
		request = undefined
		failure = progress = ''
		working = false
		modal?.close()
		command = undefined
		covered = false
		choosing = false
		files = []
		handoff = []
		handoffCreated = ''
	}
	function hideHistory() {
		historyDialog?.close()
		inHistory = false
	}
	function showHistory() {
		if (!narrow) {
			hidden = !hidden
			if (hidden) return
		} else {
			historyDialog?.showModal()
			inHistory = true
		}
		// A recently cached list can miss work from another tab. The first
		// opening already enables the query, so refresh only a cached page here.
		if (result.data) void result.refetch({ cancelRefetch: false })
	}
	function site() {
		hideHistory()
		openMenu?.()
	}
	function open(chatID: string, replace = false) {
		hideHistory()
		close()
		if (dock) dock.select(chatID)
		else nav.go(chatLink(nav, chatID), replace)
	}
	function show(cmd: Command, item: ConversationSummary | Conversation = chat ?? {}) {
		if (working) return
		hideHistory()
		failure = progress = ''
		target = {
			id: item.id,
			title: item.title,
			pinned: item.pinned,
			archived: item.archived,
			running: 'running' in item && item.running === true,
		}
		command = cmd
		title = cmd === 'create' ? '' : (item.title ?? '')

		covered = true
		if (!modal?.open) modal?.showModal()
		void tick().then(() => modal?.querySelector<HTMLInputElement>('input')?.focus())
	}
	function explain(error: unknown) {
		if (command === 'export' && error instanceof RangeError && error.message === 'export_limit')
			return zh
				? '这段会话超出 PDF 下载上限。可尝试打印或导出 ZIP。'
				: 'This conversation exceeds the PDF download limit. Try printing or exporting a ZIP.'
		if (error instanceof RangeError)
			return zh
				? '图片总量超出浏览器排版容量，请改用 ZIP 导出。'
				: 'Too many images to print. Export a ZIP instead.'
		if (error instanceof Failure) {
			if (error.status === 409 && command === 'erase')
				return zh
					? '对话已变化。请先核对当前状态，再删除会话。'
					: 'The conversation changed. Check its current state before deleting it.'
			if (error.status === 409)
				return zh
					? '记录已变化，或文件正在回收站中。请刷新记录后重试。'
					: 'The record changed or the file is in Trash. Refresh and retry.'
			if (error.status === 429)
				return zh ? '此时请求较多，请稍后重试。' : 'The service is busy. Please retry shortly.'
			if (error.status === 401 || error.status === 403)
				return zh ? '当前登录状态已变更，请重新登录。' : 'Your session changed. Sign in again.'
			if (error.status === 404) return zh ? '找不到这条记录或文件。' : 'This record or file is unavailable.'
			if (error.status === 413 || error.status === 422)
				return zh
					? '请检查格式和大小。每张图片最多 30 MiB，其他文件最多 32 MiB，草稿最多 16 个附件。'
					: 'Check the format. Images up to 30 MiB, other files up to 32 MiB. Up to 16 draft attachments.'
			if (error.status === 400)
				return zh ? '检查输入内容或账户的会话上限。' : 'Check the title or conversation limit.'
		}
		return zh
			? '请求未完成。请先核对记录，再决定是否重试。'
			: 'Request incomplete. Check your records before retrying.'
	}
	async function run(action: (signal: AbortSignal, report: (v: string) => void) => Promise<string | void>) {
		if (working) return
		const order = ++serial
		const ctrl = new AbortController()
		const scope = AbortSignal.any([ctrl.signal, session.signal])
		request = ctrl
		working = true
		failure = progress = ''
		const here = routeKey
		const valid = () => !scope.aborted && here === routeKey && order === serial
		try {
			const next = await action(scope, (v) => {
				if (valid()) progress = v
			})
			if (!valid()) return
			request = undefined
			if (next) open(next)
			else close()
		} catch (error) {
			if (valid()) failure = explain(error)
		} finally {
			if (valid()) {
				working = false
				request = undefined
				progress = ''
			}
		}
	}
	function create() {
		if (opening || choosing || working) return
		const owner = session
		if (id) open('')
		else hideHistory()
		const route = routeKey
		void tick().then(() => {
			if (session === owner && !owner.signal.aborted && route === routeKey && !id) agent?.focusComposer()
		})
	}
	function manage(row: ConversationSummary) {
		show('manage', row)
	}
	function createNamed() {
		const value = title.trim()
		void run(async (signal) => {
			const draft = noteDraft
			const key = await api.create(session, value)
			if (!signal.aborted && draft && !draft.id) noteDraft = { id: key, text: draft.text }
			return key
		})
	}
	function removeConversation() {
		if (targetActive) return
		const key = target.id!
		const here = routeKey
		void run(async (signal) => {
			await api.erase(session, key)
			void invalidateDrive(session)
			signal.throwIfAborted()
			if (id === key && here === routeKey) {
				if (dock) dock.select('')
				else nav.go(chatLink(nav), true)
			}
		})
	}
	function fork(turn: string) {
		const from = id
		void run(async () => {
			const id = await api.branch(session, from, turn)
			void invalidateDrive(session)
			return id
		})
	}
	// Typing, choosing a suggestion or dismissing a file picker never
	// creates a conversation. Materialize only after the user acts.
	async function begin() {
		if (opening) return
		const initiating = serial,
			owner = session,
			origin = routeKey
		opening = true
		try {
			const key = await api.create(owner, '')
			if (
				owner !== session ||
				owner.signal.aborted ||
				serial !== initiating ||
				id ||
				origin !== routeKey ||
				choosing ||
				covered ||
				working
			)
				return
			promote(session, key)
			open(key, true)
			return key
		} finally {
			opening = false
		}
	}
	async function reviseFiles(action: (key: string) => Promise<void>, current: () => boolean) {
		const owner = session
		const selected = reader
		const before = id
		const key = before || (await api.create(owner, ''))
		if (owner !== session || owner.signal.aborted || !current()) return
		let problem = ''
		try {
			await action(key)
		} catch (e) {
			if (before) throw e
			problem = explain(e)
		} finally {
			if (!owner.signal.aborted && owner === session)
				await Promise.all([
					api.refreshDraft(owner, key),
					invalidateDrive(owner),
					selected === reader && selected.id === key ? selected.refresh(true) : undefined,
				])
		}
		if (!before && current() && !owner.signal.aborted && owner === session) {
			promote(session, key).failure = problem
			open(key, true)
		}
	}
	async function updateDraft(
		action: (key: string, signal: AbortSignal, report: (v: string) => void) => Promise<void>,
	) {
		await run((signal, report) =>
			reviseFiles(
				(key) => action(key, signal, report),
				() => !signal.aborted,
			),
		)
	}
	async function chooseFile() {
		const key = id
		if (working || choosing || opening || (id && !chat)) return
		if (attachmentsLocked) {
			failure = zh ? '请先结束当前操作，再添加附件。' : 'Finish the current operation before attaching files.'
			return
		}
		const owner = session
		const from = routeKey
		choosing = true
		try {
			const { default: Picker } = await openView(
				'drive/DrivePicker',
				() => import('../drive/DrivePicker.svelte'),
			)
			if (choosing && key === id && routeKey === from && owner === session && !owner.signal.aborted)
				picker = Picker
		} catch (e) {
			if (key === id && routeKey === from && owner === session && !owner.signal.aborted) {
				failure = explain(e)
				choosing = false
			}
		}
	}
	function newReferences(ids: number[]) {
		const draft = chat?.draft_attachments ?? []
		const attached = new Set(draft.map((file) => file.drive_file_id))
		const fresh = [...new Set(ids)].filter((id) => !attached.has(id))
		if (fresh.length + draft.length > limit || fresh.some((id) => !Number.isSafeInteger(id) || id < 1))
			throw new Failure(422)
		return fresh
	}
	async function pinReferences(
		owner: Session,
		key: string,
		ids: number[],
		signal: AbortSignal,
		attached?: (id: number) => void,
	) {
		for (const file of ids) {
			signal.throwIfAborted()
			await api.editDraft(owner, key, file, { signal })
			attached?.(file)
		}
	}
	async function addFromDrive(files: DriveFile[]) {
		if ((id && !chat) || attachmentsLocked) throw new Failure(409)
		const fresh = newReferences(files.map((file) => file.file_id ?? 0))
		if (!fresh.length) return
		const owner = session
		const controller = new AbortController()
		request = controller
		const initiating = serial
		const valid = () => choosing && initiating === serial && owner === session && !owner.signal.aborted
		try {
			await reviseFiles((key) => pinReferences(owner, key, fresh, controller.signal), valid)
		} finally {
			if (request === controller) request = undefined
		}
	}
	function addHandoff() {
		if (!handoff.length || (id && !chat) || attachmentsLocked) return
		const owner = session
		void run(async (signal, report) => {
			const fresh = newReferences(handoff)
			if (!fresh.length) return
			const key = id || handoffCreated || (await api.create(owner, ''))
			signal.throwIfAborted()
			if (!id) handoffCreated = key
			let done = 0
			const status = () => report((zh ? '正在加入文件 ' : 'Attaching files ') + done + ' / ' + fresh.length)
			status()
			try {
				await pinReferences(owner, key, fresh, signal, (file) => {
					handoff = handoff.filter((id) => id !== file)
					done++
					status()
				})
			} finally {
				await Promise.allSettled([api.refreshDraft(owner, key), invalidateDrive(owner), refreshFiles(key)])
			}
			signal.throwIfAborted()
			if (!id) {
				promote(owner, key)
				return key
			}
		})
	}
	function removeFile(file: ChatAttachment) {
		void updateDraft((key, signal) => api.editDraft(session, key, file.id!, { signal }))
	}

	function attach() {
		const selected = Array.from(input?.files ?? [])
		if (input) input.value = ''
		addFiles(selected)
	}
	function addFiles(selected: File[]) {
		if (
			!visible ||
			!selected.length ||
			working ||
			opening ||
			choosing ||
			covered ||
			inHistory ||
			manager ||
			(id && !chat)
		)
			return
		if (attachmentsLocked) {
			failure = zh ? '请先结束当前操作，再添加附件。' : 'Finish the current operation before attaching files.'
			return
		}
		const remaining = limit - (chat?.draft_attachments?.length ?? 0)
		if (selected.length > remaining) {
			failure = zh
				? '每条消息最多 16 个附件。还可添加 ' + remaining + ' 个。'
				: 'Up to 16 files per message. Remaining slots · ' + remaining
			return
		}
		files = selected
		show('upload')
	}
	function finishUpload(key: string) {
		if (!id && key) {
			promote(session, key)
			open(key, true)
		} else {
			close()
		}
	}
	function refreshFiles(key: string) {
		return key === id ? reader.refresh(true) : undefined
	}
	function changeOpen(key: string, fields: Parameters<typeof api.change>[2]) {
		const selected = reader
		const owner = session
		return run(async (signal) => {
			const metadata = await api.change(owner, key, fields)
			if (!signal.aborted && selected === reader && key === id) selected.metadata(metadata)
		})
	}
	function dismiss() {
		if (command === 'upload' && transfers) transfers.dismiss()
		else if (command === 'drive' && working) return
		else if (command === 'drive' && handoffCreated) finishUpload(handoffCreated)
		else close()
	}
	function fileTarget(node: HTMLElement) {
		return listen(node, addFiles, (flag) => {
			dragging = flag
		})
	}
	function output(format: api.Format | 'pdf' | 'print') {
		const selected = chat
		if (!selected?.id) return
		const key = selected.id
		const owner = session
		const historyOnly = reader.mode === 'window'
		void run(async (signal, report) => {
			if (format === 'print') {
				const { transcript } = await import('./print')
				const source = historyOnly ? await api.fetchRecord(owner, key, signal) : selected
				signal.throwIfAborted()
				if (owner !== session || key !== id) return
				await transcript(owner, source, zh, signal, (n, total) =>
					report((zh ? '排版中 ' : 'Preparing ') + n + ' / ' + total),
				)
			} else if (format === 'pdf') {
				const { downloadPdf } = await import('./pdf')
				const blob = await downloadPdf(session, key, zh, signal, report)
				signal.throwIfAborted()
				session.check()
				if (id === key) api.save(blob, 'conversation-' + key + '.pdf')
			} else {
				report(zh ? '正在准备文件…' : 'Preparing file…')
				const blob = await api.exportFile(session, key, format, signal, (bytes, total, rate) =>
					report(size(bytes) + (total ? ' / ' + size(total) : '') + '  ·  ' + size(Math.round(rate)) + '/s'),
				)
				signal.throwIfAborted()
				session.check()
				api.save(blob, 'conversation-' + key + '.' + format)
			}
		})
	}

	$effect(() => {
		const text = filter.trim()
		const wait = setTimeout(
			() => {
				if (q !== text) {
					q = text
					page = 1
				}
			},
			text ? 220 : 0,
		)
		return () => clearTimeout(wait)
	})
	$effect(() => {
		void routeKey
		void session
		untrack(() => {
			hideHistory()
			close()
		})
		return () => request?.abort()
	})
	$effect(() => {
		if (dock) return
		const source = nav.url.searchParams.get('source')
		if (source === 'drive') {
			const owner = session
			const route = routeKey
			untrack(() => {
				void tick().then(() => {
					if (!modal?.isConnected || owner !== session || owner.signal.aborted || route !== routeKey) return
					const ids = takeDriveFiles(owner)
					if (ids) {
						show('drive')
						handoff = ids
					}
				})
			})
			return
		}
		if ((source !== 'notes' && source !== 'voice') || id) return
		untrack(() => {
			const text = takeDraft(session)
			if (!text) return
			noteDraft = { text }
			show('create')
			title = source === 'voice' ? (zh ? '语音草稿' : 'Voice draft') : zh ? '整理笔记' : 'Organize notes'
			createNamed()
		})
	})
	$effect(() => {
		if (data && !result.isFetching && page > (data.total_pages || 1)) page = data.total_pages || 1
	})
	$effect(() => {
		if (denied(detailError) && id) {
			const key = id
			untrack(() => {
				api.forget(session, key)
				close()
				if (dock) dock.select('')
			})
		}
	})
	onMount(() => {
		const media = matchMedia('(max-width: 760px)')
		const touch = matchMedia('(pointer: coarse)')
		const viewport = window.visualViewport
		let frame = 0
		const measure = () => {
			if (!viewport || !app) return
			const { height, offsetTop, scale } = viewport
			// Some mobile browsers pan and shrink just the visual viewport for
			// the keyboard. Leave the shell in place and fit this reader inside it.
			const keyboardViewport =
				!dock && (media.matches || touch.matches) && Math.abs(scale - 1) < 0.02 && height < window.innerHeight
			const origin = keyboardViewport ? (app.parentElement?.getBoundingClientRect().top ?? 0) : 0
			const inset = Math.max(0, offsetTop - origin)
			// The stylesheet already uses the whole dynamic viewport. Keep that
			// fast path free of inherited style changes on every route switch.
			if (height === window.innerHeight && offsetTop === 0) {
				app.style.removeProperty('--ar-vh')
				app.style.removeProperty('--ar-top')
			} else {
				app.style.setProperty('--ar-vh', height + 'px')
				app.style.setProperty('--ar-top', offsetTop + 'px')
			}
			if (keyboardViewport) {
				app.style.setProperty('--ar-page-inset', inset + 'px')
				app.style.setProperty(
					'--ar-page-height',
					Math.max(0, height - Math.max(0, origin - offsetTop)) + 'px',
				)
			} else {
				app.style.removeProperty('--ar-page-inset')
				app.style.removeProperty('--ar-page-height')
			}
		}
		const resize = () => {
			cancelAnimationFrame(frame)
			frame = requestAnimationFrame(measure)
		}
		const update = () => {
			narrow = !!dock || media.matches
			if (!narrow) hideHistory()
			resize()
		}
		media.addEventListener('change', update)
		// During mount, reading visualViewport forces layout before the reader
		// and shell have settled. The first size notification arrives after
		// layout and before paint, including when a keyboard is already open.
		let initial: ResizeObserver | undefined
		if (viewport && app && typeof ResizeObserver !== 'undefined') {
			initial = new ResizeObserver(() => {
				initial?.disconnect()
				measure()
			})
			initial.observe(app)
		} else measure()
		viewport?.addEventListener('resize', resize)
		viewport?.addEventListener('scroll', resize)
		return () => {
			initial?.disconnect()
			cancelAnimationFrame(frame)
			media.removeEventListener('change', update)
			viewport?.removeEventListener('resize', resize)
			viewport?.removeEventListener('scroll', resize)
			serial++
			request?.abort()
		}
	})
</script>

{#snippet directory(compact: boolean)}
	<History
		current={id}
		link={(key) => chatLink(nav, key)}
		{zh}
		{data}
		bind:scope
		bind:page
		bind:filter
		{compact}
		{manage}
		{create}
		{open}
		loading={filtering || (result.isFetching && !data)}
		error={!filtering && !data && result.isError ? result.error : undefined}
		refreshFailed={!!data && result.isRefetchError}
		retry={() => result.refetch()}
		close={hideHistory}
		siteMenu={openMenu ? site : undefined}
	/>
{/snippet}
{#snippet fault()}
	{#if failure}
		<div class="ar-warning" role="alert">
			{failure}<button
				class="icon-key"
				onclick={() => (failure = '')}
				aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
			>
				<X size={15} />
			</button>
		</div>
	{/if}
	{#if working}<p class="ar-wait" role="status">{progress || (zh ? '正在处理…' : 'Working…')}</p>{/if}
{/snippet}
<div class={['ar-app', { 'ar-page': !dock }]} bind:this={app}>
	{#if !narrow && !hidden}
		{@render directory(false)}
	{/if}
	<section class="ar-desk" {@attach fileTarget}>
		{#if dragging}
			<div class="ar-drop" role="status">
				<Files size={24} />{zh ? '松开以添加附件' : 'Drop files to attach'}
			</div>
		{/if}
		<header class="ar-bar">
			<button
				class="icon-key"
				onclick={showHistory}
				aria-label={zh ? '对话历史' : 'Conversation history'}
				title={zh ? '对话历史' : 'Conversation history'}
			>
				<HistoryIcon size={20} />
			</button>
			{#if chat}
				<button class="ar-title ar-identity" onclick={() => show('details')}>
					<img class="ar-header-portrait" src={portrait} alt="" width="24" height="24" />
					<span>{chatTitle}</span>
					<small>{totalTurns} {turnLabel} · {size(chat.storage?.total_bytes)}</small>
				</button>
				{#if chat.pinned}<Pin size={15} />{/if}
				{#if chat.archived}<Archive size={16} />{/if}
				<button class="action ar-wide" onclick={() => show('export')}>
					<Download size={16} />{zh ? '导出' : 'Export'}
				</button>
			{:else}
				<strong class="ar-title ar-identity">
					<img class="ar-header-portrait" src={portrait} alt="" width="24" height="24" />{zh
						? '阿罗娜'
						: 'Arona'}
				</strong>
			{/if}
			<button
				class="icon-key"
				onclick={create}
				disabled={opening || working || choosing}
				aria-label={zh ? '新建对话' : 'New conversation'}
				title={zh ? '新建对话' : 'New conversation'}
			>
				<Plus size={20} />
			</button>
			{#if chat}
				<button
					class="icon-key"
					onclick={() => show('manage')}
					aria-label={zh ? '管理当前对话' : 'Manage conversation'}
				>
					<Ellipsis size={20} />
				</button>
			{:else if narrow && openMenu}
				<button
					class="icon-key"
					data-open-navigation
					onclick={site}
					aria-label={zh ? '打开导航' : 'Open navigation'}
				>
					<Menu size={20} />
				</button>
			{/if}
		</header>
		{#if !covered}{@render fault()}{/if}
		{#if id && !chat && detailError}
			<Issue
				{lang}
				error={detailError}
				retry={() => (reader.mode === 'full' ? current.refetch() : reader.open())}
			/>
		{:else if id && !chat}
			<div class="stage" role="status">{zh ? '正在读取这段对话…' : 'Loading this conversation…'}</div>
		{:else}
			{#if current.isRefetchError}<div class="ar-warning">
					{zh
						? '更新失败，正在显示上次读取的内容。'
						: 'Refresh failed. Showing the last available copy.'}<button
						class="action"
						onclick={() => current.refetch()}
					>
						{localize('sharing.retry', zh ? '重试' : 'Retry')}
					</button>
				</div>{/if}
			{#key id}
				{#if chat?.turns?.length && transcriptCode}
					<div
						class="ar-reading-slot"
						role="group"
						aria-label={zh ? '对话内容' : 'Conversation content'}
						tabindex="-1"
						bind:this={readerSlot}
					>
						{#await transcriptCode}
							<div class="ar-reader-state" role="status">
								<span class="ar-pulse" aria-hidden="true"></span>
								{zh ? '正在准备对话记录…' : 'Opening transcript…'}
							</div>
						{:then module}
							<module.default
								bind:this={transcript}
								renderer={module.renderer}
								{session}
								{chat}
								{nav}
								{zh}
								{fork}
								initialReading={returning?.chat === id ? returning.position : undefined}
								history={reader.mode === 'window' ? reader : undefined}
								busy={working || active}
								covered={!visible || covered || inHistory || choosing}
							/>
						{:catch}
							<div class="ar-reader-state">
								<HistoryIcon size={24} aria-hidden="true" />
								<strong role="status">
									{zh ? '暂时无法显示对话记录。' : 'Could not open the transcript.'}
								</strong>
								<span>
									{zh
										? '你可以继续写草稿。重试不会发送消息。'
										: 'Keep drafting here. Retrying won’t send a message.'}
								</span>
								<button class="action frame" onclick={retryTranscript}>
									{zh ? '重新加载记录' : 'Retry loading transcript'}
								</button>
							</div>
						{/await}
					</div>
				{/if}
				<Agent
					bind:this={agent}
					{nav}
					initialDraft={noteDraft?.id === id ? noteDraft?.text : undefined}
					consumed={() => (noteDraft = undefined)}
					{session}
					chat={chat ?? { id: '' }}
					{totalTurns}
					ensureComplete={reader.mode === 'window' ? () => reader.full() : undefined}
					{zh}
					{visible}
					busy={!visible || working || choosing || covered}
					pick={() => input?.click()}
					drive={chooseFile}
					{create}
					{begin}
				>
					{#snippet attachments()}
						{#if chat?.draft_attachments?.length}
							<div class="ar-files">
								{#each chat.draft_attachments as file (file.id)}
									<Attachment
										{session}
										id={chat.id!}
										{file}
										{zh}
										remove={() => removeFile(file)}
										busy={working}
									/>
								{/each}
							</div>
						{/if}
						<input type="file" multiple hidden bind:this={input} onchange={attach} />
					{/snippet}
					{#snippet recent()}
						<div class="ar-choices">
							<button class="action" onclick={() => preferences(true)} data-scenarios>
								{zh ? '场景与偏好' : 'Scenarios'}
							</button>
							{#if narrow || hidden}<button class="action" onclick={showHistory}>
									<HistoryIcon size={17} />{zh ? '历史记录' : 'History'}
								</button>{/if}
							{#if !dock}<SourceLink {zh} />{/if}
						</div>
						{#each data?.items?.slice(0, 3) ?? [] as row (row.id)}
							<button
								class="ar-recent"
								onpointerenter={prepareReader}
								onfocus={prepareReader}
								onclick={() => open(row.id!)}
							>
								<span>{row.title || unnamed}</span><time>{stamp(row.updated, true)}</time><ArrowUpRight
									size={16}
								/>
							</button>
						{/each}
					{/snippet}
				</Agent>
			{/key}
		{/if}
	</section>
	{#if choosing && picker}
		{const Picker = $derived(picker)}
		<Picker {session} {lang} multiple onpick={addFromDrive} onclose={() => (choosing = false)} />
	{/if}
	<dialog
		class="ar-history"
		bind:this={historyDialog}
		onclose={hideHistory}
		aria-label={zh ? '历史记录' : 'History'}
	>
		{#if narrow && inHistory}{@render directory(true)}{/if}
	</dialog>
	<dialog
		class="ar-modal"
		bind:this={modal}
		oncancel={(e) => {
			e.preventDefault()
			dismiss()
		}}
		aria-labelledby="ar-modal-title"
	>
		<header class="ar-line">
			<strong id="ar-modal-title">
				{command === 'create'
					? zh
						? '新建对话'
						: 'New conversation'
					: command === 'erase'
						? zh
							? '删除对话？'
							: 'Delete conversation?'
						: command === 'upload' || command === 'drive'
							? zh
								? '添加到草稿'
								: 'Add to draft'
							: target.title || unnamed}
			</strong>
			<button class="icon-key" aria-label={localize('misc.close', zh ? '关闭' : 'Close')} onclick={dismiss}>
				<X size={20} />
			</button>
		</header>
		{#if covered}{@render fault()}{/if}
		{#if targetActive && (command === 'manage' || command === 'erase')}
			<p class="ar-meta">
				{zh
					? '请在当前操作结束后删除这段对话。'
					: 'Wait for the current operation to finish before deleting this conversation.'}
			</p>
		{/if}
		{#if command === 'manage'}
			{#if target.id === chat?.id}
				<button class="action" onclick={() => show('details')}>
					<Files size={17} />{zh ? '对话详情' : 'Details'}
				</button>
				<button class="action" onclick={() => show('export')}>
					<Download size={17} />{zh ? '导出记录' : 'Export'}
				</button>
			{/if}
			<button class="action" disabled={working} onclick={() => show('rename', target)}>
				<PenLine size={17} />{zh ? '重命名' : 'Rename'}
			</button>
			<button
				class="action"
				disabled={working}
				onclick={() => changeOpen(target.id!, { pinned: !target.pinned })}
			>
				{#if target.pinned}<PinOff size={17} />{zh ? '取消置顶' : 'Unpin'}{:else}<Pin size={17} />{zh
						? '置顶'
						: 'Pin'}{/if}
			</button>
			<button
				class="action"
				disabled={working}
				onclick={() => changeOpen(target.id!, { archived: !target.archived })}
			>
				{#if target.archived}<ArchiveRestore size={17} />{zh ? '移出归档' : 'Restore'}{:else}<Archive
						size={17}
					/>{localize('menu.archive', zh ? '归档' : 'Archive')}{/if}
			</button>
			<button class="action issue" disabled={working || targetActive} onclick={() => show('erase', target)}>
				<Trash2 size={17} />{localize('misc.delete', zh ? '删除' : 'Delete')}
			</button>
		{:else if command === 'create' || command === 'rename'}
			<form
				onsubmit={(e) => {
					e.preventDefault()
					if (command === 'create' || title.trim()) {
						if (command === 'create') createNamed()
						else void changeOpen(target.id!, { title: title.trim() })
					}
				}}
			>
				<label>
					{zh ? '对话标题' : 'Title'}<input
						type="text"
						bind:value={title}
						required={command !== 'create'}
						maxlength="150"
						placeholder={command === 'create'
							? zh
								? '留空时使用首条消息'
								: 'Optional. Defaults to your first message.'
							: ''}
					/>
				</label>
				<button class="action solid" disabled={working || (command !== 'create' && !title.trim())}>
					{command === 'create'
						? localize('misc.create', zh ? '创建' : 'Create')
						: localize('misc.save', zh ? '保存' : 'Save')}
				</button>
			</form>
		{:else if command === 'erase'}
			<p>{target.title || unnamed}</p>
			<p>
				{zh
					? '永久删除聊天记录和上下文。网盘原件、任务附件和已完成的任务操作都将保留。'
					: 'The transcript and context will be permanently deleted. Drive originals, task attachments and completed actions will stay.'}
			</p>
			<div class="ar-choices">
				<button class="action" onclick={close}>
					{localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button><button
					class="action ar-danger"
					disabled={working || targetActive}
					onclick={removeConversation}
				>
					{zh ? '永久删除' : 'Delete permanently'}
				</button>
			</div>
		{:else if command === 'export'}
			<button class="action" disabled={working} onclick={() => output('zip')}>
				<Files size={17} /> ZIP · Markdown + JSON + {zh ? '附件' : 'attachments'}
			</button>
			<button class="action" disabled={working} onclick={() => output('md')}>
				<FileDown size={17} /> Markdown
			</button>
			<button class="action" disabled={working} onclick={() => output('json')}>
				<FileDown size={17} /> JSON
			</button>
			<button class="action" disabled={working} onclick={() => output('pdf')}>
				<FileDown size={17} />{zh ? '下载 PDF' : 'Download PDF'}
			</button>
			<button class="action" disabled={working} onclick={() => output('print')}>
				<Printer size={17} />{zh ? '打印或保存为 PDF' : 'Print or save as PDF'}
			</button>
		{:else if command === 'drive'}
			<p>
				{localize(
					'aronaFiles.handoff',
					zh
						? '将所选网盘文件加入当前草稿。文件仍保存在网盘，消息由你发送。'
						: 'Add the selected Drive files to this draft. The files stay in Drive, and you choose when to send.',
				)}
			</p>
			<p role="status">
				{localize('aronaFiles.remaining', zh ? '待加入文件' : 'Files to add')} · {handoff.length}
			</p>
			{#if attachmentsLocked}
				<p role="status">
					{zh ? '请先结束当前操作，再添加附件。' : 'Finish the current operation before attaching files.'}
				</p>
			{/if}
			<button
				class="action solid"
				onclick={addHandoff}
				disabled={working || attachmentsLocked || (!!id && !chat)}
			>
				{localize('aronaFiles.add', zh ? '加入草稿' : 'Add to draft')}
			</button>
		{:else if command === 'upload' && files.length}
			<Transfers
				{session}
				{id}
				{files}
				{zh}
				{explain}
				finish={finishUpload}
				refresh={refreshFiles}
				bind:this={transfers}
			/>
		{:else if command === 'details' && chat}
			{const attachments = $derived(chat.storage?.attachment_count ?? 0)}
			<p>{stamp(chat.created)}</p>
			<p>
				{totalTurns}
				{turnLabel} · {attachments}
				{zh ? '个附件' : attachments === 1 ? 'file' : 'files'}
			</p>
			<p>
				{zh ? '记录' : 'Transcript'} · {size(chat.storage?.record_bytes)}<br />{localize(
					'task.attachment.title',
					zh ? '附件' : 'Attachments',
				)} · {size(chat.storage?.attachment_bytes)}<br />{zh
					? '合计（包含共享文件）'
					: 'Total incl. shared files'} · {size(chat.storage?.total_bytes)}
			</p>
			{#if chat.parent_id}<button class="action" onclick={() => open(chat!.parent_id!)}>
					<ArrowUpRight size={17} />{zh ? '打开原会话' : 'Open parent conversation'}
				</button>{/if}
			{#if covered && reader.mode === 'window' && chat.compactions?.length}
				{#if reader.pageError}<p class="issue" role="status">
						{zh ? '无法读取完整执行记录，请重试。' : 'Could not load all original receipts. Try again.'}
					</p>{/if}
				<button class="action" disabled={reader.loading} onclick={() => reader.full()}>
					{zh ? '读取完整执行记录' : 'Load all original receipts'}
				</button>
			{:else if covered}
				{#each (chat.compactions ?? []).slice().reverse() as entry}
					<CompactionEvidence {entry} {zh} turns={chat.turns} {locate} />
				{/each}
			{/if}
		{/if}
	</dialog>
</div>

{#if manager}
	{#await openView('conversations/ScenarioEditor', () => import('./ScenarioEditor.svelte'))}
		<p role="status">{zh ? '正在读取模板…' : 'Loading scenarios…'}</p>
	{:then module}
		<module.default {session} {zh} {nav} onclose={() => preferences(false)} />
	{:catch}
		<button class="action" onclick={() => preferences(false)}>
			{zh ? '加载失败，返回' : 'Could not load. Go back'}
		</button>
	{/await}
{/if}
