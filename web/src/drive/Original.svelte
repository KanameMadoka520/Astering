<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, tick } from 'svelte'
	import { Download, Minimize2, X, ZoomIn } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import { rasterPreview } from '../core/animatedImage'
	import { original, preview, download, saveDownload, guard } from './service'
	import { size, type Entry } from './model'
	import { imageBytes, focusOffset } from './original'

	let {
		item,
		session,
		zh,
		close,
		camera,
	}: { camera: boolean; item: Entry; session: Session; zh: boolean; close: () => void } = $props()
	let dialog: HTMLDialogElement
	let pan: HTMLDivElement
	let src = $state('')
	let failed = $state(false)
	let width = $state(0),
		height = $state(0)
	let zoomed = $state(false)
	let file = $state.raw<Blob>()
	let downloading = $state(false),
		downloadFailed = $state(false)
	const lifetime = new AbortController()
	let zoomLabel = $derived(zoomed ? (zh ? '适应窗口' : 'Fit') : zh ? '原始尺寸' : 'Actual size')

	function release() {
		if (src) URL.revokeObjectURL(src)
		src = ''
		file = undefined
		width = height = 0
		zoomed = false
	}
	function reject() {
		release()
		failed = true
	}
	async function load() {
		failed = false
		const signal = AbortSignal.any([lifetime.signal, session.signal])
		try {
			if (camera) {
				// HEIC originals stay in Drive. Enlarge the authorized preview and
				// only fetch the original when the user explicitly downloads it.
				const photo = await preview(session, item.file_id, signal, 'xl')
				guard(session, signal)
				if (!rasterPreview(photo)) throw new TypeError()
				src = URL.createObjectURL(photo)
				return
			}
			const bytes = await original(session, item, signal)
			guard(session, signal)
			const image = await imageBytes(bytes, item)
			guard(session, signal)
			file = image
			src = URL.createObjectURL(image)
		} catch {
			if (!signal.aborted) reject()
		}
	}
	async function save() {
		if ((!camera && !file) || downloading) return
		downloading = true
		downloadFailed = false
		const signal = AbortSignal.any([lifetime.signal, session.signal])
		try {
			if (file) await saveDownload(session, file, item.file.name, signal)
			else await download(session, item, signal)
		} catch {
			if (!signal.aborted) downloadFailed = true
		} finally {
			downloading = false
		}
	}
	onMount(() => {
		dialog.showModal()
		session.signal.addEventListener('abort', release, { once: true })
		void load()
		return () => {
			lifetime.abort()
			session.signal.removeEventListener('abort', release)
			release()
			dialog.close()
		}
	})
	async function toggle(event?: MouseEvent) {
		if (!width || !height) return
		if (zoomed) {
			zoomed = false
			return
		}
		const box = pan.getBoundingClientRect()
		const scale = Math.min(box.width / width, box.height / height)
		const x = event?.detail ? event.clientX - box.left : box.width / 2
		const y = event?.detail ? event.clientY - box.top : box.height / 2
		zoomed = true
		await tick()
		if (!lifetime.signal.aborted)
			pan.scrollTo(
				focusOffset(x, box.width, width * scale, width),
				focusOffset(y, box.height, height * scale, height),
			)
	}
</script>

<dialog
	class="original drive-ui"
	bind:this={dialog}
	aria-label={camera ? (zh ? '查看预览' : 'View preview') : zh ? '查看原图' : 'View original'}
	oncancel={(e) => {
		e.preventDefault()
		close()
	}}
>
	<header>
		<button
			class="icon-key"
			aria-label={camera ? (zh ? '关闭预览' : 'Close preview') : zh ? '关闭原图' : 'Close original'}
			onclick={close}
		>
			<X size={21} />
		</button>
		<bdi title={item.file.name}>{item.file.name}</bdi>
		<button
			class="icon-key"
			disabled={downloading || (!camera && (!file || !width))}
			aria-label={zh ? '下载文件' : 'Download'}
			onclick={save}
		>
			<Download size={19} />
		</button>
	</header>
	<div class="pan" bind:this={pan}>
		{#if src}
			<button
				class={['picture', { zoomed }]}
				aria-label={zoomLabel}
				aria-pressed={zoomed}
				style:width={zoomed ? 'max(100%, ' + width + 'px)' : undefined}
				style:height={zoomed ? 'max(100%, ' + height + 'px)' : undefined}
				onclick={toggle}
			>
				<img
					{src}
					alt={item.file.name}
					draggable="false"
					onload={(e) => {
						if (!(e.currentTarget instanceof HTMLImageElement)) return
						width = e.currentTarget.naturalWidth
						height = e.currentTarget.naturalHeight
					}}
					onerror={reject}
				/>
			</button>
		{:else if failed}
			<div class="state">
				<p role="alert">
					{camera
						? zh
							? '暂时无法预览，可以下载原件。'
							: 'Preview unavailable. Download the original.'
						: zh
							? '暂时无法显示原图。可以重试，或返回详情下载文件。'
							: 'Could not show the original. Retry or download it from Details.'}
				</p>
				<button class="action frame" onclick={load}>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			</div>
		{:else}
			<div class="state" role="status">
				{camera ? (zh ? '正在读取预览…' : 'Loading preview…') : zh ? '正在读取原图…' : 'Loading original…'}
			</div>
		{/if}
	</div>
	<footer>
		<span>
			{#if downloadFailed}<span role="alert">{zh ? '下载失败，请重试。' : 'Download failed. Retry.'}</span>
			{:else}
				{#if camera}{zh ? '预览' : 'Preview'}
				{/if}
				{#if width}{width} × {height} ·
				{/if}
				{#if camera}{zh ? '原件' : 'Original'}
				{/if}{size(item.file.size)}
			{/if}
		</span>
		<button class="action" onclick={() => toggle()} disabled={!width} aria-pressed={zoomed}>
			{#if zoomed}<Minimize2 size={16} />{:else}<ZoomIn size={17} />{/if}{zoomLabel}
		</button>
	</footer>
</dialog>

<style>
	dialog {
		background: #101318;
		color: #f6f7fa;
		border: 0;
		width: 100vw;
		max-width: 100%;
		height: 100dvh;
		max-height: 100dvh;
		margin: auto;
		padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom)
			env(safe-area-inset-left);
	}
	dialog[open] {
		display: grid;
		grid-template-rows: auto minmax(0, 1fr) auto;
		grid-template-columns: minmax(0, 1fr);
	}
	dialog::backdrop {
		background: #101318;
	}
	header,
	footer {
		display: flex;
		align-items: center;
		gap: 8px;
		justify-content: space-between;
		padding: 6px clamp(8px, 2.4vw, 28px);
		background: #1b2028;
	}
	header bdi {
		flex: 1;
		min-width: 0;
		font-weight: 650;
		line-height: 1.4;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-align: center;
	}
	.icon-key,
	.action {
		min-height: 44px;
		min-width: 44px;
		flex-shrink: 0;
	}
	.icon-key:hover,
	.action:hover,
	.action[aria-pressed='true'] {
		background: #ffffff1a;
	}
	footer span {
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
		color: #d4d8e0;
	}
	.pan {
		overflow: auto;
		overscroll-behavior: contain;
	}
	.picture {
		display: grid;
		place-items: center;
		width: 100%;
		height: 100%;
		cursor: zoom-in;
		touch-action: manipulation;
		outline-offset: -3px;
	}
	img {
		width: 100%;
		height: 100%;
		min-width: 0;
		min-height: 0;
		object-fit: contain;
		user-select: none;
		-webkit-touch-callout: none;
	}
	.zoomed {
		cursor: zoom-out;
	}
	.zoomed img {
		width: auto;
		height: auto;
		max-width: none;
		max-height: none;
	}
	.state {
		min-height: 100%;
		display: flex;
		flex-direction: column;
		justify-content: center;
		align-items: center;
		gap: 10px;
		padding: 22px;
		text-align: center;
	}
	.state p {
		max-width: 28em;
		line-height: 1.5;
	}
</style>
