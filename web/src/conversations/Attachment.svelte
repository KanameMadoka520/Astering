<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { FileText, Download, RefreshCw, X, FileQuestion } from '@lucide/svelte'
	import { tick, untrack } from 'svelte'
	import type { ChatAttachment } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import { attachment, save } from './api'
	import { cameraHint, maxPhotoBytes } from '../core/cameraPhoto'
	import { savedCameraPreview } from '../core/photoPreview'
	import { size, isImage } from './format'
	let {
		session,
		id,
		file,
		zh,
		remove,
		busy = false,
	}: {
		session: Session
		id: string
		file: ChatAttachment
		zh: boolean
		remove?: () => void
		busy?: boolean
	} = $props()
	let url = $state(''),
		problem = $state<'temporary' | 'missing' | 'denied' | ''>(''),
		loading = $state(false)
	let holder = $state<HTMLElement>(),
		preview = $state<HTMLDialogElement>(),
		trigger = $state<HTMLButtonElement>(),
		retryButton = $state<HTMLButtonElement>(),
		downloadButton = $state<HTMLButtonElement>()
	let camera = $derived(cameraHint(file.mime, file.name) && (file.size ?? 0) <= maxPhotoBytes)
	let previewFailed = $state(false)
	let unavailable = $derived(file.missing || problem === 'missing' || problem === 'denied')
	let blob: Blob | undefined
	let inFlight: Promise<Blob> | undefined
	let controller: AbortController | undefined
	function load(show = true) {
		if (blob) return Promise.resolve(blob)
		if (inFlight) return inFlight
		const request = new AbortController()
		controller = request
		loading = true
		inFlight = attachment(session, id, file, request.signal)
			.then(async (result) => {
				session.check()
				request.signal.throwIfAborted()
				const focused = retryButton && document.activeElement === retryButton
				blob = result
				if (isImage(file)) url = URL.createObjectURL(result)
				else if (show && camera) {
					try {
						const image = await savedCameraPreview(session, result, file.name || 'photo', request.signal)
						request.signal.throwIfAborted()
						session.check()
						url = URL.createObjectURL(image)
					} catch {
						request.signal.throwIfAborted()
						session.check()
						previewFailed = true
					}
				}
				problem = ''
				if (focused) {
					await tick()
					const next = trigger ?? downloadButton
					if (!request.signal.aborted && document.activeElement === document.body) next?.focus()
				}
				return result
			})
			.catch((error) => {
				if (!request.signal.aborted && !session.signal.aborted) {
					if (error instanceof Failure && error.status === 404) problem = 'missing'
					else if (error instanceof Failure && [401, 403].includes(error.status)) problem = 'denied'
					else problem = 'temporary'
				}
				throw error
			})
			.finally(() => {
				loading = false
				inFlight = undefined
			})
		return inFlight
	}
	async function download() {
		if (loading || unavailable) return
		try {
			const result = await load(false)
			session.check()
			if (holder?.isConnected) save(result, file.name || 'attachment')
		} catch {
			/* inline status */
		}
	}
	function retry() {
		if (!loading) void load().catch(() => {})
	}
	$effect(() => {
		const root = holder
		let observer: IntersectionObserver | undefined
		if (root && !file.missing && (isImage(file) || camera)) {
			observer = new IntersectionObserver(([entry]) => {
				if (entry.isIntersecting) {
					observer?.disconnect()
					void load().catch(() => {})
				}
			})
			observer.observe(root)
		}
		return () => {
			observer?.disconnect()
			controller?.abort()
			untrack(() => {
				if (url) URL.revokeObjectURL(url)
			})
			blob = undefined
			previewFailed = false
			url = ''
		}
	})
</script>

<div class="ar-file" bind:this={holder}>
	{#if unavailable}<FileQuestion size={20} />
	{:else if problem === 'temporary'}
		<button
			class="icon-key"
			bind:this={retryButton}
			aria-disabled={loading}
			onclick={retry}
			aria-label={zh ? '重新加载附件' : 'Retry attachment'}
		>
			<RefreshCw size={17} />
		</button>
	{:else if url}
		<button
			class="ar-thumbnail"
			bind:this={trigger}
			onclick={() => preview?.showModal()}
			aria-label={zh ? '预览图片' : 'Preview image'}
		>
			<img src={url} alt={file.name ?? ''} decoding="async" />
		</button>
		<dialog class="ar-preview" bind:this={preview} aria-label={file.name}>
			<div class="ar-line">
				<strong>{file.name}</strong><button
					class="icon-key"
					onclick={() => preview?.close()}
					aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
				>
					<X size={20} />
				</button>
			</div>
			<img src={url} alt={file.name ?? ''} />
		</dialog>
	{:else}<FileText size={19} />{/if}
	<span>
		<b title={file.name}>{file.name}</b>
		{#if unavailable || (problem && !loading)}
			<small role="alert">
				{problem === 'denied'
					? zh
						? '没有权限读取附件'
						: 'Access denied'
					: unavailable
						? zh
							? '附件已丢失'
							: 'Attachment missing'
						: zh
							? '加载失败'
							: 'Could not load attachment'}
			</small>
		{:else if previewFailed}
			<small>{zh ? '无法预览，可下载原件。' : 'Preview unavailable. Download the original.'}</small>
		{:else if loading}
			<small role="status">{localize('misc.loading', zh ? '正在读取…' : 'Loading…')}</small>
		{:else}
			<small>
				{size(file.size)}{#if file.drive_file_id}
					· {zh ? '已存入网盘' : 'In Drive'}{/if}
			</small>
		{/if}
	</span>
	{#if !unavailable}
		<button
			class="icon-key"
			bind:this={downloadButton}
			aria-disabled={loading}
			aria-label={(zh ? '下载 ' : 'Download ') + file.name}
			onclick={download}
		>
			<Download size={16} />
		</button>
	{/if}
	{#if remove}
		<button
			class="icon-key"
			aria-label={(zh ? '移除草稿附件 ' : 'Remove unsent file ') + file.name}
			onclick={remove}
			disabled={busy}
		>
			<X size={17} />
		</button>
	{/if}
</div>
