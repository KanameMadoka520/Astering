<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy } from 'svelte'
	import { Download, Image, EyeOff } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import { savedCameraPreview } from '../core/photoPreview'
	import { downloadBlob } from '../drive/service'
	import type { Scope } from './model'
	import { file, errorText } from './service'
	let {
		zh,
		session,
		scope,
		id,
		name,
		image,
	}: { zh: boolean; session: Session; scope: Scope; id: number; name: string; image: boolean } = $props()
	let src = $state(''),
		error = $state(''),
		busy = $state(false)
	let loaded: Blob | undefined
	const controller = new AbortController()
	function reset() {
		if (src) URL.revokeObjectURL(src)
		loaded = undefined
		src = ''
	}
	onDestroy(() => {
		controller.abort()
		reset()
	})
	async function request(preview: boolean) {
		if (busy) return
		if (preview && src) {
			reset()
			return
		}
		busy = true
		error = ''
		try {
			const blob = loaded ?? (await file(session, scope, id, controller.signal))
			if (controller.signal.aborted) return
			if (!preview) downloadBlob(session, blob, name)
			else if (/^image\/(?:png|jpeg|gif|webp|avif|bmp)(?:;|$)/i.test(blob.type)) {
				loaded = blob
				src = URL.createObjectURL(blob)
			} else {
				loaded = blob
				const photo = await savedCameraPreview(session, blob, name, controller.signal).catch(() => undefined)
				if (controller.signal.aborted || session.signal.aborted) return
				if (photo) src = URL.createObjectURL(photo)
				else error = zh ? '该文件不支持预览，可以下载。' : 'Preview unavailable. Download the file instead.'
			}
		} catch (e) {
			if (!controller.signal.aborted) error = errorText(e, zh)
		} finally {
			busy = false
		}
	}
	function failed() {
		reset()
		error = zh ? '未能解码这张图片。' : 'Could not decode this image.'
	}
</script>

<div class="attachment">
	<strong class="row-name">{name}</strong>
	<div>
		{#if image}<button class="action frame" disabled={busy} onclick={() => request(true)}>
				{#if src}<EyeOff size={16} />{zh ? '收起' : 'Hide'}{:else}<Image size={16} />{zh
						? '预览图片'
						: 'Preview image'}{/if}
			</button>{/if}
		<button class="action frame" disabled={busy} onclick={() => request(false)}>
			<Download size={16} />{localize('misc.download', zh ? '下载' : 'Download')}
		</button>
	</div>
	{#if busy}<p role="status">{zh ? '正在读取历史文件…' : 'Loading saved file…'}</p>{/if}
	{#if error}<p role="alert" class="critical">{error}</p>{/if}
	{#if src}<img {src} alt={name} onerror={failed} />{/if}
</div>

<style>
	.attachment {
		display: grid;
		gap: 8px;
		grid-template-columns: minmax(0, 1fr);
		padding-block: 10px;
	}
	.attachment div {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}
	img {
		max-width: 100%;
		max-height: 58dvh;
		object-fit: contain;
	}
</style>
