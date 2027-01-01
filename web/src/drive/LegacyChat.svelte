<script lang="ts">
	import { onMount, tick } from 'svelte'
	import { ArrowLeft, ArrowUpRight, Download, Image, LockKeyhole } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import { rasterPreview } from '../core/animatedImage'
	import type { Navigation } from '../core/navigation.svelte'
	import { Failure, type Session } from '../core/session'
	import { localize } from '../i18n/messages.svelte'
	import Modal from './Modal.svelte'
	import Pager from './Pager.svelte'
	import { legacyChatBytes, legacyChatFiles, legacyChatLink, type LegacyPhoto } from './legacyChat'
	import { size } from './model'
	import { guard, saveDownload } from './service'

	let {
		session,
		nav,
		lang,
		title,
		close,
	}: {
		session: Session
		nav: Navigation
		lang: Lang
		title: string
		close: () => void
	} = $props()
	const pageSize = 24
	const chosen = $props.id()
	const lifetime = new AbortController()
	let signal = $derived(AbortSignal.any([lifetime.signal, session.signal]))
	let zh = $derived(lang === 'zh-CN')
	let content = $state.raw<Awaited<ReturnType<typeof legacyChatFiles>>>()
	let listError = $state(false)
	let page = $state(1)
	let pages = $derived(Math.max(1, Math.ceil((content?.files.length ?? 0) / pageSize)))
	let rows = $derived(content?.files.slice((page - 1) * pageSize, page * pageSize) ?? [])
	let selected = $state.raw<LegacyPhoto>()
	let href = $derived(selected && legacyChatLink(selected.conversation_id))
	let url = $state('')
	let task = $state<'preview' | 'download'>()
	let problem = $state<'unsupported' | 'unavailable' | 'preview' | 'download'>()
	let request: AbortController | undefined
	let first = $state<HTMLUListElement>()
	let opener: string | undefined
	let backButton = $state<HTMLButtonElement>()

	async function load() {
		listError = false
		try {
			const rows = await legacyChatFiles(session, signal)
			if (!signal.aborted) content = rows
		} catch {
			if (!signal.aborted) listError = true
		}
	}
	function release() {
		if (url) URL.revokeObjectURL(url)
		url = ''
	}
	function stop() {
		request?.abort()
		request = undefined
		task = undefined
		release()
	}
	onMount(() => {
		const end = () => {
			lifetime.abort()
			stop()
			selected = undefined
			content = undefined
		}
		const owner = session
		owner.signal.addEventListener('abort', end, { once: true })
		if (!signal.aborted) void load()
		return () => {
			owner.signal.removeEventListener('abort', end)
			end()
		}
	})
	async function media(item: LegacyPhoto, kind: NonNullable<typeof task>) {
		if (task || signal.aborted) return
		if (kind === 'preview' && !/^image\/(?:png|jpeg|gif|webp)$/i.test(item.mime)) {
			problem = 'unsupported'
			return
		}
		const running = new AbortController()
		const owner = session
		const operation = AbortSignal.any([running.signal, signal])
		const previous = problem
		request = running
		task = kind
		problem = undefined
		try {
			const bytes = await legacyChatBytes(owner, item, operation)
			if (kind === 'download') {
				await saveDownload(owner, bytes, item.name, operation)
				guard(owner, operation)
				problem = url ? undefined : previous
			} else {
				if (!rasterPreview(bytes) || bytes.type !== item.mime.toLowerCase())
					throw new TypeError('Invalid photo')
				guard(owner, operation)
				url = URL.createObjectURL(bytes)
			}
		} catch (error) {
			if (!operation.aborted) {
				if (error instanceof Failure && [401, 403, 404, 410].includes(error.status)) {
					release()
					problem = 'unavailable'
				} else problem = kind
			}
		} finally {
			if (request === running) {
				request = undefined
				task = undefined
			}
		}
	}
	async function show(item: LegacyPhoto) {
		opener = item.id
		selected = item
		problem = undefined
		void media(item, 'preview')
		await tick()
		if (selected === item && !signal.aborted) backButton?.focus({ preventScroll: true })
	}
	async function goBack() {
		stop()
		selected = undefined
		await tick()
		if (!signal.aborted && !selected && opener)
			first?.querySelector<HTMLButtonElement>(`[data-legacy-photo="${opener}"]`)?.focus()
	}
</script>

<Modal {title} {lang} {close} kicker="DRIVE / ARONA">
	{#if selected}
		<section class="legacy-preview" aria-labelledby={chosen}>
			<h3 id={chosen} dir="auto">{selected.name}</h3>
			{#if url}
				{#key url}
					{const src = $derived(url)}
					<img
						{src}
						alt={selected.name}
						decoding="async"
						onerror={() => {
							if (url !== src) return
							release()
							problem = 'preview'
						}}
					/>
				{/key}
			{/if}
			{#if task}
				<p role="status">
					{task === 'preview'
						? localize('drive.legacyChat.loadingImage', zh ? '正在读取图片…' : 'Loading image…')
						: localize('drive.legacyChat.downloadingImage', zh ? '正在下载图片…' : 'Downloading image…')}
				</p>
			{:else if problem === 'unavailable'}
				<p class="notice" role="status">
					{localize(
						'drive.legacyChat.imageUnavailable',
						zh ? '这张图片已不可用。' : 'This image is unavailable.',
					)}
				</p>
			{:else if problem === 'unsupported'}
				<p class="notice" role="status">
					{localize(
						'drive.legacyChat.unsupported',
						zh ? '此格式可下载查看。' : 'Download this image to view its format.',
					)}
				</p>
			{:else if problem}
				<p class="notice" role="alert">
					{problem === 'preview'
						? localize(
								'drive.legacyChat.previewError',
								zh ? '暂时无法预览图片。' : 'Could not preview this image.',
							)
						: localize(
								'drive.legacyChat.downloadError',
								zh ? '图片下载未完成，请重试。' : 'The download did not complete. Try again.',
							)}
				</p>
				{#if problem === 'preview'}
					<button class="action frame" onclick={() => selected && media(selected, 'preview')}>
						{localize('sharing.retry', zh ? '重试' : 'Retry')}
					</button>
				{/if}
			{/if}
		</section>
	{:else}
		<p class="notice">
			<LockKeyhole size={15} aria-hidden="true" />
			{localize(
				'drive.legacyChat.description',
				zh
					? '这些图片保存在原来的加密会话中。可以在这里查看或下载，在原会话中管理。'
					: 'These images are stored in their original encrypted conversations. View or download them here, and manage them in the original conversation.',
			)}
		</p>
		{#if listError}
			<p role="alert">
				{localize(
					'drive.legacyChat.listError',
					zh ? '暂时无法读取图片目录。' : 'Could not load these images.',
				)}
			</p>
			<button class="action frame" onclick={load}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
		{:else if !content}
			<p role="status">
				{localize('drive.legacyChat.loading', zh ? '正在读取早期聊天图片…' : 'Loading earlier chat images…')}
			</p>
		{:else}
			{#if content.unavailable}
				<p class="notice" role="status">
					{localize(
						'drive.legacyChat.unavailable',
						zh ? '暂时无法读取的图片：{count} 张。' : 'Images currently unavailable: {count}.',
					).replace('{count}', content.unavailable.toLocaleString(lang))}
				</p>
			{/if}
			{#if rows.length}
				<ul class="legacy-list" bind:this={first}>
					{#each rows as item (item.id)}
						<li>
							<button type="button" data-legacy-photo={item.id} onclick={() => show(item)}>
								<Image size={19} aria-hidden="true" />
								<bdi>{item.name}</bdi>
								<small class="digits">{size(item.size)}</small>
							</button>
						</li>
					{/each}
				</ul>
			{:else if !content.unavailable}
				<p>{localize('drive.legacyChat.empty', zh ? '没有早期聊天图片。' : 'No earlier chat images.')}</p>
			{/if}
		{/if}
	{/if}
	{#snippet footer()}
		{#if selected}
			<button type="button" class="action frame" onclick={goBack} bind:this={backButton}>
				<ArrowLeft size={16} class="flow-icon" />{localize(
					'drive.legacyChat.back',
					zh ? '返回图片列表' : 'Back to images',
				)}
			</button>
			{#if href}<a
					class="action frame"
					{href}
					onclick={(e) => {
						if (!href || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
						e.preventDefault()
						nav.go(href)
					}}
				>
					{localize('drive.legacyChat.openChat', zh ? '打开原会话' : 'Open original chat')}<ArrowUpRight
						size={15}
					/>
				</a>{/if}
			<button
				type="button"
				class="action solid"
				aria-disabled={!!task || problem === 'unavailable'}
				onclick={() => selected && problem !== 'unavailable' && media(selected, 'download')}
			>
				<Download size={16} />{localize('drive.legacyChat.downloadImage', zh ? '下载图片' : 'Download image')}
			</button>
		{:else if pages > 1}
			<Pager
				{zh}
				{page}
				{pages}
				go={(value) => {
					page = value
					first?.scrollIntoView({ block: 'start' })
				}}
			/>
		{/if}
	{/snippet}
</Modal>

<style>
	.legacy-list {
		display: grid;
		list-style: none;
		padding: 0;
		margin: 12px 0 0;
	}
	.legacy-list li + li {
		border-block-start: 1px solid var(--dim);
	}
	.legacy-list button {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 9px;
		width: 100%;
		min-height: 44px;
		padding: 6px;
		text-align: start;
	}
	.legacy-list button:hover {
		background: var(--dim);
	}
	.legacy-list bdi {
		overflow-wrap: anywhere;
	}
	.legacy-list small {
		white-space: nowrap;
		color: var(--muted);
	}
	.legacy-preview h3 {
		margin: 0 0 10px;
	}
	.legacy-preview img {
		display: block;
		max-width: 100%;
		max-height: 55dvh;
		object-fit: contain;
		margin-inline: auto;
	}
	button[aria-disabled='true'] {
		opacity: 0.6;
	}
	.notice + .notice {
		margin-top: 8px;
	}
</style>
