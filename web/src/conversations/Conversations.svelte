<script lang="ts">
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
		Paperclip,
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
	import Attachment from './Attachment.svelte'
	import * as api from './api'
	import { asWebp, size, stamp } from './format'
	import History from './History.svelte'
	import type { Dock } from './companion'
	import Transcript from './Transcript.svelte'
	import Agent from './Agent.svelte'
	import './conversations.css'
	import { takeDraft } from '../notes/handoff'
	import { invalidateDrive } from '../drive/service'

	let {
		session,
		lang,
		nav,
		openMenu,
		dock,
	}: { dock?: Dock; session: Session; lang: 'zh-CN' | 'en'; nav: Navigation; openMenu?: () => void } =
		$props()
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
	let command = $state<Command>('manage'),
		target = $state.raw<ConversationSummary>({}),
		title = $state('')
	let choosing = $state(false)
	let picker = $state.raw<(typeof import('../drive/DrivePicker.svelte'))['default']>()
	let input = $state<HTMLInputElement>(),
		files = $state.raw<File[]>([])
	let failure = $state(''),
		progress = $state(''),
		working = $state(false)
	let request = $state.raw<AbortController>()
	let serial = 0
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
	type Command = 'create' | 'manage' | 'details' | 'rename' | 'erase' | 'export' | 'upload'
	const result = createQuery(() => api.directory(session, scope, page, q))
	const current = createQuery(() => api.record(session, id))
	let data = $derived(result.data)
	let chat = $derived(current.data?.id === id && !denied(current.error) ? current.data : undefined)
	let unnamed = $derived(zh ? '未命名对话' : 'Untitled chat')
	let chatTitle = $derived(chat?.title || unnamed)
	let avatars = $derived(files.some((f) => /^image\/(jpeg|png|bmp)$/i.test(f.type)))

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
		covered = false
		choosing = false
		files = []
	}
	function hideHistory() {
		historyDialog?.close()
		inHistory = false
	}
	function showHistory() {
		if (!narrow) {
			hidden = !hidden
			return
		}
		historyDialog?.showModal()
		inHistory = true
	}
	function site() {
		hideHistory()
		openMenu?.()
	}
	function open(chatID: string, replace = false) {
		hideHistory()
		close()
		if (dock) dock.select(chatID)
		else nav.go('/ai?chat=' + encodeURIComponent(chatID), replace)
	}
	function show(cmd: Command, item: ConversationSummary | Conversation = chat ?? {}) {
		if (working) return
		hideHistory()
		failure = progress = ''
		target = item
		command = cmd
		title = cmd === 'create' ? '' : (item.title ?? '')

		covered = true
		if (!modal?.open) modal?.showModal()
		void tick().then(() => modal?.querySelector<HTMLInputElement>('input')?.focus())
	}
	function explain(error: unknown) {
		if (error instanceof RangeError)
			return zh
				? '图片总量超出浏览器排版容量，请改用 ZIP 导出。'
				: 'Too many images to print. Export a ZIP instead.'
		if (error instanceof Failure) {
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
					? '检查附件格式、32 MiB 大小限制和 16 个草稿附件上限。'
					: 'Check the file format, 32 MiB limit and 16-file draft limit.'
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
		request = ctrl
		working = true
		failure = progress = ''
		const here = routeKey
		const valid = () =>
			!session.signal.aborted && !ctrl.signal.aborted && here === routeKey && order === serial
		try {
			const next = await action(ctrl.signal, (v) => {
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
		show('create')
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
		const key = target.id!
		const here = routeKey
		void run(async (signal) => {
			await api.erase(session, key)
			void invalidateDrive(session)
			signal.throwIfAborted()
			if (id === key && here === routeKey) {
				if (dock) dock.select('')
				else nav.go('/ai', true)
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
	async function updateDraft(
		action: (key: string, signal: AbortSignal, report: (v: string) => void) => Promise<void>,
	) {
		const key = id
		await run(async (signal, report) => {
			try {
				await action(key, signal, report)
			} finally {
				if (!session.signal.aborted)
					await Promise.all([api.refreshDraft(session, key), invalidateDrive(session)])
			}
		})
	}
	async function chooseFile() {
		const key = id
		if (working || choosing) return
		choosing = true
		try {
			const { default: Picker } = await import('../drive/DrivePicker.svelte')
			if (choosing && key === id && !session.signal.aborted) picker = Picker
		} catch (e) {
			if (key === id) {
				failure = explain(e)
				choosing = false
			}
		}
	}
	async function addFromDrive(files: DriveFile[]) {
		const key = id,
			active = chat
		if (!active?.id || key !== active.id) return
		const seen = new Set((active.draft_attachments ?? []).map((a) => a.drive_file_id))
		const fresh = files.filter((f) => !seen.has(f.file_id))
		if (fresh.length + (active.draft_attachments?.length ?? 0) > 16) throw new Failure(422)
		try {
			for (const file of fresh) {
				if (!choosing || key !== id) return
				if (!file.file_id) throw new Failure(422)
				await api.editDraft(session, key, file.file_id)
			}
		} finally {
			if (!session.signal.aborted)
				await Promise.all([api.refreshDraft(session, key), invalidateDrive(session)])
		}
	}
	function removeFile(file: ChatAttachment) {
		void updateDraft((key) => api.editDraft(session, key, file.id!))
	}
	function attach() {
		const selected = Array.from(input?.files ?? [])
		if (input) input.value = ''
		if (!selected.length) return
		files = selected
		show('upload')
	}
	function upload(compress: boolean) {
		const batch = files
		void updateDraft(async (key, signal, report) => {
			for (let i = 0; i < batch.length; i++) {
				signal.throwIfAborted()
				const item = batch[i]
				const prefix = i + 1 + ' / ' + batch.length + '  ·  '
				report(prefix + item.name)
				const file = compress && /^image\/(jpeg|png|bmp)$/i.test(item.type) ? await asWebp(item) : item
				signal.throwIfAborted()
				session.check()
				report(prefix + item.name + '  ·  ' + size(file.size))
				await api.editDraft(session, key, file)
			}
		})
	}
	function output(format: api.Format | 'pdf') {
		const selected = chat
		if (!selected?.id) return
		const key = selected.id
		void run(async (signal, report) => {
			if (format === 'pdf') {
				const { transcript } = await import('./print')
				await transcript(session, selected, zh, signal, (n, total) =>
					report((zh ? '排版中 ' : 'Preparing ') + n + ' / ' + total),
				)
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
		void id
		untrack(() => {
			hideHistory()
			close()
		})
	})
	$effect(() => {
		if (dock) return
		const source = nav.url.searchParams.get('source')
		if ((source !== 'notes' && source !== 'voice') || id) return
		untrack(() => {
			const text = takeDraft(session)
			if (!text) return
			noteDraft = { text }
			create()
			title = source === 'voice' ? (zh ? '语音草稿' : 'Voice draft') : zh ? '整理笔记' : 'Organize notes'
			createNamed()
		})
	})
	$effect(() => {
		if (data && !result.isFetching && page > (data.total_pages || 1)) page = data.total_pages || 1
	})
	$effect(() => {
		if (denied(current.error) && id) {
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
		const update = () => {
			narrow = !!dock || media.matches
			if (!narrow) hideHistory()
		}
		media.addEventListener('change', update)
		const viewport = window.visualViewport
		const resize = () => {
			if (!viewport || !app) return
			app.style.setProperty('--ar-vh', viewport.height + 'px')
			app.style.setProperty('--ar-top', viewport.offsetTop + 'px')
		}
		resize()
		viewport?.addEventListener('resize', resize)
		viewport?.addEventListener('scroll', resize)
		return () => {
			media.removeEventListener('change', update)
			viewport?.removeEventListener('resize', resize)
			viewport?.removeEventListener('scroll', resize)
			serial++
			request?.abort()
		}
	})
</script>

{#snippet directory(compact: boolean)}
	{#if result.isError}
		<Issue {lang} error={result.error} retry={() => result.refetch()} />
	{:else}
		<History
			current={id}
			{zh}
			{data}
			bind:scope
			bind:page
			bind:filter
			{compact}
			{manage}
			{create}
			{open}
			loading={result.isFetching}
			close={hideHistory}
			siteMenu={openMenu ? site : undefined}
		/>
	{/if}
{/snippet}
{#snippet fault()}
	{#if failure}
		<div class="ar-warning" role="alert">
			{failure}<button class="icon-key" onclick={() => (failure = '')} aria-label={zh ? '关闭' : 'Close'}>
				<X size={15} />
			</button>
		</div>
	{/if}
	{#if working}<p class="ar-wait" role="status">{progress || (zh ? '正在处理…' : 'Working…')}</p>{/if}
{/snippet}
<div class="ar-app" bind:this={app}>
	{#if !narrow && !hidden}
		{@render directory(false)}
	{/if}
	<section class="ar-desk">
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
				<button class="ar-title" onclick={() => show('details')}>
					<span>{chatTitle}</span>
					<small>{chat.turns?.length ?? 0} {zh ? '轮' : 'turns'} · {size(chat.storage?.total_bytes)}</small>
				</button>
				{#if chat.pinned}<Pin size={15} />{/if}
				{#if chat.archived}<Archive size={16} />{/if}
				<button class="action ar-wide" onclick={() => show('export')}>
					<Download size={16} />{zh ? '导出' : 'Export'}
				</button>
			{:else}
				<strong class="ar-title">{zh ? '阿罗娜' : 'Arona'}</strong>
			{/if}
			<button
				class="icon-key"
				onclick={create}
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
				<button class="icon-key" onclick={site} aria-label={zh ? '打开导航' : 'Open navigation'}>
					<Menu size={20} />
				</button>
			{/if}
		</header>
		{#if !covered}{@render fault()}{/if}
		{#if !id}
			<div class="ar-landing">
				<section>
					<div class="ar-emblem" aria-hidden="true">
						<svg viewBox="0 0 270 142" fill="none" stroke="currentColor">
							{#each Array(10) as _, i}
								<ellipse
									cx="145"
									cy="73"
									rx={55 + i * 7}
									ry={10 + i * 5}
									transform="rotate(-12 145 73)"
									opacity={1 - i * 0.07}
								/>
							{/each}
							<path d="M3 73H263M145 4V140M17 37h12M23 31v12M233 128h12M239 122v12" stroke-dasharray="3 3" />
							<path
								d="M145 17Q149 68 200 73Q149 77 145 127Q141 77 91 73Q141 68 145 17Z"
								fill="var(--accent)"
								stroke-width="2"
							/>
							<circle cx="221" cy="39" r="5" fill="var(--ink)" />
						</svg>
					</div>
					<h1>{zh ? '对话记录' : 'Conversations'}</h1>
					<p>
						{zh
							? '回看阿罗娜的回复、工具执行和随附资料。'
							: 'Revisit Arona’s answers, tool activity and attachments.'}
					</p>
					<div class="ar-choices">
						<button class="action solid" onclick={create}>
							<Plus size={18} />{zh ? '新建对话' : 'New conversation'}
						</button>
						<button class="action" onclick={() => preferences(true)} data-scenarios>
							{zh ? '场景与偏好' : 'Scenarios'}
						</button>
						{#if narrow || hidden}<button class="action" onclick={showHistory}>
								<HistoryIcon size={17} />{zh ? '历史记录' : 'History'}
							</button>{/if}
					</div>
					{#each data?.items?.slice(0, 3) ?? [] as row (row.id)}
						<button class="ar-recent" onclick={() => open(row.id!)}>
							<span>{row.title || unnamed}</span><time>{stamp(row.updated, true)}</time><ArrowUpRight
								size={16}
							/>
						</button>
					{/each}
				</section>
			</div>
		{:else if !chat && current.isError}
			<Issue {lang} error={current.error} retry={() => current.refetch()} />
		{:else if !chat}
			<div class="stage" role="status">{zh ? '正在读取这段对话…' : 'Loading this conversation…'}</div>
		{:else}
			{#if current.isRefetchError}<div class="ar-warning">
					{zh
						? '更新失败，正在显示上次读取的内容。'
						: 'Refresh failed. Showing the last available copy.'}<button
						class="action"
						onclick={() => current.refetch()}
					>
						{zh ? '重试' : 'Retry'}
					</button>
				</div>{/if}
			{#key chat.id}
				{#if chat.turns?.length}
					<Transcript
						{session}
						{chat}
						{nav}
						{zh}
						{fork}
						busy={working || !!chat.compacting || chat.turns?.at(-1)?.status === 'running'}
						covered={covered || inHistory || choosing}
					/>
				{:else}
					<div class="ar-landing">
						<section>
							<Files size={36} />
							<h1>{zh ? '这段对话还没有消息' : 'No messages yet'}</h1>
							<p>
								{zh
									? '发送第一条消息，也可以先在草稿里附上需要一起查看的资料。'
									: 'Send a message or attach files for Arona to review.'}
							</p>
							<button class="action solid" onclick={() => input?.click()}>
								<Paperclip size={17} />{zh ? '选择附件' : 'Choose files'}
							</button>
						</section>
					</div>
				{/if}
				<div class="ar-draft">
					{#if chat.draft_attachments?.length}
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
					<Agent
						{nav}
						initialDraft={noteDraft?.id === id ? noteDraft?.text : undefined}
						consumed={() => (noteDraft = undefined)}
						{session}
						{chat}
						{zh}
						busy={working}
						pick={() => input?.click()}
						drive={chooseFile}
						{create}
					/>
				</div>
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
			close()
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
						: command === 'upload'
							? zh
								? '添加到草稿'
								: 'Add to draft'
							: target.title || unnamed}
			</strong>
			<button class="icon-key" aria-label={zh ? '关闭' : 'Close'} onclick={close}><X size={20} /></button>
		</header>
		{@render fault()}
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
				onclick={() => run(() => api.change(session, target.id!, { pinned: !target.pinned }))}
			>
				{#if target.pinned}<PinOff size={17} />{zh ? '取消置顶' : 'Unpin'}{:else}<Pin size={17} />{zh
						? '置顶'
						: 'Pin'}{/if}
			</button>
			<button
				class="action"
				disabled={working}
				onclick={() => run(() => api.change(session, target.id!, { archived: !target.archived }))}
			>
				{#if target.archived}<ArchiveRestore size={17} />{zh ? '移出归档' : 'Restore'}{:else}<Archive
						size={17}
					/>{zh ? '归档' : 'Archive'}{/if}
			</button>
			<button class="action issue" disabled={working} onclick={() => show('erase', target)}>
				<Trash2 size={17} />{zh ? '删除' : 'Delete'}
			</button>
		{:else if command === 'create' || command === 'rename'}
			<form
				onsubmit={(e) => {
					e.preventDefault()
					if (command === 'create' || title.trim()) {
						if (command === 'create') createNamed()
						else void run(() => api.change(session, target.id!, { title: title.trim() }))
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
					{command === 'create' ? (zh ? '创建' : 'Create') : zh ? '保存' : 'Save'}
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
				<button class="action" onclick={close}>{zh ? '取消' : 'Cancel'}</button><button
					class="action ar-danger"
					disabled={working}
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
				<Printer size={17} />{zh ? '打印或保存为 PDF' : 'Print or save as PDF'}
			</button>
		{:else if command === 'upload'}
			<p>{files.length} {zh ? '个文件' : 'files'} · {size(files.reduce((sum, f) => sum + f.size, 0))}</p>
			<p>
				{zh
					? '原件保存在个人网盘。移除聊天附件不会删除网盘原件。'
					: 'Files are saved in your drive. Removing an attachment leaves the original in place.'}
			</p>
			<button class="action solid" disabled={working} onclick={() => upload(false)}>
				{zh ? '上传原件' : 'Upload originals'}
			</button>
			{#if avatars}<button class="action" disabled={working} onclick={() => upload(true)}>
					{zh ? '将 PNG、JPEG 和 BMP 转为 WebP 后上传' : 'Convert PNG, JPEG and BMP to WebP'}
				</button>{/if}
		{:else if command === 'details' && chat}
			<p>{stamp(chat.created)}</p>
			<p>
				{chat.turns?.length ?? 0}
				{zh ? '轮' : 'turns'} · {chat.storage?.attachment_count ?? 0}
				{zh ? '个附件' : 'files'}
			</p>
			<p>
				{zh ? '记录' : 'Transcript'} · {size(chat.storage?.record_bytes)}<br />{zh ? '附件' : 'Attachments'} · {size(
					chat.storage?.attachment_bytes,
				)}<br />{zh ? '合计（包含共享文件）' : 'Total incl. shared files'} · {size(chat.storage?.total_bytes)}
			</p>
			{#if chat.parent_id}<button class="action" onclick={() => open(chat!.parent_id!)}>
					<ArrowUpRight size={17} />{zh ? '打开原会话' : 'Open parent conversation'}
				</button>{/if}
			{#each chat.compactions ?? [] as entry}
				<details>
					<summary>{zh ? '上下文摘要' : 'Context summary'} · {stamp(entry.created)}</summary>
					<p>{entry.summary}</p>
				</details>
			{/each}
		{/if}
	</dialog>
</div>

{#if manager}
	{#await import('./ScenarioEditor.svelte')}
		<p role="status">{zh ? '正在读取模板…' : 'Loading scenarios…'}</p>
	{:then module}
		<module.default {session} {zh} {nav} onclose={() => preferences(false)} />
	{:catch}
		<button class="action" onclick={() => preferences(false)}>
			{zh ? '加载失败，返回' : 'Could not load. Go back'}
		</button>
	{/await}
{/if}
