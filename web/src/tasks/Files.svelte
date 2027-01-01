<script lang="ts">
	import { taskPreview } from '../core/taskPreview'
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { shortcut } from '../board/shortcut'
	import { refreshTaskLists } from '../filters/access'
	import { onDestroy, tick } from 'svelte'
	import { Boxes, HardDrive, Paperclip, Image, Download, Upload, Unlink, ImageOff } from '@lucide/svelte'
	import * as api from '@sdk/sdk.gen'
	import type { DriveFile, TaskAttachment } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Card } from '../board/hierarchy'
	import type { BoardModel } from '../board/model.svelte'
	import { size, entry } from '../drive/model'
	import { saveDownload, guard, invalidateDrive } from '../drive/service'
	import { isPhoto as image } from './media'
	import Modal from '../drive/Modal.svelte'
	let { session, task, board }: { session: Session; task: Card; board: BoardModel } = $props()
	let lang = $derived(board.props.lang),
		zh = $derived(lang === 'zh-CN')
	let writable = $derived(board.editableDetail(task))
	let picker = $state(false), projectPicker = $state(false),
		files = $state.raw<File[]>(),
		removing = $state.raw<TaskAttachment>()
	$effect(() => {
		if (!writable) {
			picker = false
			projectPicker = false
			files = undefined
			removing = undefined
		}
	})
	let display = $state.raw<TaskAttachment>(),
		preview = $state('')
	let previewAttempt = $state(0)
	let previewButton: HTMLButtonElement | undefined
	let note = $state(''),
		error = $state(''),
		busy = $state(false)
	let input = $state<HTMLInputElement>()
	let uploadButton = $state<HTMLButtonElement>()
	let key = $derived('task:' + task.id)
	let disabled = $derived(busy || board.pending.has(key))
	let attachments = $derived(task.attachments ?? [])
	let more = $state(12)
	let section = $state<HTMLElement>()
	let reached = $state('')
	$effect(() => {
		const root = section
		const hash = location.hash
		const target = Number(/^#file-([1-9]\d*)$/.exec(hash)?.[1])
		const key = task.id + hash
		if (!target || !root || reached === key || board.mask || board.props.detail?.id !== task.id) return
		const index = attachments.findIndex((f) => f.file?.id === target)
		if (index < 0) return
		more = Math.max(more, index + 1)
		reached = key
		void tick().then(() => {
			if (!root.isConnected || location.hash !== hash || reached !== key || board.mask) return
			const el = root.querySelector<HTMLElement>(hash)
			el?.focus({ preventScroll: true })
			el?.scrollIntoView({ block: 'center' })
		})
	})
	const life = new AbortController()
	onDestroy(() => life.abort())
	$effect(() => (busy ? board.props.guard?.(() => false) : undefined))
	const pdfType = 'application/pdf'
	const binary = 'application/octet-stream'
	function isPdf(attachment: TaskAttachment) {
		const mime = attachment.file?.mime?.toLowerCase()
		return mime === pdfType || ((!mime || mime === binary) && /\.pdf$/i.test(attachment.file?.name ?? ''))
	}
	function openPreview(attachment: TaskAttachment, trigger: HTMLButtonElement) {
		previewButton = trigger
		display = attachment
	}
	async function closePreview() {
		const trigger = previewButton
		previewButton = undefined
		display = undefined
		await tick()
		if (!display && !life.signal.aborted && trigger?.isConnected) trigger.focus({ preventScroll: true })
	}
	$effect.pre(() => {
		const current = display
		if (current && !attachments.some((file) => file.id === current.id)) display = undefined
	})
	function failed() {
		error = zh ? '未能确认操作。请先核对附件列表。' : 'Action unconfirmed. Check the attachment list.'
	}
	function path(f: TaskAttachment) {
		return { task: task.id, attachment: f.id! }
	}
	async function refresh() {
		if (session.signal.aborted) return
		const keys = [['task', task.id], ['upcoming'], ['calendar-tasks'], ['comments', task.id]]
		await Promise.all([
			refreshTaskLists(session.cache, task.project_id),
			...keys.map((queryKey) => session.cache.invalidateQueries({ queryKey })),
			invalidateDrive(session),
		])
	}
	async function closeUpload(refetch = true) {
		const trigger = uploadButton
		files = undefined
		await tick()
		if (!files && writable && !life.signal.aborted && trigger?.isConnected)
			trigger.focus({ preventScroll: true })
		if (refetch && !life.signal.aborted) await refresh()
	}
	async function fromDrive(rows: DriveFile[]) {
		if (disabled || !writable) return
		busy = true
		error = ''
		note = ''
		const selected = rows.map(entry)
		const used = new Set(attachments.map((a) => a.file?.id))
		let count = 0
		try {
			for (const row of selected) {
				if (used.has(row.file_id)) continue
				const { data } = await api.driveAttach({
					client: session.client,
					path: { file: row.file_id },
					body: { task_id: task.id, revision: row.revision },
					signal: life.signal,
				})
				if (!data.id || data.task_id !== task.id || data.file?.id !== row.file_id)
					throw Error('Missing receipt')
				used.add(row.file_id)
				count++
			}
			note = count
				? zh
					? '已附加 ' + count + ' 个文件，复用网盘原件。'
					: 'Attached ' + count + ' files using originals in Drive.'
				: zh
					? '这些文件已在任务中。'
					: 'Already attached.'
		} catch (err) {
			failed()
			throw err
		} finally {
			busy = false
			await refresh()
		}
	}
	async function detach() {
		if (!removing || disabled || !writable) return
		busy = true
		error = ''
		note = ''
		try {
			await api.taskAttachmentsDelete({ client: session.client, path: path(removing), signal: life.signal })
			note = session.guest
				? zh
					? '已从任务移除附件。'
					: 'Attachment removed.'
				: zh
					? '已从任务移除附件。网盘中已有的文件不受影响。'
					: 'Attachment removed. Existing Drive files are unchanged.'
		} catch {
			failed()
		} finally {
			removing = undefined
			await refresh()
			busy = false
		}
	}
	async function cover(f: TaskAttachment) {
		if (disabled || !writable) return
		error = ''
		note = ''
		const change = task.cover_image_attachment_id === f.id ? 0 : f.id
		const saved = await board.run(
			key,
			() => board.props.onupdate(task, { cover_image_attachment_id: change }),
			'saved',
		)
		if (saved)
			note = change
				? zh
					? '已设为任务封面。'
					: 'Cover set.'
				: zh
					? '已取消封面，附件保留。'
					: 'Cover cleared. Attachment kept.'
		else
			error = zh
				? '无法更新封面，请检查图片格式及任务权限。'
				: 'Could not update cover. Check the file format and permissions.'
	}
	async function download(f: TaskAttachment) {
		if (busy) return
		busy = true
		error = ''
		note = ''
		try {
			const { data } = await api.taskAttachmentsDownload({
				client: session.client,
				path: path(f),
				parseAs: 'blob',
				signal: life.signal,
			})
			life.signal.throwIfAborted()
			if (!(data instanceof Blob)) throw Error()
			await saveDownload(session, data, f.file?.name ?? 'file', life.signal)
		} catch {
			error = zh ? '无法下载，请重试。' : 'Could not download. Try again.'
		} finally {
			busy = false
		}
	}
	$effect(() => {
		const current = display
		if (!current) return
		previewAttempt
		const pdf = isPdf(current)
		if (pdf && navigator.pdfViewerEnabled === false) {
			preview = 'unsupported'
			return
		}
		const controller = new AbortController()
		const signal = AbortSignal.any([controller.signal, session.signal, life.signal])
		const client = session.client
		const scope = path(current)
		let url = ''
		preview = ''
		signal.addEventListener(
			'abort',
			() => {
				if (url) URL.revokeObjectURL(url)
			},
			{ once: true },
		)
		async function load(attachment: TaskAttachment) {
			try {
				const request = { client, path: scope, parseAs: 'blob' as const, signal }
				const data = pdf
					? (await api.taskAttachmentsDownload({ ...request, cache: 'no-store' })).data
					: await taskPreview(session, scope.task, attachment, signal)
				guard(session, signal)
				if (!(data instanceof Blob)) throw Error()
				if (pdf) {
					// The download endpoint sends PDFs as binary attachments.
					// Verify the file header before assigning an inline content type.
					if ((data.type !== pdfType && data.type !== binary) || (await data.slice(0, 5).text()) !== '%PDF-')
						throw Error()
					guard(session, signal)
				}
				url = URL.createObjectURL(pdf ? data.slice(0, data.size, pdfType) : data)
				preview = url
			} catch {
				if (!signal.aborted) preview = 'failed'
			}
		}
		void load(current)
		return () => controller.abort()
	})
</script>

{#if writable || attachments.length}
	<section class="files" bind:this={section}>
		<div class="bar">
			<h4>
				<Paperclip size={16} />{localize('task.attachment.title', zh ? '附件' : 'Files')} · {attachments.length}
			</h4>
			{#if writable}
				<input
					type="file"
					multiple
					hidden
					bind:this={input}
					onchange={(event) => {
						const input = event.currentTarget
						if (input.files?.length) files = [...input.files]
						input.value = ''
						error = ''
						note = ''
					}}
				/>
				<button
					bind:this={uploadButton}
					class="ba-control"
					{disabled}
					{@attach shortcut('attach')}
					onclick={() => input?.click()}
				>
					<Upload size={15} />{localize('task.attachment.upload', zh ? '上传附件' : 'Upload')}
				</button>
				{#if !session.guest}<button class="ba-control" {disabled} onclick={() => (picker = true)}>
						<HardDrive size={15} />{zh ? '从网盘选择' : 'Use Drive'}
					</button>{/if}
				{#if !session.guest && task.project_id && task.project_id > 0}
					<button class="ba-control" {disabled} onclick={() => (projectPicker = true)}>
						<Boxes size={15} />{zh ? '复用项目文件' : 'Reuse project file'}
					</button>
				{/if}
			{/if}
		</div>
		{#if note}<small role="status">{note}</small>{/if}
		{#if error}<p class="issue" role="alert">{error}</p>{/if}
		{#each attachments.slice(0, more) as file (file.id)}
			{const current = $derived(task.cover_image_attachment_id === file.id)}
			{const name = $derived(file.file?.name ?? '#' + file.id)}
			<div class="file" id={file.file?.id ? 'file-' + file.file.id : undefined} tabindex="-1">
				<div class="name">
					{#if image(file) || isPdf(file)}
						<button class="title" title={name} onclick={(event) => openPreview(file, event.currentTarget)}>
							<bdi>{name}</bdi>
						</button>
					{:else}
						<bdi>{name}</bdi>
					{/if}
					<small>{size(file.file?.size)} {current ? (zh ? '· 封面' : '· Cover') : ''}</small>
				</div>
				<button
					class="ba-control"
					disabled={busy}
					aria-label={(zh ? '下载 ' : 'Download ') + name}
					title={localize('misc.download', zh ? '下载' : 'Download')}
					onclick={() => download(file)}
				>
					<Download size={16} />
				</button>
				{#if writable}
					{#if image(file) || current}
						{const title = $derived(
							current
								? localize('task.attachment.unsetAsCover', zh ? '取消封面' : 'Clear cover')
								: localize('task.attachment.setAsCover', zh ? '设为封面' : 'Set cover'),
						)}
						<button
							class="ba-control"
							{title}
							aria-label={title + ' ' + name}
							aria-pressed={current}
							{disabled}
							onclick={() => cover(file)}
						>
							{#if current}<ImageOff size={16} />{:else}<Image size={16} />{/if}
						</button>
					{/if}
					<button
						class="ba-control"
						{disabled}
						title={zh ? '移除附件' : 'Detach'}
						aria-label={(zh ? '移除附件 ' : 'Detach ') + name}
						onclick={() => (removing = file)}
					>
						<Unlink size={16} />
					</button>
				{/if}
			</div>
		{/each}
		{#if more < attachments.length}<button class="ba-control" onclick={() => (more += 24)}>
				{zh ? '更多附件' : 'More files'} · {attachments.length - more}
			</button>{/if}
	</section>
{/if}
{#if removing}
	<Modal
		{lang}
		title={zh ? '移除任务附件' : 'Detach from task'}
		kicker="TASK / FILE"
		locked={busy}
		close={() => (removing = undefined)}
	>
		<strong><bdi>{removing.file?.name}</bdi></strong>
		<p>
			{session.guest
				? zh
					? '这也会移除正文、封面和评论中的对应图片。访客上传的附件不会自动存入网盘，如需保留请先下载。'
					: 'Matching images will also be removed from the description, cover and comments. Guest uploads have no automatic Drive copy. Download first to keep a copy.'
				: zh
					? '这也会移除正文、封面和评论中的对应图片。网盘中已有的文件不受影响。如果只有这一份，请先下载。'
					: 'Matching images will also be removed from the description, cover and comments. Existing Drive files are unchanged. If this is your only copy, download it first.'}
		</p>
		{#snippet footer()}<button class="action" disabled={busy} onclick={() => (removing = undefined)}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button class="action solid" {disabled} onclick={detach}>{zh ? '确认移除' : 'Detach'}</button>{/snippet}
	</Modal>
{:else if display}
	<Modal {lang} title={display.file?.name ?? ''} kicker="PREVIEW" wide close={closePreview}>
		{#if preview === 'unsupported'}<p role="status">
				{zh
					? '此浏览器不能内嵌显示 PDF。可以下载原件。'
					: 'This browser cannot display PDFs here. Download the original.'}
			</p>
		{:else if preview === 'failed'}<p role="alert">
				{zh ? '预览不可用，可以下载原件。' : 'No preview. Download the original instead.'}
			</p>
			{#if isPdf(display)}<button class="action" onclick={() => (previewAttempt += 1)}>
					{localize('loadingError.tryAgain', zh ? '重试' : 'Retry')}
				</button>{/if}
		{:else if preview}
			{#if isPdf(display)}
				<iframe src={preview} title={display.file?.name ?? 'PDF'} referrerpolicy="no-referrer"></iframe>
			{:else}
				<img src={preview} alt={display.file?.name ?? ''} />
			{/if}
		{:else}<p role="status">{zh ? '正在读取预览…' : 'Loading preview…'}</p>{/if}
		{#snippet footer()}<button class="action" disabled={busy} onclick={() => display && download(display)}>
				<Download size={16} />{zh ? '下载原件' : 'Download original'}
			</button>{/snippet}
	</Modal>
{:else if projectPicker && writable}
	{#await openView('drive/ProjectFiles', () => import('../drive/ProjectFiles.svelte')) then source}
		<source.default {lang} {session} target={task}
			close={() => (projectPicker = false)}
			added={() => {
				projectPicker = false
				error = ''
				note = zh ? '已复用项目原件，无需另外上传。' : 'Attached the original without another upload.'
			}}
		/>
	{:catch}<button class="action" onclick={() => (projectPicker = false)}>
			{zh ? '项目文件暂时不可用，关闭' : 'Project files unavailable. Close'}
		</button>{/await}
{:else if picker}
	{#await openView('drive/DrivePicker', () => import('../drive/DrivePicker.svelte')) then source}
		<source.default {lang} {session} multiple onpick={fromDrive} onclose={() => (picker = false)} />
	{:catch}<button class="action" onclick={() => (picker = false)}>
			{zh ? '网盘暂时不可用，关闭' : 'Drive unavailable. Close'}
		</button>{/await}
{:else if files}
	{#await openView('drive/Uploader', () => import('../drive/Uploader.svelte')) then uploader}
		<uploader.default
			{lang}
			{session}
			{files}
			taskId={task.id}
			onattached={() => {
				note = session.guest
					? zh
						? '附件已保存至任务。访客上传的文件不会存入个人网盘。'
						: 'Attached to the task. Guest uploads are not saved to a personal Drive.'
					: zh
						? '附件已保存至任务和个人网盘。'
						: 'Saved to the task and your Drive.'
			}}
			onclose={() => closeUpload()}
		/>
	{:catch}<button class="action" onclick={() => closeUpload(false)}>
			{zh ? '上传暂时不可用，关闭' : 'Upload unavailable. Close'}
		</button>{/await}
{/if}

<style>
	.file:target, .file:focus {
		outline: 2px solid var(--blue);
		outline-offset: 2px;
		background: color-mix(in srgb,var(--blue) 8%,var(--surface));
	}
	iframe {
		display: block;
		width: 100%;
		height: 70dvh;
		border: 0;
	}
	.files {
		margin-block: 18px;
		border-top: 1px solid var(--line);
		font-size: 0.875rem;
	}
	.bar,
	.file,
	h4 {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}
	.bar,
	.file {
		padding: 7px 0;
		flex-wrap: wrap;
	}
	.file {
		border-top: 1px solid var(--line);
	}
	h4 {
		margin: 0 auto 0 0;
		min-height: 40px;
	}
	.name {
		display: grid;
		min-width: 80px;
		flex: 1;
		overflow-wrap: anywhere;
		gap: 4px;
	}
	small {
		color: var(--muted);
	}
	.title {
		color: var(--blue);
		text-decoration: underline;
		text-align: start;
		padding: 0;
		overflow-wrap: anywhere;
		min-width: 0;
	}
	img {
		display: block;
		max-width: 100%;
		max-height: 70dvh;
		margin: auto;
	}
	.ba-control[aria-pressed='true'] {
		background: var(--accent);
		color: var(--hot);
	}
	@media (max-width: 425px) {
		.bar h4 {
			width: 100%;
		}
		.file .ba-control {
			min-width: 40px;
			padding-inline: 5px;
		}
	}
</style>
