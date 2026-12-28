<script lang="ts">
	import { onDestroy } from 'svelte'
	import { ArrowUpFromLine, Check, X } from '@lucide/svelte'
	import { driveUpload, taskAttachmentsUpload } from '@sdk/sdk.gen'
	import type { TaskAttachment } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import { encode } from './image'
	import {
		entry,
		receipt,
		positive,
		size,
		imageInput,
		failure,
		explain,
		type Entry,
		type Reason,
	} from './model'
	import { guard, invalidateDrive } from './service'
	import Modal from './Modal.svelte'
	let {
		lang,
		session,
		files,
		taskId,
		nav,
		onattached,
		onclose,
	}: {
		lang: Lang
		session: Session
		files: File[]
		taskId?: number
		nav?: Navigation
		onattached?: (attachment: TaskAttachment) => void
		onclose: (items: Entry[]) => void
	} = $props()
	type Outcome = { item?: Entry; attachment?: TaskAttachment; error?: Reason | 'encoding' | 'stopped' }
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(
		taskId !== undefined
			? zh
				? '上传任务附件'
				: 'Upload task attachments'
			: zh
				? '上传到网盘'
				: 'Upload to Drive',
	)
	let stage = $state<'confirm' | 'active' | 'review'>('confirm')
	let preparing = $state(false),
		index = $state(0),
		sent = $state(0),
		total = $state<number>(),
		speed = $state(0)
	let percent = $derived(total ? Math.min(100, Math.floor((100 * sent) / total)) : 0)
	let webp = $state(false),
		longSide = $state(0),
		quality = $state(88)
	let images = $derived(files.filter(imageInput).length)
	let rows = $state<Outcome[]>([])
	let completed = $derived(rows.flatMap((r) => (r?.item ? [r.item] : [])))
	let unconfirmed = $derived(rows.some((r) => r?.error === 'unknown'))
	let locked = $derived(stage === 'active')
	const target = $derived({ session, taskId, files })
	$effect(() => {
		target
		return () => request?.abort()
	})
	let cancelled = $state(false)
	const lifetime = new AbortController()
	let request: AbortController
	onDestroy(() => lifetime.abort())
	$effect(() =>
		nav?.guard((leaving) => {
			if (!locked || lifetime.signal.aborted || session.signal.aborted) return true
			if (leaving) return false
			return window.confirm(
				zh
					? '上传仍在进行。离开后请先在网盘核对当前文件，再决定是否重试。确定离开？'
					: 'An upload is in progress. If you leave, check Drive for the current file before retrying. Leave?',
			)
		}),
	)
	function cancel() {
		cancelled = true
		request?.abort()
	}
	function close() {
		if (!locked) onclose(completed)
	}
	function leaving(e: BeforeUnloadEvent) {
		if (!nav && locked) {
			e.preventDefault()
			e.returnValue = true
		}
	}
	async function start(retry = false) {
		if (locked) return
		const origin = target
		const task = origin.taskId
		stage = 'active'
		cancelled = false
		request = new AbortController()
		const signal = AbortSignal.any([request.signal, lifetime.signal, session.signal])
		try {
			for (let i = 0; i < files.length; i++) {
				if (signal.aborted || target !== origin) break
				if (retry && (!rows[i]?.error || rows[i].error === 'unknown')) continue
				index = i
				preparing = true
				rows[i] = {}
				sent = 0
				total = undefined
				speed = 0
				const input = files[i]
				let output: File
				try {
					output = await encode(input, { webp, quality, longSide }, signal)
				} catch {
					rows[i] = { error: signal.aborted ? 'stopped' : 'encoding' }
					continue
				}
				if (signal.aborted || target !== origin) {
					rows[i] = { error: 'stopped' }
					break
				}
				preparing = false
				const begin = performance.now()
				try {
					const options = {
						client: session.client,
						signal,
						fetch: session.upload((n, t) => {
							if (signal.aborted || target !== origin) return
							sent = n
							total = t
							speed = (n * 1000) / Math.max(1, performance.now() - begin)
						}),
					}
					if (task !== undefined) {
						if (!positive(task)) throw new Error('Invalid attachment target')
						const { data } = await taskAttachmentsUpload({
							...options,
							path: { task },
							body: { files: [output] },
						})
						guard(session, signal)
						if (target !== origin) return
						const result = receipt(data, task)
						rows[i] = result
						if (result.attachment) onattached?.(result.attachment)
					} else {
						const { data } = await driveUpload({ ...options, body: { file: output } })
						guard(session, signal)
						if (target !== origin) return
						rows[i] = { item: entry(data) }
					}
				} catch (err) {
					rows[i] = { error: failure(err) }
				}
			}
			if (cancelled) for (let i = 0; i < files.length; i++) rows[i] ??= { error: 'stopped' }
		} finally {
			await invalidateDrive(origin.session)
			if (origin === target) stage = 'review'
		}
	}
</script>

<svelte:window onbeforeunload={leaving} />
<Modal
	{title}
	{lang}
	{locked}
	{close}
	kicker={'UPLOAD / ' + files.length + ' · ' + size(files.reduce((a, f) => a + f.size, 0))}
>
	{#if stage !== 'active' && images && (stage === 'confirm' || rows.some((r) => r.error && r.error !== 'unknown'))}
		<fieldset>
			<legend>{zh ? '图片处理' : 'Image processing'} · {images}</legend>
			<div class="radios">
				<label class="check">
					<input type="radio" bind:group={webp} value={false} />{zh ? '保留原图' : 'Original'}
				</label>
				<label class="check">
					<input type="radio" bind:group={webp} value={true} />{zh ? '转成 WebP' : 'Convert to WebP'}
				</label>
			</div>
			{#if webp}
				<div class="settings">
					<label class="field">
						{zh ? '最长边' : 'Longest side'}
						<select bind:value={longSide}>
							<option value={0}>{zh ? '保持尺寸' : 'Original size'}</option>
							{#each [3840, 2560, 1920, 1280, 720] as edge}<option value={edge}>{edge} px</option>{/each}
						</select>
					</label>
					<label class="field">
						{zh ? '质量' : 'Quality'} · {quality}%<input
							type="range"
							min="10"
							max="100"
							step="1"
							bind:value={quality}
						/>
					</label>
				</div>
				<p class="hint">
					{zh
						? 'JPEG、PNG、WebP 和 BMP 在本机压缩。动图可能只保留首帧，其他格式保持原样。'
						: 'JPEG, PNG, WebP and BMP are compressed locally. Animations may retain only the first frame. Other formats are unchanged.'}
				</p>
			{/if}
		</fieldset>
	{/if}
	{#if locked}
		<div class="progress">
			<strong role="status">
				{index + 1} / {files.length} · {preparing
					? zh
						? '正在处理文件…'
						: 'Preparing file…'
					: percent >= 100
						? zh
							? '等待服务器保存…'
							: 'Waiting for server…'
						: zh
							? '正在上传…'
							: 'Uploading…'}
			</strong>
			<p class="row-name" dir="auto">{files[index]?.name}</p>
			<progress max={total ?? 1} value={total ? sent : undefined}></progress>
			<p>{total ? percent + '% · ' : ''}{size(sent)}{total ? ' / ' + size(total) : ''} · {size(speed)}/s</p>
		</div>
	{:else if stage === 'review'}
		<p class="notice" role="status">
			{unconfirmed ? (zh ? '已确认上传' : 'Confirmed uploads') : zh ? '已上传' : 'Uploaded'}
			{rows.filter((r) => r?.item || r?.attachment).length} / {files.length}
			{#if cancelled}
				· {zh ? '已停止后续上传。' : 'Remaining uploads stopped.'}{/if}
		</p>
	{/if}
	<ul>
		{#each files as file, i}
			{const result = $derived(rows[i])}
			{const saved = $derived(result?.item?.file ?? result?.attachment?.file)}
			<li class={{ complete: !!saved, critical: !!result?.error }}>
				{#if saved}<Check size={16} />{:else if result?.error}<X size={16} />{/if}
				<span class="row-name" dir="auto">{saved?.name ?? file.name}</span>
				<small>{size(saved?.size ?? file.size)}</small>
				{#if result?.error}
					<div>
						{result.error === 'encoding'
							? zh
								? '图片转换失败，可选择原图重试。'
								: 'Conversion failed. Retry with original.'
							: result.error === 'stopped'
								? zh
									? '未上传'
									: 'Not uploaded'
								: explain(result.error, lang)}
					</div>
				{/if}
			</li>
		{/each}
	</ul>
	{#snippet footer()}
		{#if locked}
			<button class="action frame" disabled={cancelled} onclick={cancel}>
				{zh ? '停止上传' : 'Stop upload'}
			</button>
		{:else}
			<button class="action frame" onclick={close}>
				{stage === 'review' ? (zh ? '完成' : 'Done') : zh ? '取消' : 'Cancel'}
			</button>
			{#if stage === 'confirm'}
				<button class="action highlight" onclick={() => start()}>
					<ArrowUpFromLine size={17} />{zh ? '开始上传' : 'Start upload'}
				</button>
			{:else if rows.some((r) => r?.error && r.error !== 'unknown')}
				<button class="action solid" onclick={() => start(true)}>
					{zh ? '重试未上传的文件' : 'Retry files not uploaded'}
				</button>
			{/if}
		{/if}
	{/snippet}
</Modal>

<style>
	fieldset {
		margin: 0 0 16px;
		padding: 12px;
		border: 1px solid var(--line);
		min-width: 0;
	}
	legend {
		padding: 0 6px;
		font-weight: 650;
	}
	.radios,
	.settings {
		display: flex;
		align-items: center;
		gap: 6px 20px;
		flex-wrap: wrap;
	}
	.settings {
		margin: 8px 0;
	}
	.settings label {
		flex: 1 1 11rem;
	}
	input[type='range'] {
		padding: 0;
	}
	.progress {
		position: sticky;
		top: 0;
		background: var(--surface);
		padding-bottom: 8px;
		border-bottom: 1px solid var(--line);
	}
	.progress p {
		margin: 4px 0;
	}
	ul {
		list-style: none;
		padding: 0;
		margin: 6px 0 0;
	}
	li {
		display: flex;
		gap: 4px 8px;
		align-items: center;
		flex-wrap: wrap;
		padding: 9px 0;
	}
	.row-name {
		flex: 1;
	}
	.complete {
		color: var(--success);
	}
	li + li {
		border-top: 1px solid var(--dim);
	}
	li div {
		font-size: 0.813rem;
		flex-basis: 100%;
	}
</style>
