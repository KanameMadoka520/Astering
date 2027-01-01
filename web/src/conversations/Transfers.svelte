<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy, untrack } from 'svelte'
	import { CircleCheck, CloudUpload, RotateCw, X } from '@lucide/svelte'
	import { isCameraPhoto, oversizedPhoto, cameraHint, photoLimitText } from '../core/cameraPhoto'
	import { possibleAnimation } from '../core/animatedImage'
	import { type Session, Failure } from '../core/session'
	import { invalidateDrive } from '../drive/service'
	import { asWebp, size } from './format'
	import { batch, convertible, progress, type Item } from './transfers'
	import { create, editDraft, refreshDraft } from './api'

	let {
		session,
		id,
		files,
		zh,
		finish,
		refresh,
		explain,
	}: {
		session: Session
		id: string
		files: File[]
		zh: boolean
		finish: (key: string) => void
		refresh: (key: string) => Promise<void> | undefined
		explain: (error: unknown) => string
	} = $props()
	let rows = $state<Item[]>(untrack(() => batch(files)))
	let key = untrack(() => id)
	let running = $state(false),
		compressed = $state<boolean>(),
		error = $state('')
	let pending = $derived(rows.filter((r) => ['ready', 'stopped', 'failed'].includes(r.phase)))
	let finished = $derived(rows.filter((r) => r.phase === 'done').length)
	let current: AbortController | undefined
	let leaving = false,
		halt = false
	const captions = $derived({
		ready: zh ? '待上传' : 'Ready',
		invalid: zh
			? '请选非空文件，图片最大 30 MiB，其他文件最大 32 MiB'
			: 'Select a non-empty file. Images up to 30 MiB, other files up to 32 MiB',
		preparing: zh ? '正在转换 WebP' : 'Converting to WebP',
		sending: zh ? '上传中' : 'Uploading',
		confirming: zh ? '服务器确认中' : 'Confirming',
		done: zh ? '已加入草稿' : 'Attached',
		stopped: zh ? '已取消' : 'Cancelled',
		failed: zh ? '上传失败' : 'Failed',
	})
	function stop() {
		halt = true
		current?.abort()
	}
	export function dismiss() {
		if (running) stop()
		else finish(key)
	}
	onDestroy(() => {
		leaving = true
		stop()
	})

	async function send(row: Item, compress: boolean) {
		const controller = new AbortController()
		current = controller
		const signal = AbortSignal.any([controller.signal, session.signal])
		const convert = compress && convertible(row.file)
		row.loaded = row.rate = 0
		row.issue = ''
		row.converted = undefined
		row.conversionFailed = false
		row.phase = convert ? 'preparing' : 'sending'
		try {
			if (await oversizedPhoto(row.file)) {
				row.phase = 'invalid'
				return
			}
			signal.throwIfAborted()
			const file = convert && !(await isCameraPhoto(row.file)) ? await asWebp(row.file) : row.file
			signal.throwIfAborted()
			if (file !== row.file) row.converted = file.name
			row.total = 0
			row.phase = 'sending'
			const start = performance.now()
			await editDraft(session, key, file, {
				signal,
				progress: (n, total) => {
					if (!signal.aborted) progress(row, performance.now() - start, n, total)
				},
			})
			signal.throwIfAborted()
			row.phase = 'done'
		} catch (e) {
			row.conversionFailed = row.phase === 'preparing'
			row.phase = signal.aborted ? 'stopped' : 'failed'
			if (!signal.aborted)
				row.issue = row.conversionFailed
					? zh
						? '图片转换失败，可改传原件。'
						: 'Conversion failed. Try the original.'
					: explain(e)
			if (e instanceof Failure && [401, 403, 404, 409, 429].includes(e.status)) halt = true
		} finally {
			current = undefined
		}
	}
	async function start(compress: boolean, single?: Item) {
		if (running || !pending.length || leaving || session.signal.aborted) return
		const selected = single ? [single] : pending.slice()
		running = true
		error = ''
		halt = false
		compressed ??= compress
		try {
			key ||= await create(session, '')
			for (const row of selected) {
				if (leaving || session.signal.aborted) break
				if (halt) row.phase = 'stopped'
				else await send(row, compress)
			}
		} catch (e) {
			error = explain(e)
		} finally {
			if (key && !session.signal.aborted) {
				await Promise.allSettled([
					refreshDraft(session, key),
					invalidateDrive(session),
					!leaving && refresh(key),
				])
			}
			running = false
		}
		if (!leaving && !session.signal.aborted && rows.every((r) => r.phase === 'done')) finish(key)
	}
</script>

<div class="batch-head">
	<CloudUpload size={19} />
	<strong>{finished}/{files.length} {zh ? '已加入草稿' : 'attached'}</strong>
	<span>{size(files.reduce((sum, f) => sum + f.size, 0))}</span>
</div>
<ol class="ar-queue">
	{#each rows as row, i (i)}
		<li data-stage={row.phase}>
			<div>
				<span class="filename">{row.converted || row.file.name}</span>
				<small class={row.phase === 'failed' || row.phase === 'invalid' ? 'warning' : ''}>
					{captions[row.phase]} · {size(row.file.size)}
					{#if row.phase === 'sending' || row.phase === 'confirming'}
						{#if row.total}
							· {Math.floor((row.loaded * 100) / row.total)}%{/if}
						{#if row.rate}
							· {size(row.rate)}/s{/if}
					{/if}
				</small>
				{#if row.issue}<small>{row.issue}</small>{/if}
				{#if row.phase === 'sending' || row.phase === 'confirming'}
					<progress aria-label={row.file.name} value={row.total ? row.loaded : undefined} max={row.total || 1}
					></progress>
				{/if}
			</div>
			{#if row.phase === 'done'}<CircleCheck size={18} />
			{:else if ['preparing', 'sending', 'confirming'].includes(row.phase)}
				<button
					class="icon-key"
					aria-label={(zh ? '取消上传 ' : 'Cancel upload ') + row.file.name}
					onclick={() => current?.abort()}
				>
					<X size={15} />
				</button>
			{:else if !running && (row.phase === 'stopped' || row.phase === 'failed')}
				<button class="action" onclick={() => start(!!compressed && !row.conversionFailed, row)}>
					{#if row.conversionFailed}{zh ? '传原件' : 'Original'}{:else}<RotateCw size={14} />{localize(
							'sharing.retry',
							zh ? '重试' : 'Retry',
						)}{/if}
				</button>
			{/if}
		</li>
	{/each}
</ol>
{#if error}<p role="alert">{error}</p>{/if}
<p>
	{localize(
		'aronaFiles.uploadNotice',
		zh
			? '文件保存在个人网盘。发送后，模型可查看受支持的图片。其他文件默认只提供名称、类型、大小和附件标识。'
			: 'Files stay in your personal Drive. After you send, the model can see supported images. Other files provide only their name, type, size and attachment ID by default.',
	)}
</p>
{#if pending.some(({ file }) => cameraHint(file.type, file.name) || !file.type || file.type === 'application/octet-stream')}
	<p>
		{photoLimitText(zh)}
		{zh
			? 'HEIC / HEIF 静态照片在本站转为 JPEG 后存入网盘和草稿。'
			: 'This site converts HEIC / HEIF still photos to JPEG for Drive and your draft.'}
	</p>
{/if}
{#if pending.some((row) => possibleAnimation(row.file))}
	<p>
		{localize(
			'imageUpload.animatedOriginals',
			zh
				? 'GIF、动画 PNG 和动画 WebP 将保留原件上传。'
				: 'GIFs and animated PNG and WebP files are uploaded as originals.',
		)}
	</p>
{/if}
{#if running}
	<button class="action" onclick={stop}>{zh ? '取消剩余上传' : 'Cancel remaining uploads'}</button>
{:else if compressed === undefined && pending.length}
	<button class="action solid" onclick={() => start(false)}>{zh ? '上传原件' : 'Upload originals'}</button>
	{#if pending.some((row) => convertible(row.file))}
		<button class="action" onclick={() => start(true)}>
			{localize(
				'imageUpload.chatCompressStill',
				zh ? '将静态 PNG、JPEG 和 BMP 转为 WebP 后上传' : 'Convert still PNG, JPEG and BMP to WebP',
			)}
		</button>
	{/if}
{:else}
	{#if pending.length > 1 || pending[0]?.phase === 'ready'}
		<button class="action" onclick={() => start(!!compressed)}>
			{zh ? '重试未完成项' : 'Retry unfinished'} · {pending.length}
		</button>
	{/if}
	<button class="action solid" onclick={dismiss}>{zh ? '返回草稿' : 'Back to draft'}</button>
{/if}

<style>
	.batch-head,
	li {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px;
	}
	.batch-head {
		font: 600 0.85rem var(--display);
	}
	.batch-head span {
		margin-inline-start: auto;
	}
	ol {
		flex: 1 1 auto;
		min-height: min(65px, 20dvh);
		max-height: 40dvh;
		overflow: auto;
		overscroll-behavior: contain;
		list-style: none;
		padding: 0;
		margin: 0;
		background: var(--paper);
	}
	li + li {
		border-block-start: 1px solid var(--line);
	}
	li > div {
		display: grid;
		min-width: 0;
		gap: 4px;
		flex: 1;
	}
	.filename {
		font-size: 0.875rem;
		overflow-wrap: anywhere;
		line-height: 1.45;
	}
	li small {
		font-size: 0.78rem;
		line-height: 1.35;
	}
	li small.warning {
		color: var(--danger);
	}
	progress {
		height: 4px;
		width: 100%;
		accent-color: var(--ink);
	}
</style>
