<script lang="ts">
	import Deferred from '../shell/Deferred.svelte'
	import { openView } from '../core/viewLoader'
	import { untrack, onDestroy } from 'svelte'
	import { ImagePlus, FolderOpen, Trash2, RefreshCw, Check } from '@lucide/svelte'
	import type { Editor as Tiptap } from '@tiptap/core'
	import type { DriveFile } from '@sdk/types.gen'
	import { NodeSelection } from '@tiptap/pm/state'
	import { imageExtension, picture } from './photos'
	import { readImage, dimensions } from './media'
	import { id, type Context } from './model'
	import { isCompassImageType, clipCompassImageText, type CompassImageRef } from './images'
	import { sanitizeCompass } from './sanitizeCompass'
	let {
		lang,
		session,
		space,
		content,
		change,
		disabled,
		working = $bindable(false),
	}: Pick<Context, 'session' | 'lang'> & {
		space: number
		content: string
		change: (html: string) => void
		disabled: boolean
		working: boolean
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	const life = new AbortController()
	onDestroy(() => life.abort())
	let editor = $state.raw<Tiptap>()
	let files = $state<File[]>([]),
		picker = $state(false),
		loading = $state(false)
	let focus = $state.raw<CompassImageRef>(),
		alt = $state(''),
		title = $state('')
	let replacing = $state.raw<CompassImageRef>()
	let error = $state(''),
		unavailable = $state<number[]>([])
	let anchor: number | undefined
	$effect(() => {
		working = loading || picker || !!files.length
	})
	function active(e: Tiptap) {
		const selection = e.state.selection
		const ref =
			selection instanceof NodeSelection && selection.node.type.name === picture
				? (selection.node.attrs as CompassImageRef)
				: undefined
		if (ref !== focus) {
			focus = ref
			alt = ref?.alt ?? ''
			title = ref?.title ?? ''
		}
	}
	function choose(items: File[], pos?: number) {
		if (loading || disabled || !editor) return
		const filtered = items.filter((file) => isCompassImageType(file.type))
		error =
			filtered.length === items.length ? '' : zh ? '已跳过不支持的图片格式。' : 'Unsupported images skipped.'
		if (filtered.length) {
			files = filtered.slice(0, 100)
			anchor = pos ?? editor.state.selection.from
			replacing = undefined
		}
	}
	function drive(replace = false) {
		if (loading || !editor) return
		replacing = replace ? focus : undefined
		anchor = editor.state.selection.from
		picker = true
		error = ''
	}
	async function insert(items: DriveFile[]) {
		const e = editor
		if (!items.length || loading || !e || life.signal.aborted || anchor === undefined) return
		loading = true
		const at = anchor
		const before = replacing
		try {
			const existing = new Set<number>()
			e.state.doc.descendants((node, pos) => {
				if (node.type.name === picture && (!before || pos !== at)) existing.add(node.attrs.fileId)
			})
			const images: CompassImageRef[] = []
			for (const row of items) {
				const file = row.file_id
				if (!id(file) || row.purging) continue
				if (existing.size >= 100 && !existing.has(file)) {
					error = zh ? '每篇最多 100 张图片。' : 'Up to 100 images per entry.'
					continue
				}
				const data = await readImage(session, space, file, life.signal)
				const shape = await dimensions(data, life.signal)
				existing.add(file)
				images.push({ fileId: file, alt: before?.alt ?? '', title: before?.title ?? '', ...shape })
				if (before) break
			}
			if (!images.length || e.isDestroyed || life.signal.aborted) return
			if (before && e.state.doc.nodeAt(at)?.attrs.fileId !== before.fileId)
				throw new Error('Selection changed')
			const position = before ? { from: at, to: at + 1 } : at
			if (
				!e.commands.insertContentAt(
					position,
					images.map((attrs) => ({ type: picture, attrs })),
					{ updateSelection: false },
				)
			)
				throw new Error('Cannot insert')
		} catch {
			error = zh
				? '没有插入图片。请检查文件权限和格式后重试。'
				: 'Could not insert. Check file access and format.'
		} finally {
			loading = false
			replacing = undefined
			anchor = undefined
		}
	}
	function removeUnavailable() {
		const e = editor
		if (!e) return
		const tr = e.state.tr,
			positions: number[] = []
		e.state.doc.descendants((node, pos) => {
			if (node.type.name === picture && unavailable.includes(node.attrs.fileId)) positions.push(pos)
		})
		for (const pos of positions.reverse()) tr.delete(pos, pos + 1)
		e.view.dispatch(tr)
		unavailable = []
	}
	const extension = untrack(() => ({
		extensions: [
			imageExtension(
				session,
				space,
				zh ? ['图片加载中', '图片不可用'] : ['Loading image', 'Image unavailable'],
				choose,
				(n) => {
					if (!unavailable.includes(n)) unavailable = [...unavailable, n]
				},
			),
		],
		clean: sanitizeCompass,
		ready(e: Tiptap) {
			editor = e
			const update = () => active(e)
			e.on('selectionUpdate', update)
			e.on('update', update)
			return () => {
				e.off('selectionUpdate', update)
				e.off('update', update)
				editor = undefined
			}
		},
	}))
</script>

<div class="cs-writing">
	<div class="line tray">
		<label class="action frame">
			<ImagePlus size={16} />{zh ? '添加图片' : 'Add images'}
			<input
				type="file"
				multiple
				accept="image/jpeg,image/png,image/webp,image/gif"
				disabled={disabled || working || !editor}
				onchange={(e) => {
					choose(Array.from(e.currentTarget.files ?? []))
					e.currentTarget.value = ''
				}}
			/>
		</label>
		<button
			class="action frame"
			aria-label={zh ? '从网盘选择' : 'Choose from Drive'}
			disabled={disabled || working || !editor}
			onclick={() => drive()}
		>
			<FolderOpen size={16} />{zh ? '网盘图片' : 'Drive images'}
		</button>
		{#if loading}<small role="status">{zh ? '正在核对空间图片…' : 'Checking image access…'}</small>{/if}
		{#if unavailable.length}<button class="action" disabled={disabled || working} onclick={removeUnavailable}>
				{zh ? '移除不可用图片' : 'Remove unavailable images'} ({unavailable.length})
			</button>{/if}
	</div>
	{#if error}<p class="issue">{error}</p>{/if}
	{#if focus}
		<div class="line metadata">
			<label class="cs-label">{zh ? '替代文字' : 'Alt text'}<input maxlength="500" bind:value={alt} /></label>
			<label class="cs-label">{zh ? '图注' : 'Caption'}<input maxlength="500" bind:value={title} /></label>
			<button
				class="action solid"
				disabled={disabled || working}
				onclick={() =>
					editor
						?.chain()
						.focus()
						.updateAttributes(picture, { alt: clipCompassImageText(alt), title: clipCompassImageText(title) })
						.run()}
			>
				<Check size={16} />{zh ? '应用' : 'Apply'}
			</button>
			<button class="action" disabled={disabled || working} onclick={() => drive(true)}>
				<RefreshCw size={15} />{zh ? '替换' : 'Replace'}
			</button>
			<button
				class="action"
				disabled={disabled || working}
				onclick={() => editor?.chain().focus().deleteSelection().run()}
			>
				<Trash2 size={15} />{zh ? '移除' : 'Remove'}
			</button>
		</div>
	{/if}
	<Deferred
		{lang}
		title={zh ? '正文编辑器' : 'Text editor'}
		load={() => openView('editor/Editor', () => import('../editor/Editor.svelte'))}
	>
		{#snippet children(dialog)}<dialog.default
				{lang}
				{extension}
				initial={content}
				label={zh ? '正文' : 'Content'}
				{change}
				disabled={disabled || loading}
			/>{/snippet}
	</Deferred>
</div>
{#if picker}<Deferred
		{lang}
		title={zh ? '从网盘选择' : 'Choose from Drive'}
		load={() => openView('drive/DrivePicker', () => import('../drive/DrivePicker.svelte'))}
		close={() => (picker = false)}
	>
		{#snippet children(dialog)}<dialog.default
				{lang}
				{session}
				images
				multiple={!replacing}
				onpick={insert}
				onclose={() => (picker = false)}
			/>{/snippet}
	</Deferred>{/if}
{#if files.length}<Deferred
		{lang}
		title={zh ? '上传文件' : 'Upload files'}
		load={() => openView('drive/Uploader', () => import('../drive/Uploader.svelte'))}
		close={() => (files = [])}
	>
		{#snippet children(dialog)}<dialog.default
				{session}
				{lang}
				{files}
				onclose={(items) => {
					files = []
					void insert(items)
				}}
			/>{/snippet}
	</Deferred>{/if}

<style>
	.tray {
		margin-bottom: 9px;
	}
	.tray input {
		position: absolute;
		opacity: 0;
		width: 1px;
		height: 1px;
	}
	.tray label:focus-within {
		outline: 2px solid var(--blue);
	}
	.metadata {
		padding: 10px;
		background: var(--paper);
		align-items: flex-end;
	}
	.metadata label {
		flex: 1 1 152px;
	}
	.cs-writing :global(.tiptap) {
		min-height: 320px;
		max-height: 58dvh;
		line-height: 1.75;
	}
	.cs-writing :global(.cs-photo) {
		text-align: center;
		margin: 15px auto;
		cursor: pointer;
	}
	.cs-writing :global(.cs-photo img) {
		max-width: 100%;
		height: auto;
		max-height: 45dvh;
		object-fit: contain;
	}
	.cs-writing :global(.cs-photo img:not([src])) {
		display: none;
	}
	.cs-writing :global(.cs-photo figcaption) {
		font-size: 0.85rem;
		color: var(--muted);
	}
	.cs-writing :global(.cs-photo.ProseMirror-selectednode) {
		outline: 2px solid var(--blue);
	}
	@container compass (max-width:490px) {
		.cs-writing :global(.tiptap) {
			min-height: 280px;
			max-height: none;
		}
	}
</style>
