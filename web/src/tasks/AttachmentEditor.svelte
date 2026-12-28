<script lang="ts">
	import Mention from './Mention.svelte'
	import { member, quoted } from './references'
	import { checklist } from './taskItem'
	import { untrack } from 'svelte'
	import { Node, type Editor } from '@tiptap/core'
	import { ImagePlus, ImageOff } from '@lucide/svelte'
	import TextEditor from '../editor/Editor.svelte'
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
		autoFocus = false,
	}: {
		session?: Session
		task: Card
		lang: Lang
		label: string
		initial: string
		change: (html: string) => void
		disabled?: boolean
		autoFocus?: boolean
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
	let removed = $state(0),
		members = $state(false)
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
				alt: { default: '', parseHTML: (el) => el.dataset.alt ?? '' },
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
				const destroy = attachPhoto(dom, session, original.id, { file, alt, title }, lang)
				return { dom, destroy, ignoreMutation: ({ type }) => type !== 'selection' }
			}
		},
	})
	const extension = {
		extensions: [image, ...checklist(untrack(() => zh)), member, quoted],
		clean: () => source.html,
		ready: (e: Editor) => {
			editor = e
			if (autoFocus && !disabled && (document.activeElement === document.body || !document.activeElement))
				e.commands.focus('end')
			const update = () => (selected = e.isActive('attachmentPicture'))
			e.on('selectionUpdate', update)
			return () => {
				e.off('selectionUpdate', update)
				editor = undefined
			}
		},
	}
	function insert() {
		const file = files.get(selection)
		if (!editor || disabled || !file?.id || !isPhoto(file)) return
		editor
			.chain()
			.focus()
			.insertContent({ type: 'attachmentPicture', attrs: { id: file.id, alt: file.file?.name ?? '' } })
			.run()
		removed = 0
		selection = 0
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
	<TextEditor
		{lang}
		{initial}
		{label}
		{disabled}
		change={(html) => change(html.replaceAll('<img data-task-source="', '<img src="'))}
		{extension}
	/>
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
				if (!editor || disabled) return
				editor
					.chain()
					.focus()
					.insertContent([
						{ type: 'projectMember', attrs: { id: user.username, label: user.name || user.username } },
						{ type: 'text', text: ' ' },
					])
					.run()
				members = false
			}}
		/>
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
				<button type="button" class="action" {disabled} onclick={remove}>
					<ImageOff size={16} />{zh ? '从正文移除' : 'Remove from text'}
				</button>
			{/if}
		</div>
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
	select {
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
