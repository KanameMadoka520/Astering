<script lang="ts">
	import { FileText, Download, RefreshCw, X, FileQuestion } from '@lucide/svelte'
	import { tick, untrack } from 'svelte'
	import type { ChatAttachment } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import { attachment, save } from './api'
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
		failed = $state(false),
		loading = $state(false)
	let holder = $state<HTMLElement>(),
		preview = $state<HTMLDialogElement>(),
		trigger = $state<HTMLButtonElement>()
	let blob: Blob | undefined
	let inFlight: Promise<Blob> | undefined
	let controller: AbortController | undefined
	function load() {
		if (blob) return Promise.resolve(blob)
		if (inFlight) return inFlight
		const request = new AbortController()
		controller = request
		loading = true
		failed = false
		inFlight = attachment(session, id, file, request.signal)
			.then((result) => {
				session.check()
				request.signal.throwIfAborted()
				blob = result
				if (isImage(file)) url = URL.createObjectURL(result)
				return result
			})
			.catch((error) => {
				if (!request.signal.aborted) failed = true
				throw error
			})
			.finally(() => {
				loading = false
				inFlight = undefined
			})
		return inFlight
	}
	async function download() {
		try {
			const result = await load()
			session.check()
			if (holder?.isConnected) save(result, file.name || 'attachment')
		} catch {
			/* inline status */
		}
	}
	async function retry(event: MouseEvent) {
		const from = event.currentTarget
		try {
			await load()
			await tick()
			if (document.activeElement === from || document.activeElement === document.body) trigger?.focus()
		} catch {
			/* inline status */
		}
	}
	$effect(() => {
		const root = holder
		let observer: IntersectionObserver | undefined
		if (root && !file.missing && isImage(file)) {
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
		}
	})
</script>

<div class="ar-file" bind:this={holder}>
	{#if file.missing}<FileQuestion size={20} />
	{:else if failed}
		<button class="icon-key" onclick={retry} aria-label={zh ? '重新加载附件' : 'Retry attachment'}>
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
					aria-label={zh ? '关闭' : 'Close'}
				>
					<X size={20} />
				</button>
			</div>
			<img src={url} alt={file.name ?? ''} />
		</dialog>
	{:else}<FileText size={19} />{/if}
	<span>
		<b title={file.name}>{file.name}</b><small>
			{file.missing
				? zh
					? '附件已丢失'
					: 'Attachment missing'
				: failed
					? zh
						? '加载失败'
						: 'Unavailable'
					: loading
						? zh
							? '正在读取…'
							: 'Loading…'
						: size(file.size)}
		</small>
	</span>
	{#if !file.missing}
		<button class="icon-key" aria-label={(zh ? '下载 ' : 'Download ') + file.name} onclick={download}>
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
