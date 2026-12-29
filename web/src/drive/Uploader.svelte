<script module lang="ts">
	import type { Session } from '../core/session'

	type PendingUpload = { name: string; size: number; digest?: string; id: number }
	const unconfirmedTasks = new WeakMap<Session, Map<number, PendingUpload[]>>()
	let nextUpload = 0

	async function uploadIdentity(file: File): Promise<PendingUpload> {
		const identity: PendingUpload = { name: file.name, size: file.size, id: ++nextUpload }
		// Avoid an additional large allocation just to show a recovery prompt.
		if (!globalThis.crypto?.subtle || file.size > 32 * 1024 * 1024) return identity
		try {
			const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
			identity.digest = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
				'',
			)
		} catch {
			// A browser without a readable blob can still offer a name and size check.
		}
		return identity
	}

	const sameSizeAndName = (a: PendingUpload, b: { name: string; size: number }) =>
		a.name === b.name && a.size === b.size

	function rememberTaskUpload(session: Session, task: number, entry: PendingUpload) {
		if (session.signal.aborted) return
		let tasks = unconfirmedTasks.get(session)
		if (!tasks) unconfirmedTasks.set(session, (tasks = new Map()))
		const entries = tasks.get(task) ?? []
		if (!entries.some((candidate) => candidate.id === entry.id)) tasks.set(task, [...entries, entry])
	}

	function finishTaskUpload(session: Session, task: number, entry: PendingUpload) {
		const tasks = unconfirmedTasks.get(session)
		const remaining = tasks?.get(task)?.filter((candidate) => candidate.id !== entry.id)
		if (remaining?.length) tasks?.set(task, remaining)
		else tasks?.delete(task)
	}
</script>

<script lang="ts">
	import { onDestroy } from 'svelte'
	import { ArrowUpFromLine, Check, X } from '@lucide/svelte'
	import { driveUpload, taskAttachmentsUpload, tasksRead } from '@sdk/sdk.gen'
	import type { TaskAttachment } from '@sdk/types.gen'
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
	type Outcome = {
		item?: Entry
		attachment?: TaskAttachment
		error?: Reason | 'encoding' | 'stopped'
		uncertain?: PendingUpload
		previous?: boolean
		average?: number
	}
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
	let taskReview = $derived(rows.some((r) => r?.uncertain))
	let attachments = $state.raw<TaskAttachment[]>()
	let checking = $state(false)
	let checkError = $state('')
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
		if (!locked && !checking) onclose(completed)
	}
	function leaving(e: BeforeUnloadEvent) {
		if (!nav && locked) {
			e.preventDefault()
			e.returnValue = true
		}
	}
	async function checkTaskUploads() {
		if (taskId === undefined || !taskReview || checking || locked) return
		const origin = target
		const signal = AbortSignal.any([lifetime.signal, origin.session.signal])
		checking = true
		checkError = ''
		attachments = undefined
		try {
			const { data } = await tasksRead({ client: origin.session.client, path: { task: taskId }, signal })
			guard(origin.session, signal)
			if (origin !== target) return
			if (data.id !== taskId) throw Error('Wrong task')
			attachments = data.attachments ?? []
		} catch (error) {
			if (origin === target && !signal.aborted) checkError = explain(failure(error, false), lang)
		} finally {
			checking = false
		}
	}
	function matchedAttachments(entry: PendingUpload) {
		return (
			attachments?.filter(
				(item) =>
					item.file &&
					sameSizeAndName(entry, {
						name: item.file.name ?? '',
						size: item.file.size ?? -1,
					}),
			) ?? []
		)
	}
	async function start(retry = false, repeat?: number) {
		if (locked || checking || (repeat !== undefined && !attachments)) return
		const origin = target
		const task = origin.taskId
		stage = 'active'
		cancelled = false
		attachments = undefined
		checkError = ''
		request = new AbortController()
		const signal = AbortSignal.any([request.signal, lifetime.signal, session.signal])
		try {
			for (let i = 0; i < files.length; i++) {
				if (signal.aborted || target !== origin) break
				if (repeat !== undefined && (i !== repeat || !rows[i]?.uncertain)) continue
				if (retry && (!rows[i]?.error || rows[i].error === 'unknown')) continue
				const reviewed = repeat === i ? rows[i].uncertain : undefined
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
				if (task !== undefined) {
					const candidates =
						unconfirmedTasks
							.get(origin.session)
							?.get(task)
							?.filter((entry) => sameSizeAndName(entry, output)) ?? []
					const identity = candidates.length ? await uploadIdentity(output) : undefined
					if (signal.aborted || target !== origin) {
						rows[i] = { error: 'stopped' }
						break
					}
					const earlier = candidates.find(
						(entry) => !entry.digest || !identity?.digest || entry.digest === identity.digest,
					)
					if (earlier && earlier.id !== reviewed?.id) {
						rows[i] = { error: 'unknown', uncertain: earlier, previous: true }
						continue
					}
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
						if (result.attachment) {
							if (reviewed) finishTaskUpload(origin.session, task, reviewed)
							if (speed > 0) rows[i].average = speed
							onattached?.(result.attachment)
						}
					} else {
						const { data } = await driveUpload({ ...options, body: { file: output } })
						guard(session, signal)
						if (target !== origin) return
						rows[i] = { item: entry(data) }
					}
				} catch (err) {
					rows[i] = { error: failure(err) }
				}
				if (task !== undefined && rows[i].error === 'unknown' && !origin.session.signal.aborted) {
					const entry = reviewed ?? (await uploadIdentity(output))
					rememberTaskUpload(origin.session, task, entry)
					if (origin === target) rows[i].uncertain = entry
				}
			}
			if (cancelled) for (let i = 0; i < files.length; i++) rows[i] ??= { error: 'stopped' }
		} finally {
			if (origin === target && !lifetime.signal.aborted && !origin.session.signal.aborted) stage = 'review'
			// A directory refresh can outlast the upload, especially after stopping it.
			// The receipt and the option to leave are available while that read finishes.
			void invalidateDrive(origin.session).catch(() => undefined)
		}
	}
</script>

<svelte:window onbeforeunload={leaving} />
<Modal
	{title}
	{lang}
	locked={locked || checking}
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
	{#if stage === 'review' && taskReview}
		<button class="action" disabled={checking} onclick={checkTaskUploads}>
			{checking
				? zh
					? '正在核对任务附件…'
					: 'Checking task attachments…'
				: zh
					? '核对任务附件'
					: 'Check task attachments'}
		</button>
		{#if checkError}<p role="alert">{checkError}</p>{/if}
	{/if}
	<ul>
		{#each files as file, i}
			{const result = $derived(rows[i])}
			{const saved = $derived(result?.item?.file ?? result?.attachment?.file)}
			<li class={{ complete: !!saved, critical: !!result?.error }}>
				{#if saved}<Check size={16} />{:else if result?.error}<X size={16} />{/if}
				<span class="row-name" dir="auto">{saved?.name ?? file.name}</span>
				<small>{size(saved?.size ?? file.size)}</small>
				{#if result?.average}
					<small class="average">100% · {zh ? '平均' : 'Average'} {size(result.average)}/s</small>
				{/if}
				{#if result?.error}
					<div>
						{result.previous
							? zh
								? '此前有匹配文件的上传需要核对。'
								: 'An earlier upload of this file needs checking.'
							: result.error === 'encoding'
								? zh
									? '图片转换失败，可选择原图重试。'
									: 'Conversion failed. Retry with original.'
								: result.error === 'stopped'
									? zh
										? '未上传'
										: 'Not uploaded'
									: explain(result.error, lang)}
					</div>
					{#if result.uncertain && attachments}
					{const matches = $derived(matchedAttachments(result.uncertain))}
						<div role="status">
							{#if matches.length}
								{zh ? '名称与大小相符的附件' : 'Attachments with this name and size'}
								{matches.map((item) => '#' + item.id).join(', ')}
							{:else}
								{zh ? '任务中没有名称和大小都相符的附件。' : 'No task attachments match this name and size.'}
							{/if}
						</div>
						<button class="action" onclick={() => start(false, i)}>
							{zh ? '仍要再次上传此文件' : 'Upload this file again anyway'}
						</button>
					{/if}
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
			<button class="action frame" disabled={checking} onclick={close}>
				{stage === 'review' ? (zh ? '完成' : 'Done') : zh ? '取消' : 'Cancel'}
			</button>
			{#if stage === 'confirm'}
				<button class="action highlight" onclick={() => start()}>
					<ArrowUpFromLine size={17} />{zh ? '开始上传' : 'Start upload'}
				</button>
			{:else if rows.some((r) => r?.error && r.error !== 'unknown')}
				<button class="action solid" disabled={checking} onclick={() => start(true)}>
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
	.average {
		flex-basis: 100%;
	}
	li + li {
		border-top: 1px solid var(--dim);
	}
	li div {
		font-size: 0.813rem;
		flex-basis: 100%;
	}
</style>
