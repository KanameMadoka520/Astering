<script lang="ts">
	import { cameraAccept, cameraCandidate } from '../core/cameraPhoto'
	import Deferred from '../shell/Deferred.svelte'
	import { openView } from '../core/viewLoader'
	import Mention from './Mention.svelte'
	import { possibleAssignees } from './reader'
	import { mentionContent } from '../editor/suggestions'
	import { member, quoted } from './references'
	import { checklist } from './taskItem'
	import { onDestroy, tick, untrack } from 'svelte'
	import { Extension, Node, type Editor } from '@tiptap/core'
	import { Plugin } from '@tiptap/pm/state'
	import { ImagePlus, ImageOff, Upload } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Lang } from '../board/types'
	import type { Card } from '../board/hierarchy'
	import { attachmentPath, attachPhoto, isPhoto, prepareBody } from './media'
	let {
		session,
		task,
		lang,
		label,
		initial,
		change,
		disabled = false,
		allowUpload = false,
		autoFocus = false,
		position,
	}: {
		session?: Session
		task: Card
		lang: Lang
		label: string
		initial: string
		change: (html: string) => void
		disabled?: boolean
		allowUpload?: boolean
		autoFocus?: boolean
		position?: (editor: Editor) => void
	} = $props()
	const original = untrack(() => task)
	const source = untrack(() => prepareBody(initial, original))
	// A collaborator may attach or remove files while this draft is open.
	// Keep the initial document, but use the latest authorized picker entries.
	let photos = $derived((task.attachments ?? []).filter((f) => f.id && isPhoto(f)))
	let files = $derived(new Map(task.attachments?.map((f) => [f.id, f])))
	let zh = $derived(lang === 'zh-CN')
	let editor = $state.raw<Editor>()
	let selection = $state(0)
	let selected = $state(false)
	let prompt = $state.raw<{ position: number; id: number; previous: string }>()
	let altText = $state('')
	let altInput = $state<HTMLInputElement>()
	let removed = $state(0),
		members = $state(false)
	let uploadInput = $state<HTMLInputElement>()
	let uploads = $state.raw<File[]>()
	let reviewingUpload = $state(false)
	let uploadIssue = $state(false)
	let attachment: number | undefined
	let alive = true
	onDestroy(() => (alive = false))
	const imageTypes = [
		'image/png',
		'image/apng',
		'image/jpeg',
		'image/gif',
		'image/webp',
		'image/bmp',
		'image/tiff',
	]
	const localImage = (file: File) => imageTypes.includes(file.type) || cameraCandidate(file)
	const pasteImage = Extension.create({
		name: 'pasteTaskAttachment',
		addProseMirrorPlugins() {
			return [
				new Plugin({
					props: {
						handlePaste: (_view, event) => {
							const files = event.clipboardData?.files
							if (!files?.length) return false
							return queueImage(Array.from(files).find(localImage))
						},
						handleDrop: (_view, event, _slice, moved) => {
							if (moved) return false
							return queueImage(Array.from(event.dataTransfer?.files ?? []).find(localImage))
						},
					},
				}),
			]
		},
	})
	function queueImage(file: File | undefined) {
		if (!file || !session || session.signal.aborted || disabled || !allowUpload || uploads || reviewingUpload)
			return false
		uploadIssue = false
		uploads = [file]
		return true
	}
	const image = Node.create({
		name: 'attachmentPicture',
		group: 'inline',
		inline: true,
		atom: true,
		selectable: true,
		draggable: false,
		addAttributes() {
			return {
				id: { default: null, parseHTML: (el) => Number(el.dataset.attachment) },
				alt: { default: null, parseHTML: (el) => el.dataset.alt ?? null },
				title: { default: '', parseHTML: (el) => el.title ?? '' },
			}
		},
		parseHTML() {
			return [
				{
					tag: 'span[data-attachment]',
					getAttrs: (el) => (files.has(Number(el.dataset.attachment)) ? {} : false),
				},
			]
		},
		renderHTML({ node }) {
			const { id, alt, title } = node.attrs
			// WebKit fetches src even on detached nodes created during getHTML().
			// Emit an inert attribute and materialize the URL only in the wire string.
			return [
				'img',
				{ 'data-task-source': attachmentPath(original.id, id), alt, ...(title ? { title } : {}) },
			]
		},
		addNodeView() {
			return ({ node }) => {
				const dom = document.createElement('span')
				const { id, alt, title } = node.attrs
				const file = files.get(id)
				if (!file || !session) {
					dom.textContent = zh ? '图片不可用' : 'Image unavailable'
					return { dom }
				}
				const source = { file, alt, title }
				const destroy = attachPhoto(dom, session, original.id, source, lang)
				return {
					dom,
					destroy,
					// An alt edit must not detach the image or fetch the preview again.
					update(next) {
						if (next.type !== node.type || next.attrs.id !== id || next.attrs.title !== title) return false
						source.alt = next.attrs.alt
						const img = dom.querySelector('img')
						if (img) img.alt = source.alt ?? file.file?.name ?? '#' + id
						return true
					},
					ignoreMutation: ({ type }) => type !== 'selection',
				}
			}
		},
	})
	const extension = {
		async people(term: string, signal: AbortSignal) {
			const project = task.project_id
			if (!session || session.guest || disabled || !session.site.online || !project || project < 0) return []
			const members = await possibleAssignees(session.client, project, term, true).queryFn({ signal })
			if (disabled || task.project_id !== project || signal.aborted || session.signal.aborted) return []
			return members
				.flatMap((user) => (user.username ? [{ id: user.username, label: user.name || user.username }] : []))
				.slice(0, 15)
		},
		extensions: [image, pasteImage, ...checklist(untrack(() => zh)), member, quoted],
		clean: () => source.html,
		ready: (e: Editor) => {
			editor = e
			if (position && !disabled) position(e)
			if (autoFocus && !disabled && (document.activeElement === document.body || !document.activeElement))
				e.commands.focus('end')
			const update = () => {
				selected = e.isActive('attachmentPicture')
				prompt = undefined
			}
			e.on('selectionUpdate', update)
			e.on('update', update)
			return () => {
				e.off('selectionUpdate', update)
				e.off('update', update)
				editor = undefined
			}
		},
	}
	async function describe(position: number) {
		if (!editor || disabled) return
		const node = editor.state.doc.nodeAt(position)
		if (node?.type.name !== 'attachmentPicture' || !files.has(node.attrs.id)) return
		altText = node.attrs.alt ?? ''
		prompt = { position, id: node.attrs.id, previous: altText }
		await tick()
		altInput?.focus()
		altInput?.select()
	}
	function finish(apply: boolean, focus = true) {
		if (!editor || !prompt) return
		const { position, id } = prompt
		prompt = undefined
		const node = editor.state.doc.nodeAt(position)
		// Target the occurrence, not every use of this attachment in the document.
		if (
			apply &&
			!disabled &&
			files.has(id) &&
			node?.type.name === 'attachmentPicture' &&
			node.attrs.id === id
		) {
			editor.view.dispatch(
				editor.state.tr.setNodeMarkup(position, undefined, { ...node.attrs, alt: altText.trim() }),
			)
		}
		if (focus) editor.view.focus()
	}
	function altKey(e: KeyboardEvent) {
		if (e.isComposing || e.keyCode === 229) return
		if (e.key === 'Escape' || (e.key === 'Enter' && e.currentTarget === altInput)) {
			e.preventDefault()
			e.stopPropagation()
			finish(e.key === 'Enter')
		}
	}
	function altKeys(node: HTMLElement) {
		node.addEventListener('keydown', altKey)
		return () => node.removeEventListener('keydown', altKey)
	}
	function insert() {
		if (insertPicture(selection)) selection = 0
	}
	function insertPicture(id: number) {
		const file = files.get(id)
		if (!editor || disabled || !file?.id || !isPhoto(file)) return false
		if (!editor.commands.insertContent({ type: 'attachmentPicture', attrs: { id, alt: '' } })) return false
		void describe(editor.state.selection.from - 1)
		removed = 0
		return true
	}
	async function finishUpload() {
		const id = attachment
		const target = session
		attachment = undefined
		uploads = undefined
		if (!target || target.signal.aborted || !alive) return
		reviewingUpload = true
		try {
			await target.cache.invalidateQueries(
				{ queryKey: ['task', original.id], exact: true },
				{ throwOnError: true },
			)
			await tick()
			if (id && alive && session === target && !target.signal.aborted && allowUpload)
				uploadIssue = !insertPicture(id)
		} catch {
			if (id && alive && !target.signal.aborted) uploadIssue = true
		} finally {
			reviewingUpload = false
		}
	}
	function remove() {
		if (!editor || disabled || !editor.isActive('attachmentPicture')) return
		const id = editor.getAttributes('attachmentPicture').id
		if (editor.chain().focus().deleteSelection().run()) removed = id
	}

	function insertStages() {
		if (!editor || disabled) return
		const stage = (head: string) => [
			{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: head }] },
			{
				type: 'taskList',
				content: [1, 2].map((n) => ({
					type: 'taskItem',
					content: [{ type: 'paragraph', content: [{ type: 'text', text: (zh ? '清单项 ' : 'Step ') + n }] }],
				})),
			},
		]
		editor
			.chain()
			.focus()
			.insertContent([...stage(zh ? '阶段一' : 'Phase 1'), ...stage(zh ? '阶段二' : 'Phase 2')])
			.run()
	}
</script>

{#if source.protectedBody}
	<p class="notice">
		{zh
			? '为保护这里的嵌入内容和特殊格式，正文以只读方式保留。'
			: 'This text is read-only to preserve embedded media and special formatting.'}
	</p>
{:else}
	<Deferred
		{lang}
		title={zh ? '正文编辑器' : 'Text editor'}
		load={() => openView('editor/Editor', () => import('../editor/Editor.svelte'))}
	>
		{#snippet children(dialog)}<dialog.default
				{lang}
				{initial}
				{label}
				{disabled}
				change={(html) => change(html.replaceAll('<img data-task-source="', '<img src="'))}
				{extension}
			/>{/snippet}
	</Deferred>
	<div class="picker">
		<button type="button" class="action" disabled={disabled || !editor} onclick={insertStages}>
			{zh ? '插入阶段模板' : 'Insert phases'}
		</button>
		{#if session && !session.guest && task.project_id}
			<button
				class="action"
				type="button"
				aria-expanded={members}
				disabled={disabled || !editor}
				onclick={() => (members = !members)}
			>
				@ {zh ? '提及成员' : 'Mention'}
			</button>
		{/if}
		<small>{zh ? '用标题分组，在清单里勾选进度。' : 'Group checklist items with headings.'}</small>
	</div>
	{#if session && members && task.project_id}
		<Mention
			{session}
			{zh}
			{disabled}
			project={task.project_id}
			choose={(user) => {
				if (!editor || disabled || !user.username) return
				editor
					.chain()
					.focus()
					.insertContent(mentionContent({ id: user.username, label: user.name || user.username }))
					.run()
				members = false
			}}
		/>
	{/if}
	{#if session && allowUpload}
		<div class="picker">
			<input
				hidden
				type="file"
				aria-label={zh ? '正文图片文件' : 'Description image file'}
				accept={[...imageTypes, cameraAccept].join(',')}
				bind:this={uploadInput}
				onchange={({ currentTarget }) => {
					const file = currentTarget.files?.[0]
					currentTarget.value = ''
					queueImage(file)
				}}
			/>
			<button
				class="action"
				type="button"
				disabled={disabled || !editor || !!uploads || reviewingUpload}
				onclick={() => uploadInput?.click()}
			>
				<Upload size={16} />{zh ? '上传图片并插入' : 'Upload and insert image'}
			</button>
			{#if uploadIssue}<small role="status">
					{zh
						? '图片已上传。请重新读取任务，再从附件选择插入。'
						: 'Image uploaded. Refresh the task, then insert it from the attachment picker.'}
				</small>{/if}
		</div>
	{/if}
	{#if session && uploads}
		{#await openView('drive/Uploader', () => import('../drive/Uploader.svelte')) then uploader}
			<uploader.default
				{lang}
				{session}
				taskId={original.id}
				files={uploads}
				imagesOnly
				onattached={(file) => (attachment = file.id)}
				onclose={finishUpload}
			/>
		{:catch}
			<button class="action" type="button" onclick={() => (uploads = undefined)}>
				{zh ? '上传工具暂时不可用，关闭' : 'Uploader unavailable. Close'}
			</button>
		{/await}
	{/if}
	{#if session && photos.length}
		<div class="picker">
			<select
				aria-label={zh ? '选择任务附件图片' : 'Choose a task image'}
				bind:value={selection}
				disabled={disabled || !editor}
			>
				<option value={0}>{zh ? '从任务附件选图' : 'Choose an attached image'}</option>
				{#each photos as file (file.id)}
					<option value={file.id}>{file.file?.name || '#' + file.id}</option>
				{/each}
			</select>
			<button
				type="button"
				class="action"
				disabled={disabled || !editor || !files.has(selection)}
				onclick={insert}
			>
				<ImagePlus size={16} />{zh ? '插入图片' : 'Insert image'}
			</button>
			{#if selected}
				<button
					type="button"
					class="action"
					disabled={disabled || !editor}
					onclick={() => editor && describe(editor.state.selection.from)}
				>
					{zh ? '替代文本' : 'Alt text'}
				</button>
				<button type="button" class="action" {disabled} onclick={remove}>
					<ImageOff size={16} />{zh ? '从正文移除' : 'Remove from text'}
				</button>
			{/if}
		</div>
		{#if prompt && files.has(prompt.id)}
			<div
				class="picker alt-tools"
				onfocusout={(e) => {
					if (
						e.relatedTarget instanceof Element &&
						!e.currentTarget.contains(e.relatedTarget) &&
						prompt &&
						altText !== prompt.previous
					)
						finish(true, false)
				}}
			>
				<label>
					{zh ? '图片替代文本' : 'Image alt text'}
					<input
						bind:this={altInput}
						bind:value={altText}
						{disabled}
						{@attach altKeys}
						placeholder={zh
							? '描述图片内容，装饰图可留空'
							: 'Describe the image or leave blank for decoration'}
					/>
				</label>
				<button class="action" type="button" {disabled} {@attach altKeys} onclick={() => finish(true)}>
					{zh ? '应用替代文本' : 'Apply alt text'}
				</button>
				<button class="action" type="button" {@attach altKeys} onclick={() => finish(false)}>
					{zh ? '取消编辑替代文本' : 'Cancel alt text'}
				</button>
			</div>
		{/if}
		{#if removed}<p role="status">
				{#if files.has(removed)}
					{zh
						? '图片已从草稿移除，原文件仍保留在任务附件中。'
						: 'Removed from the draft. The task attachment is still available.'}
				{:else}
					{zh ? '失效的图片已从草稿移除。' : 'Removed the unavailable image from the draft.'}
				{/if}
			</p>{/if}
	{/if}
{/if}

<style>
	.picker {
		display: flex;
		flex-wrap: wrap;
		gap: 0.45rem;
		align-items: center;
		margin-top: 0.5rem;
	}
	.alt-tools {
		padding: 0.6rem;
		border-inline-start: 3px solid var(--blue);
		background: var(--paper);
	}
	.alt-tools label {
		display: grid;
		width: 100%;
		gap: 0.35rem;
		min-width: 0;
		font-size: 0.85rem;
		font-weight: 650;
	}
	.alt-tools input {
		width: 100%;
		font-size: 1rem;
	}
	select,
	input {
		min-width: 0;
		max-width: 100%;
		flex: 1 1 11rem;
		background: var(--surface);
		color: inherit;
		border: 1px solid var(--line);
		font: inherit;
		padding: 0.45rem;
	}
	p {
		font-size: 0.875rem;
		line-height: 1.55;
		color: var(--muted);
	}
	@media (pointer: coarse) {
		select,
		input,
		button {
			min-height: 44px;
			font-size: 1rem;
		}
	}
	:global(.tiptap .member) {
		background: var(--paper);
		color: var(--blue);
		font-weight: 600;
		padding: 0 0.2rem;
	}
</style>
