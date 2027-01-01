<script lang="ts">
	import { cameraAccept, cameraCandidate } from '../core/cameraPhoto'
	import Deferred from '../shell/Deferred.svelte'
	import { openView } from '../core/viewLoader'
	import { Failure } from '../core/session'
	import { untrack, onDestroy } from 'svelte'
	import { SvelteMap } from 'svelte/reactivity'
	import { ImagePlus, FolderOpen, Trash2, RefreshCw, Check } from '@lucide/svelte'
	import type { Editor as Tiptap } from '@tiptap/core'
	import type { DriveFile } from '@sdk/types.gen'
	import { NodeSelection } from '@tiptap/pm/state'
	import { imageExtension, picture, type PhotoFailure } from './photos'
	import { readImage, dimensions } from './media'
	import { spaceQuery } from './api'
	import { can, id, type Context } from './model'
	import {
		COMPASS_IMAGE_LIMITS,
		isCompassImageType,
		clipCompassImageText,
		type CompassImageRef,
	} from './images'
	import { isBitmap } from '../drive/image'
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
	type Replacement = {
		editor: Tiptap
		node: NodeSelection['node']
		position: number
		session: Context['session']
		space: number
	}
	let replacing = $state.raw<Replacement>()
	let localInput = $state<HTMLInputElement>()
	let pendingLocal: Replacement | undefined
	let error = $state('')
	type FailedPhoto = Omit<PhotoFailure, 'reason'> & { missing: boolean }
	const failedPhotos = new SvelteMap<HTMLElement, FailedPhoto>()
	const isMissing = (reason: unknown) => reason instanceof Failure && reason.status === 404
	let hasMissing = $derived([...failedPhotos.values()].some((photo) => photo.missing))
	const formats = 'image/jpeg,image/png,image/apng,image/webp,image/gif,image/bmp,' + cameraAccept
	const localImage = (file: File) => isBitmap(file) || isCompassImageType(file.type) || cameraCandidate(file)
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
	function selectedImage(): Replacement | undefined {
		if (disabled || working || !editor || editor.isDestroyed || session.signal.aborted) return
		const selection = editor.state.selection
		if (!(selection instanceof NodeSelection) || selection.node.type.name !== picture) return
		return { editor, node: selection.node, position: selection.from, session, space }
	}
	function matchesReplacement(target: Replacement) {
		return (
			!life.signal.aborted &&
			!target.session.signal.aborted &&
			target.session === session &&
			target.space === space &&
			target.editor === editor &&
			!target.editor.isDestroyed &&
			target.position < target.editor.state.doc.content.size &&
			target.editor.state.doc.nodeAt(target.position) === target.node
		)
	}
	function targetChanged() {
		error = zh
			? '原图片位置已变化。请重新选择要替换的图片。'
			: 'The original image moved. Select it again to replace it.'
	}
	function choose(items: File[], pos?: number) {
		if (working || disabled || !editor) return
		const filtered = items.filter(localImage)
		error =
			filtered.length === items.length ? '' : zh ? '已跳过不支持的图片格式。' : 'Unsupported images skipped.'
		if (filtered.length) {
			files = filtered.slice(0, 100)
			anchor = pos ?? editor.state.selection.from
			replacing = undefined
		}
	}
	function chooseReplacement() {
		pendingLocal = selectedImage()
		if (pendingLocal) localInput?.click()
	}
	function acceptReplacement(input: HTMLInputElement) {
		const target = pendingLocal
		const file = input.files?.[0]
		input.value = ''
		pendingLocal = undefined
		if (!target || !file || life.signal.aborted || session.signal.aborted || target.session !== session)
			return
		if (!matchesReplacement(target) || disabled || working) return targetChanged()
		if (!localImage(file)) {
			error = zh
				? '请选择 JPEG、PNG、WebP、GIF、BMP 或 HEIC / HEIF 图片。'
				: 'Choose a JPEG, PNG, WebP, GIF, BMP or HEIC / HEIF image.'
			return
		}
		error = ''
		replacing = target
		files = [file]
	}
	function drive(replace = false) {
		if (working || disabled || !editor) return
		replacing = replace ? selectedImage() : undefined
		if (replace && !replacing) return
		anchor = editor.state.selection.from
		picker = true
		error = ''
	}
	function closePicker() {
		picker = false
		replacing = undefined
		anchor = undefined
	}
	function closeUpload(items: DriveFile[] = []) {
		files = []
		if (items.length) void insert(items)
		else {
			replacing = undefined
			anchor = undefined
		}
	}
	async function insert(items: DriveFile[]) {
		const e = editor
		const before = replacing
		const at = before?.position ?? anchor
		const account = session
		const sid = space
		const signal = AbortSignal.any([life.signal, account.signal])
		const current = () => !signal.aborted && account === session && sid === space && e === editor
		if (!items.length || loading || disabled || !e || !current() || at === undefined) return
		loading = true
		try {
			if (before && !matchesReplacement(before)) return targetChanged()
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
				const data = await readImage(account, sid, file, signal)
				const shape = await dimensions(data, signal)
				if (!current()) return
				existing.add(file)
				images.push({ fileId: file, alt: '', title: '', ...shape })
				if (before) break
			}
			if (!images.length || !current() || e.isDestroyed || disabled) return
			if (before) {
				if (!matchesReplacement(before)) return targetChanged()
				const { fileId, width, height } = images[0]
				e.view.dispatch(
					e.state.tr.setNodeMarkup(at, undefined, { ...before.node.attrs, fileId, width, height }),
				)
				return
			}
			if (
				!e.commands.insertContentAt(
					at,
					images.map((attrs) => ({ type: picture, attrs })),
					{ updateSelection: false },
				)
			)
				throw new Error('Cannot insert')
		} catch {
			if (current())
				error = before
					? zh
						? '无法替换图片。请核对文件格式和访问权限后重试。'
						: 'Could not replace the image. Check the file format and access, then try again.'
					: zh
						? '没有插入图片。请检查文件权限和格式后重试。'
						: 'Could not insert. Check file access and format.'
		} finally {
			loading = false
			replacing = undefined
			anchor = undefined
		}
	}
	function retryPhotos() {
		error = ''
		for (const { retry } of [...failedPhotos.values()]) retry()
	}
	async function removeUnavailable() {
		const e = editor
		if (!e || disabled || working) return
		const account = session
		const sid = space
		const signal = AbortSignal.any([life.signal, account.signal])
		const doc = e.state.doc
		const current = () => !signal.aborted && account === session && sid === space && e === editor
		const positions = new Map<number, number[]>()
		const failures = new Map<number, [HTMLElement, FailedPhoto][]>()
		for (const [view, photo] of failedPhotos) {
			if (!photo.missing) continue
			const prior = failures.get(photo.file)
			if (prior) prior.push([view, photo])
			else failures.set(photo.file, [[view, photo]])
		}
		doc.descendants((node, pos) => {
			const file = node.attrs.fileId
			if (node.type.name !== picture || !failures.has(file)) return
			const matches = positions.get(file)
			if (matches) matches.push(pos)
			else positions.set(file, [pos])
		})
		loading = true
		error = ''
		try {
			// Check each original once. readImage shares the four transfer slots with the other Compass views.
			const confirmed = await Promise.all(
				Array.from(positions, async ([file, matches]) => {
					const failed = failures.get(file) ?? []
					try {
						const verified = await readImage(account, sid, file, signal)
						if (current()) {
							for (const [view, photo] of failed) if (failedPhotos.get(view) === photo) photo.retry(verified)
						}
					} catch (reason) {
						// A second reference may have loaded successfully or may still be loading.
						if (isMissing(reason) && matches.length === failed.length) return { matches, failed }
					}
				}),
			)
			if (!current()) return
			if (!confirmed.some(Boolean)) {
				if (failedPhotos.size) throw new Error('No confirmed removals')
				return
			}
			// The image endpoint also returns 404 when access to the space was revoked.
			const scope = spaceQuery(account, sid)
			const access = await account.cache.fetchQuery({
				...scope,
				staleTime: 0,
				retry: false,
				queryFn: ({ signal: query }) => scope.queryFn({ signal: AbortSignal.any([signal, query]) }),
			})
			if (!can(access.max_permission).write) throw new Error('Permission changed')
			if (!current() || e.isDestroyed || disabled) return
			if (e.state.doc !== doc) throw new Error('Draft changed')
			const gone = confirmed
				.flatMap((result) =>
					result?.failed.every(([view, photo]) => failedPhotos.get(view) === photo) ? result.matches : [],
				)
				.sort((a, b) => b - a)
			if (!gone.length) return
			const tr = e.state.tr
			for (const pos of gone) tr.delete(pos, pos + doc.nodeAt(pos)!.nodeSize)
			e.view.dispatch(tr)
		} catch {
			if (current()) error = zh ? '无法核实图片状态。请重试。' : 'Could not verify the images. Try again.'
		} finally {
			loading = false
		}
	}
	const extension = untrack(() => ({
		extensions: [
			imageExtension(
				session,
				space,
				zh ? ['图片加载中', '图片不可用'] : ['Loading image', 'Image unavailable'],
				choose,
				(view, failure) => {
					if (failure) {
						const { file, reason, retry } = failure
						failedPhotos.set(view, { file, retry, missing: isMissing(reason) })
					} else failedPhotos.delete(view)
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
				accept={formats}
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
		{#if failedPhotos.size}<button class="action" disabled={disabled || working} onclick={retryPhotos}>
				{zh ? '重试图片预览' : 'Retry image previews'}
			</button>{/if}
		{#if hasMissing}<button class="action" disabled={disabled || working} onclick={removeUnavailable}>
				{zh ? '移除不可用图片' : 'Remove unavailable images'}
			</button>{/if}
	</div>
	{#if error}<p class="issue" role="alert">{error}</p>{/if}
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
				<RefreshCw size={15} />{zh ? '从网盘替换' : 'Replace from Drive'}
			</button>
			<button class="action" disabled={disabled || working} onclick={chooseReplacement}>
				<ImagePlus size={15} />{zh ? '从本机替换' : 'Replace from device'}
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
<input
	type="file"
	hidden
	accept={formats}
	bind:this={localInput}
	onchange={(event) => acceptReplacement(event.currentTarget)}
	oncancel={() => (pendingLocal = undefined)}
/>
{#if picker}<Deferred
		{lang}
		title={zh ? '从网盘选择' : 'Choose from Drive'}
		load={() => openView('drive/DrivePicker', () => import('../drive/DrivePicker.svelte'))}
		close={closePicker}
	>
		{#snippet children(dialog)}<dialog.default
				{lang}
				{session}
				images
				multiple={!replacing}
				onpick={insert}
				onclose={closePicker}
			/>{/snippet}
	</Deferred>{/if}
{#if files.length}<Deferred
		{lang}
		title={zh ? '上传文件' : 'Upload files'}
		load={() => openView('drive/Uploader', () => import('../drive/Uploader.svelte'))}
		close={() => closeUpload()}
	>
		{#snippet children(dialog)}<dialog.default
				{session}
				{lang}
				{files}
				imagesOnly
				destination="compass"
				bmpPixelLimit={COMPASS_IMAGE_LIMITS.pixels}
				onclose={closeUpload}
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
