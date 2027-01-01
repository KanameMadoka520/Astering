<script module lang="ts">
	import type { Session } from '../core/session'

	type PendingUpload = { name: string; size: number; digest?: string; id: number }
	const unconfirmedUploads = new WeakMap<Session, Map<number | undefined, PendingUpload[]>>()
	let nextUpload = 0

	async function uploadIdentity(file: File): Promise<PendingUpload> {
		const identity: PendingUpload = { name: file.name.trim(), size: file.size, id: ++nextUpload }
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
		a.name === b.name.trim() && a.size === b.size

	function rememberUpload(session: Session, task: number | undefined, entry: PendingUpload) {
		if (session.signal.aborted) return
		let tasks = unconfirmedUploads.get(session)
		if (!tasks) unconfirmedUploads.set(session, (tasks = new Map()))
		const entries = tasks.get(task) ?? []
		if (!entries.some((candidate) => candidate.id === entry.id)) tasks.set(task, [...entries, entry])
	}

	function finishUpload(session: Session, task: number | undefined, entry: PendingUpload) {
		const tasks = unconfirmedUploads.get(session)
		const remaining = tasks?.get(task)?.filter((candidate) => candidate.id !== entry.id)
		if (remaining?.length) tasks?.set(task, remaining)
		else tasks?.delete(task)
	}
</script>

<script lang="ts">
	import { onDestroy, untrack } from 'svelte'
	import { localize } from '../i18n/messages.svelte'
	import {
		cameraCandidate,
		cameraHint,
		isCameraPhoto,
		oversizedPhoto,
		photoHint,
		photoLimitText,
		photoReadError,
	} from '../core/cameraPhoto'
	import { possibleAnimation } from '../core/animatedImage'
	import { ArrowUpFromLine, Check, X } from '@lucide/svelte'
	import { driveUpload, info, taskAttachmentsUpload, tasksRead } from '@sdk/sdk.gen'
	import type { TaskAttachment } from '@sdk/types.gen'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import { encode, isBitmap } from './image'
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
	import { guard, invalidateDrive, list } from './service'
	import Modal from './Modal.svelte'
	import { showSeparateTabLink } from '../shell/separateTab'
	const separateTab = showSeparateTabLink()
	let {
		lang,
		session,
		files,
		imagesOnly = false,
		destination = 'drive',
		bmpPixelLimit,
		taskId,
		nav,
		onattached,
		onclose,
	}: {
		lang: Lang
		session: Session
		files: File[]
		imagesOnly?: boolean
		destination?: 'drive' | 'temporary' | 'compass'
		bmpPixelLimit?: number
		taskId?: number
		nav?: Navigation
		onattached?: (attachment: TaskAttachment) => void
		onclose: (items: Entry[]) => void
	} = $props()
	type Outcome = {
		item?: Entry
		attachment?: TaskAttachment
		error?: Reason | 'encoding' | 'stopped' | 'photoSize' | 'photoType'
		uncertain?: PendingUpload
		prepared?: File
		previous?: boolean
		average?: number
	}
	type DriveMatches = { files: Array<{ id: number; trash: boolean }>; partial: boolean }
	let zh = $derived(lang === 'zh-CN')
	let temporary = $state(untrack(() => destination === 'temporary'))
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
	let hasPossibleAnimation = $derived(files.some(possibleAnimation))
	let bitmapCount = $derived(bmpPixelLimit ? files.filter(isBitmap).length : 0)
	let onlyBitmaps = $derived(bitmapCount > 0 && bitmapCount === images)
	let rows = $state<Outcome[]>([])
	let completed = $derived(rows.flatMap((r) => (r?.item ? [r.item] : [])))
	let unconfirmed = $derived(rows.some((r) => r?.error === 'unknown'))
	let needsReview = $derived(rows.some((r) => r?.uncertain))
	let denied = $state(false)
	let paused = $state(false)
	let attachments = $state.raw<TaskAttachment[]>()
	let driveMatches = $state.raw<Map<number, DriveMatches>>()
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
	async function checkUploads() {
		if (!needsReview || checking || locked || denied) return
		const origin = target
		const signal = AbortSignal.any([lifetime.signal, origin.session.signal])
		checking = true
		checkError = ''
		attachments = undefined
		driveMatches = undefined
		try {
			if (origin.taskId === undefined) {
				const matches = new Map<number, DriveMatches>()
				for (const row of rows) {
					const uncertain = row?.uncertain
					if (!uncertain || matches.has(uncertain.id)) continue
					const search = uncertain.name.replace(/[\\_%]/g, '\\$&')
					const results = await Promise.all(
						[false, true].map(async (trash) => ({
							...(await list(origin.session, { search, trash }, signal)),
							trash,
						})),
					)
					const files = results.flatMap(({ files, trash }) =>
						files
							.filter(({ file }) => sameSizeAndName(uncertain, { name: file.name, size: file.size ?? -1 }))
							.map(({ file_id }) => ({ id: file_id, trash })),
					)
					matches.set(uncertain.id, {
						files: [...new Map(files.map((file) => [file.id, file])).values()],
						partial: results.some(({ total, files }) => total === undefined || total > files.length),
					})
				}
				if (origin === target) driveMatches = matches
			} else {
				const { data } = await tasksRead({
					client: origin.session.client,
					path: { task: origin.taskId },
					signal,
				})
				guard(origin.session, signal)
				if (origin !== target) return
				if (data.id !== origin.taskId) throw Error('Wrong task')
				attachments = data.attachments ?? []
			}
		} catch (error) {
			if (origin === target && !signal.aborted) {
				const reason = failure(error, false)
				if (origin.taskId === undefined && reason === 'denied') denied = true
				checkError = explain(reason, lang)
			}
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
	function canRetry(row?: Outcome) {
		return (
			!!row?.error &&
			row.error !== 'unknown' &&
			row.error !== 'photoSize' &&
			row.error !== 'photoType' &&
			(taskId !== undefined || row.error !== 'denied')
		)
	}
	async function driveReady(session: Session, signal: AbortSignal) {
		try {
			await info({ client: session.client, signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) })
			return true
		} catch {
			return false
		}
	}
	async function start(retry = false, repeat?: number) {
		const review = repeat === undefined ? undefined : rows[repeat]
		if (
			locked ||
			checking ||
			denied ||
			(repeat !== undefined &&
				(!review?.uncertain ||
					(taskId === undefined ? !driveMatches?.has(review.uncertain.id) : !attachments)))
		)
			return
		const origin = target
		const task = origin.taskId
		stage = 'active'
		cancelled = false
		paused = false
		attachments = undefined
		driveMatches = undefined
		checkError = ''
		request = new AbortController()
		const signal = AbortSignal.any([request.signal, lifetime.signal, session.signal])
		try {
			for (let i = 0; i < files.length; i++) {
				if (signal.aborted || target !== origin) break
				if (repeat !== undefined && (i !== repeat || !rows[i]?.uncertain)) continue
				if (retry && !canRetry(rows[i])) continue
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
					if (await oversizedPhoto(input)) {
						rows[i] = { error: 'photoSize' }
						continue
					}
					if (
						imagesOnly &&
						(!input.type.startsWith('image/') || cameraCandidate(input)) &&
						!(await isCameraPhoto(input))
					) {
						rows[i] = { error: 'photoType' }
						continue
					}
					output =
						(task === undefined && repeat === i ? review?.prepared : undefined) ??
						(await encode(input, { webp, quality, longSide, bmpPixelLimit }, signal))
				} catch {
					rows[i] = { error: signal.aborted ? 'stopped' : 'encoding' }
					continue
				}
				if (signal.aborted || target !== origin) {
					rows[i] = { error: 'stopped' }
					break
				}
				const candidates =
					unconfirmedUploads
						.get(origin.session)
						?.get(task)
						?.filter((entry) => sameSizeAndName(entry, output)) ?? []
				if (candidates.length) {
					const identity = candidates.length ? await uploadIdentity(output) : undefined
					if (signal.aborted || target !== origin) {
						rows[i] = { error: 'stopped' }
						break
					}
					const earlier = candidates.find(
						(entry) => !entry.digest || !identity?.digest || entry.digest === identity.digest,
					)
					if (earlier && earlier.id !== reviewed?.id) {
						rows[i] = { error: 'unknown', uncertain: earlier, prepared: output, previous: true }
						if (task === undefined) {
							paused = true
							break
						}
						continue
					}
				}
				preparing = false
				const begin = performance.now()
				let serverFailure = false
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
							if (reviewed) finishUpload(origin.session, task, reviewed)
							if (speed > 0) rows[i].average = speed
							onattached?.(result.attachment)
						}
					} else {
						const { data } = await driveUpload({
							...options,
							headers: { 'X-Astering-Drive-Destination': temporary ? 'temporary' : destination === 'compass' ? 'compass' : 'drive' },
							body: { file: output },
						})
						guard(session, signal)
						if (target !== origin) return
						const item = entry(data)
						if (item.file.name.trim() !== output.name.trim() || item.file.size !== output.size)
							throw Error('Invalid upload acknowledgement')
						if (reviewed) finishUpload(origin.session, task, reviewed)
						rows[i] = { item }
					}
				} catch (err) {
					const status = (err as { status?: number })?.status
					serverFailure = status !== undefined && status >= 500
					rows[i] = { error: task === undefined && serverFailure ? 'unknown' : failure(err) }
				}
				if (rows[i].error === 'unknown' && !origin.session.signal.aborted) {
					const entry = reviewed ?? (await uploadIdentity(output))
					rememberUpload(origin.session, task, entry)
					if (origin === target) {
						rows[i].uncertain = entry
						if (task === undefined) rows[i].prepared = output
					}
					if (
						task === undefined &&
						(repeat !== undefined ||
							serverFailure ||
							(i + 1 < files.length && !(await driveReady(origin.session, signal))))
					) {
						paused = true
						break
					}
				}
				if (task === undefined && rows[i].error === 'denied') {
					denied = true
					break
				}
			}
			if (cancelled || paused || denied) {
				for (let i = 0; i < files.length; i++) rows[i] ??= { error: 'stopped' }
			}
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
	{#if taskId === undefined && destination !== 'compass' && stage === 'confirm'}
		<div class="notice">
			<label class="check">
				<input type="checkbox" bind:checked={temporary} />
				{zh ? '加入暂存区' : 'Keep in Temporary'}
			</label>
			{zh ? '只对你可见，方便稍后使用。不会自动删除。' : 'Private, easy to find later and never deleted automatically.'}
		</div>
	{/if}
	{#if stage === 'confirm' && (imagesOnly || files.some(photoHint))}
		<p class="hint">
			{photoLimitText(zh)}
			{#if files.some((file) => cameraHint(file.type, file.name))}
				{zh ? 'HEIC / HEIF 保留原件，预览显示 JPEG。' : 'HEIC / HEIF originals are kept with JPEG previews.'}
			{/if}
		</p>
	{/if}
	{#if stage !== 'active' && !denied && images && (stage === 'confirm' || rows.some(canRetry))}
		<fieldset>
			<legend>{zh ? '图片处理' : 'Image processing'} · {images}</legend>
			{#if bitmapCount}
				<p class="hint">
					{zh ? 'BMP 图片将转换为 WebP 后上传。' : 'BMP images will be converted to WebP before upload.'}
				</p>
			{/if}
			{#if !onlyBitmaps}
				<div class="radios">
					<label class="check">
						<input type="radio" bind:group={webp} value={false} />{zh ? '保留原图' : 'Original'}
					</label>
					<label class="check">
						<input type="radio" bind:group={webp} value={true} />{zh ? '转成 WebP' : 'Convert to WebP'}
					</label>
				</div>
			{/if}
			{#if webp || onlyBitmaps}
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
					{localize(
						'imageUpload.compressStill',
						zh
							? 'JPEG、PNG、WebP 和 BMP 静态图片在本机压缩。'
							: 'JPEG, PNG, WebP and BMP still images are compressed on this device.',
					)}
				</p>
			{/if}
		</fieldset>
	{/if}
	{#if stage === 'confirm' && hasPossibleAnimation}
		<p class="hint">
			{localize(
				'imageUpload.animatedOriginals',
				zh
					? 'GIF、动画 PNG 和动画 WebP 将保留原件上传。'
					: 'GIFs and animated PNG and WebP files are uploaded as originals.',
			)}
		</p>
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
	{#if stage === 'review' && paused && !cancelled && rows.some((row) => row?.error === 'stopped')}
		<p class="notice">
			{zh ? '余下文件尚未发送，可在此重试。' : 'Remaining files were not sent. You can retry them here.'}
		</p>
	{/if}
	{#if stage === 'review' && needsReview && !denied}
		<button class="action" disabled={checking} onclick={checkUploads}>
			{taskId === undefined
				? checking
					? zh
						? '正在核对网盘…'
						: 'Checking Drive…'
					: zh
						? '到网盘核对这些文件'
						: 'Check Drive for these files'
				: checking
					? zh
						? '正在核对任务附件…'
						: 'Checking task attachments…'
					: zh
						? '核对任务附件'
						: 'Check task attachments'}
		</button>
	{/if}
	{#if checkError}<p role="alert">{checkError}</p>{/if}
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
							: result.error === 'photoSize'
								? photoLimitText(zh)
								: result.error === 'photoType'
									? photoReadError(zh)
									: result.error === 'encoding'
										? zh
											? '图片转换失败，可选择原图重试。'
											: 'Conversion failed. Retry with original.'
										: result.error === 'stopped'
											? zh
												? '未上传'
												: 'Not uploaded'
											: result.error === 'unknown' && taskId === undefined
												? zh
													? '未收到可靠回执。再次上传这件文件前请先核对网盘。'
													: 'No reliable receipt. Check Drive before uploading this file again.'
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
					{:else if result.uncertain && driveMatches?.has(result.uncertain.id)}
						{const matches = $derived(driveMatches.get(result.uncertain.id)!)}
						<div role="status" class="drive-matches">
							{#if matches.files.length}
								{zh ? '名称与大小相符的网盘文件' : 'Drive files with this name and size'}
								{#each matches.files.slice(0, 5) as match (match.id)}
									{#if separateTab}
										<a
											href={match.trash ? '/drive?show=trash' : '/drive?file=' + match.id}
											target="_blank"
											rel="noopener"
											aria-label={match.trash
												? zh
													? `在新标签打开回收站核对文件 #${match.id}`
													: `Open Trash in a new tab to check file #${match.id}`
												: zh
													? `在新标签打开文件 #${match.id}`
													: `Open file #${match.id} in a new tab`}
										>
											#{match.id}
										</a>
									{:else}
										<span>#{match.id}{match.trash ? (zh ? '（回收站）' : ' (Trash)') : ''}</span>
									{/if}
								{/each}
								{matches.files.length > 5 ? '…' : ''}{zh ? '。' : '.'}
								{#if !separateTab}
									{zh
										? '保留当前上传窗口，在浏览器的网盘中按编号核对。'
										: 'Keep this upload open and check these file IDs in Drive in a browser.'}
								{/if}
								{zh
									? '这些结果无法确认本次上传，再次上传可能产生重复文件。'
									: 'These matches do not confirm this upload. Uploading again may create another copy.'}
							{:else}
								{zh
									? '已核对的网盘结果中，没有名称与大小都相符的文件。'
									: 'No Drive files in the checked results match this name and size.'}
							{/if}
							{#if matches.partial}
								{zh ? '仅检查了搜索结果首页。' : 'Only the first page of search results was checked.'}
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
			{:else if !denied && rows.some(canRetry)}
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
	.drive-matches a {
		text-decoration: underline;
		text-underline-offset: 0.15em;
	}
</style>
