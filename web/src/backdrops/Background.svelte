<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { cameraAccept, cameraHelp, photoLimitText } from '../core/cameraPhoto'
	import { cameraPreview, photoFailure } from '../core/photoPreview'
	import { keepAnimatedOriginal } from '../core/animatedImage'
	import { openView } from '../core/viewLoader'
	import { onMount, tick } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowLeft, Check, HardDrive, RefreshCw, Trash2, Upload, X } from '@lucide/svelte'
	import type { DriveFile, Image, Project } from '@sdk/types.gen'
	import type { Lang } from '../board/types'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import { Failure, type Session } from '../core/session'
	import { capabilities, message } from '../settings/service'
	import { entry, size, imageInput } from '../drive/model'
	import { preview } from '../drive/service'
	import Modal from '../drive/Modal.svelte'
	import Picture from './Picture.svelte'
	import Unsplash from './Unsplash.svelte'
	import { hasImage, writable, raster, brightness, unsplash, author, sameImage } from './model'
	import { photo, save, snapshot, refresh, type Snapshot, type Source } from './service'
	import { plates, type Plate, preset, draw } from './presets'
	let { nav, session, project, lang }: { nav: Navigation; session: Session; project: Project; lang: Lang } =
		$props()
	let zh = $derived(lang === 'zh-CN')
	// Do not wait on a provider query when the user has only read access.
	const info = createQuery(() => ({
		...capabilities(session),
		enabled: writable(project) && !session.guest,
		notifyOnChangeProps: 'all' as const,
	}))
	const record = createQuery(() => ({
		...snapshot(session, project.id!),
		notifyOnChangeProps: 'all' as const,
	}))
	let existing = $derived(record.data?.project ?? project)
	let by = $derived(unsplash(existing))
	function inaccessible(error: unknown) {
		return error instanceof Failure && [401, 403, 404].includes(error.status)
	}
	let unavailable = $derived(inaccessible(record.error))
	let checkingAccess = $state(false)
	// Keep the verified view mounted while the online check locks editing.
	// A lost connection or a failed check still conceals a private preview.
	let concealed = $derived(
		unavailable ||
			(checkingAccess && (!record.data || !session.site.online)) ||
			(record.isError && !!record.data),
	)
	let allowed = $derived(
		!session.guest && writable(existing) && writable(project) && !concealed && !!record.data,
	)
	let supported = $derived(info.data?.enabled_background_providers ?? [])
	let upload = $derived(supported.includes('upload'))
	let waiting = $state(false),
		busy = $state(false),
		picker = $state(false)
	let erase = $state.raw<Snapshot>()
	let notice = $state(''),
		issue = $state(''),
		source = $state.raw<Source>(),
		object = $state('')
	let chosenAgainst = $state.raw<Snapshot>()
	let image = $state(false),
		pending = $state(false),
		webp = $state(false)
	let animated = $state<boolean>()
	let recovery = $state(false)
	let now = $derived(source?.kind === 'unsplash' ? author(source.image.info) : undefined)
	let previewBox = $state<HTMLElement>(),
		ownFile = $state<HTMLInputElement>(),
		currentHeading = $state<HTMLHeadingElement>()
	let operation = $state.raw<AbortController>()
	let locked = $derived(busy || waiting || checkingAccess || record.isFetching || info.isFetching)
	let loaded = $state(0),
		total = $state<number>(),
		rate = $state(0)
	let selected = $state<Plate['id']>()
	const life = new AbortController()
	onMount(() => {
		const release = nav.guard(
			(quiet) =>
				!busy &&
				!waiting &&
				!checkingAccess &&
				(!source ||
					(!quiet &&
						window.confirm(
							zh ? '离开将放弃尚未应用的背景。' : 'Leave without applying the chosen background?',
						))),
		)
		const resume = () => {
			if (!document.hidden && !checkingAccess && !session.guest) void verifyAccess()
		}
		document.addEventListener('visibilitychange', resume)
		window.addEventListener('online', resume)
		return () => {
			document.removeEventListener('visibilitychange', resume)
			window.removeEventListener('online', resume)
			release()
			life.abort()
			operation?.abort()
			clear()
		}
	})
	function clear() {
		if (object) URL.revokeObjectURL(object)
		object = ''
		source = undefined
		chosenAgainst = undefined
		selected = undefined
		image = false
		webp = false
		animated = undefined
	}
	async function verifyAccess() {
		checkingAccess = true
		try {
			const { data } = await record.refetch({ cancelRefetch: false, throwOnError: true })
			if (life.signal.aborted || session.signal.aborted) return
			if (data && !writable(data.project)) clearChoices()
		} catch (error) {
			if (!life.signal.aborted && !session.signal.aborted && inaccessible(error)) clearChoices()
		} finally {
			checkingAccess = false
		}
	}
	function clearChoices() {
		clear()
		picker = false
		erase = undefined
	}
	function choose(choice: Source, data: Blob, before: Snapshot, plate?: Plate) {
		if (life.signal.aborted || session.signal.aborted || unavailable) return
		notice = issue = ''
		if (!raster(data)) {
			issue = zh ? '所选文件的图片格式无法预览。' : 'This image type is not supported.'
			return
		}
		clear()
		object = URL.createObjectURL(data)
		source = choice
		chosenAgainst = before
		selected = plate?.id
		webp = !!plate
		if (choice.kind === 'upload')
			void keepAnimatedOriginal(choice.file).then((original) => {
				if (!life.signal.aborted && !session.signal.aborted && source === choice) animated = original
			})
		void tick().then(() => previewBox?.scrollIntoView({ block: 'nearest' }))
	}
	async function file(input: HTMLInputElement) {
		const selected = input.files?.[0]
		input.value = ''
		const before = record.data
		if (!selected || !before || !allowed || recovery || locked) return
		waiting = true
		try {
			const photo = await cameraPreview(session, selected, life.signal, 2560)
			if (allowed) choose({ kind: 'upload', file: photo, webp: false }, photo, before)
		} catch (error) {
			if (!life.signal.aborted && !session.signal.aborted) issue = photoFailure(error, zh)
		} finally {
			waiting = false
		}
	}
	async function fromDrive(items: DriveFile[]) {
		const before = record.data
		if (locked || recovery || !allowed || !before || !items.length) return
		waiting = true
		try {
			const item = entry(items[0])
			const data = await preview(session, item.file_id, life.signal)
			if (!(data instanceof Blob)) throw new Failure(422)
			choose({ kind: 'drive', item }, data, before)
		} finally {
			waiting = false
		}
	}
	async function fromPreset(item: Plate) {
		const before = record.data
		if (locked || recovery || !allowed || !before) return
		waiting = true
		try {
			const file = await preset(item)
			choose({ kind: 'upload', file, webp: true }, file, before, item)
		} catch {
			issue = zh ? '无法在此浏览器生成图片。' : 'Your browser could not generate the image.'
		} finally {
			waiting = false
		}
	}
	async function fromSearch(item: Image) {
		const before = record.data
		if (locked || recovery || !allowed || !before) return
		waiting = true
		try {
			const file = await photo(session, item.id!, life.signal, false)
			choose({ kind: 'unsplash', image: item }, file, before)
		} catch {
			issue = zh ? '预览加载失败，请检查连接。' : 'Could not load the preview. Check your connection.'
		} finally {
			waiting = false
		}
	}
	async function reload(trigger: HTMLButtonElement) {
		if (locked) return
		notice = issue = ''
		waiting = true
		try {
			const { data } = await record.refetch({ throwOnError: true })
			if (life.signal.aborted || session.signal.aborted) return
			if (data && !writable(data.project)) clearChoices()
			if (recovery) {
				clear()
				notice = zh
					? '已核对当前背景。如需修改，请重新选图。'
					: 'Current background checked. Choose an image to make another change.'
			}
			const restoreFocus = document.activeElement === trigger || document.activeElement === document.body
			recovery = false
			await tick()
			if (restoreFocus && !trigger.isConnected && document.activeElement === document.body)
				currentHeading?.focus({ preventScroll: true })
			await refresh(session, project.id!, false)
		} catch (error) {
			if (life.signal.aborted || session.signal.aborted) return
			if (inaccessible(error)) clearChoices()
			else
				issue = zh
					? '无法核对当前背景。请重试读取。'
					: 'Could not check the current background. Try checking again.'
		} finally {
			waiting = false
		}
	}
	function conflict() {
		recovery = true
		issue = zh
			? '背景已被更改。本次没有覆盖。请核对当前背景。'
			: 'The background changed. Nothing was overwritten. Check the current background.'
	}
	async function write(candidate: Source, before?: Snapshot) {
		const current = record.data
		if (
			locked ||
			!allowed ||
			!current ||
			!before ||
			recovery ||
			(candidate.kind === 'upload' && animated === undefined)
		)
			return
		if (
			before.tag && current.tag ? before.tag !== current.tag : !sameImage(before.project, current.project)
		) {
			conflict()
			erase = undefined
			return
		}
		if (candidate.kind === 'upload') candidate = { ...candidate, webp: webp && animated === false }
		notice = issue = ''
		busy = true
		loaded = rate = 0
		total = undefined
		pending = false
		const work = new AbortController()
		operation = work
		const start = performance.now()
		try {
			await save(session, before, candidate, work.signal, (n, bytes) => {
				loaded = n
				total = bytes
				rate = (n * 1000) / Math.max(1, performance.now() - start)
				pending = !!bytes && n >= bytes
			})
			if (life.signal.aborted) return
			clear()
			notice =
				candidate.kind === 'remove'
					? zh
						? '背景已移除。'
						: 'Background removed.'
					: zh
						? '项目背景已更新。'
						: 'Background updated.'
		} catch (e) {
			if (life.signal.aborted) return
			if (e instanceof Failure && e.status === 412) conflict()
			else if (e instanceof Failure && e.status === 409 && candidate.kind === 'drive') {
				issue = zh ? '网盘文件已变化，请重新选择。' : 'The Drive file changed. Select it again.'
			} else if (e instanceof Failure && [400, 413, 415, 422, 429].includes(e.status)) issue = message(e, zh)
			else {
				recovery = true
				issue = inaccessible(e)
					? zh
						? '当前无法修改背景。请核对是否仍能访问此项目背景。'
						: 'The background cannot be changed here. Check whether the project background is still available.'
					: zh
						? '无法确认背景修改结果。请先核对当前背景。'
						: 'Could not confirm the background change. Check the current background.'
			}
		} finally {
			operation = undefined
			busy = false
			erase = undefined
		}
	}
</script>

<section class="art-panel drive-ui" data-voice-reference={allowed ? '/projects/' + existing.id : undefined}>
	<div class="page">
		<header>
			<div>
				{#if !concealed}<span class="digits">ASTERING / {project.identifier || '#' + project.id}</span>{/if}
				<h1>{zh ? '项目背景' : 'Project background'}</h1>
			</div>
			<button
				class="action frame"
				onclick={() => nav.go(unavailable ? '/projects' : projectURL(project, session.user.settings))}
			>
				<ArrowLeft size={16} />{unavailable
					? zh
						? '项目列表'
						: 'Projects'
					: zh
						? '返回项目'
						: 'Back to project'}
			</button>
		</header>
		<div class="layout">
			<section class="live" bind:this={previewBox}>
				<h2 bind:this={currentHeading} tabindex="-1">
					{source && !concealed ? (zh ? '预览' : 'Preview') : zh ? '当前背景' : 'Current background'}
				</h2>
				<div class="hero">
					{#if unavailable}
						<div class="empty" role="status">
							{zh ? '当前无法访问此项目背景。' : 'This project background is unavailable.'}
						</div>
					{:else if concealed}
						<div class="empty" role="status">
							{checkingAccess
								? zh
									? '正在核对访问权限…'
									: 'Checking project access…'
								: zh
									? '未能核对访问权限。'
									: 'Could not verify project access.'}
						</div>
					{:else if object}
						{#key object}
							<img
								src={object}
								alt={zh ? '待应用的图片' : 'Selected image'}
								style:filter={'brightness(' + brightness(session.user.settings) + '%)'}
								onload={() => (image = true)}
								onerror={() => {
									image = false
									issue = zh ? '无法解码此图片。' : 'Could not decode this image.'
								}}
							/>
						{/key}
					{:else if hasImage(existing)}
						<Picture
							{session}
							project={existing}
							alt={zh ? '项目背景' : 'Project background'}
							brightness={brightness(session.user.settings)}
						/>
					{:else}
						<div class="empty">
							<span class="digits">00 / {project.identifier || project.id}</span><b>
								{zh ? '未设置图片' : 'No background image'}
							</b>
						</div>
					{/if}
					{#if !concealed}
						<div class="caption">
							<strong>{project.title}</strong><span class="digits">#{project.id}</span>
						</div>
					{/if}
				</div>
				{#if !concealed && source?.kind === 'upload'}
					<p class="hint"><bdi>{source.file.name}</bdi> · {size(source.file.size)}</p>
					{#if animated}
						<p class="hint">
							{localize(
								'imageUpload.backgroundAnimatedOriginal',
								zh ? '上传动图原件作为背景。' : 'The original animation is uploaded as the background.',
							)}
						</p>
					{:else if animated === false && imageInput(source.file)}
						<label class="check">
							<input type="checkbox" disabled={busy || recovery} bind:checked={webp} />{zh
								? '压缩为 WebP'
								: 'Compress as WebP'}
						</label>
						<p class="hint">
							{selected
								? zh
									? '图样在本机生成。建议使用 WebP 以便在弱网下加载。'
									: 'Generated locally. WebP is recommended for slower connections.'
								: webp
									? zh
										? '在此设备压缩，最长边 2560 像素。'
										: 'Compress on this device to a maximum of 2560 px.'
									: zh
										? '保留图片原件和原有格式，可能包含拍摄地点等元数据。'
										: 'Keep the original file and metadata, which may include location.'}
						</p>
					{/if}
				{:else if !concealed && source?.kind === 'drive'}
					<p class="hint">
						<bdi>{source.item.file.name}</bdi> · {localize(
							'imageUpload.driveBackgroundPreview',
							zh ? '使用网盘原件。此处显示预览。' : 'Uses the original Drive file. Preview shown.',
						)}
					</p>
				{:else if !concealed && now}<a href={now.url} rel="noreferrer noopener" target="_blank">
						{now.name} · Unsplash ↗
					</a>
				{:else if !concealed && by}<a href={by.url} rel="noreferrer noopener" target="_blank">
						{by.name} · Unsplash ↗
					</a>{/if}
				{#if busy}
					<div role="status" class="progress">
						<progress value={total ? loaded : undefined} max={total || 1}></progress>
						<span>
							{pending
								? zh
									? '正在处理图片…'
									: 'Processing image…'
								: loaded
									? (total ? Math.round((100 * loaded) / total) + '% · ' : '') +
										size(loaded) +
										' · ' +
										size(rate) +
										'/s'
									: localize('misc.saving', zh ? '正在保存…' : 'Saving…')}
						</span>
						{#if operation && source?.kind === 'upload'}<button
								class="action frame"
								onclick={() => operation?.abort()}
							>
								{zh ? '取消上传' : 'Cancel upload'}
							</button>{/if}
					</div>
				{/if}
				{#if notice}<p class="notice" role="status">{notice}</p>{/if}
				{#if issue}<p class="notice critical" role="alert">{issue}</p>{/if}
				{#if recovery || record.isError}
					<button class="action frame" disabled={locked} onclick={(event) => reload(event.currentTarget)}>
						<RefreshCw size={16} />{zh ? '核对当前背景' : 'Check current background'}
					</button>
				{/if}
				{#if allowed || (!concealed && recovery && source)}
					<p class="hint">
						{zh
							? '背景对项目成员可见，成员可以查看原图。替换或移除背景会保留网盘原件。'
							: 'Project members can view the original. Replacing or removing it keeps your Drive file.'}
					</p>
					<div class="actions">
						{#if source}
							<button
								class="action solid"
								disabled={locked ||
									!image ||
									recovery ||
									!allowed ||
									(source.kind === 'upload' && animated === undefined)}
								onclick={() => source && write(source, chosenAgainst)}
							>
								<Check size={16} />{zh ? '应用背景' : 'Apply background'}
							</button>
							<button
								class="action frame"
								disabled={locked}
								onclick={() => {
									clear()
									if (!recovery) issue = ''
								}}
							>
								<X size={15} />{zh ? '放弃更改' : 'Discard'}
							</button>
						{:else if hasImage(existing)}
							<button
								class="action frame critical"
								disabled={locked || recovery}
								onclick={() => (erase = record.data)}
							>
								<Trash2 size={16} />{localize(
									'project.background.remove',
									zh ? '移除背景' : 'Remove background',
								)}
							</button>
						{/if}
					</div>
				{/if}
			</section>
			<section class="materials" hidden={concealed}>
				{#if record.isError}
					<p class="notice critical" role="alert">{message(record.error, zh)}</p>
				{:else if !writable(project) || !writable(existing)}
					<p class="notice">{zh ? '当前仅可查看此项目。' : 'This project is read-only.'}</p>
				{:else if info.isError}
					<button class="action frame" onclick={() => info.refetch()}>
						{zh ? '重新检查图片来源' : 'Retry sources'}
					</button>
				{:else if !allowed || info.isPending}
					<progress aria-label={zh ? '正在读取背景' : 'Loading background'}></progress>
				{:else}
					{#if upload}
						<h2>{zh ? '选择图片' : 'Choose an image'}</h2>
						<div class="actions">
							<button class="action solid" disabled={locked || recovery} onclick={() => ownFile?.click()}>
								<Upload size={17} />{zh ? '本地图片' : 'From device'}
							</button>
							<input
								hidden
								aria-label={zh ? '图片文件' : 'Image file'}
								type="file"
								accept={'image/png,image/apng,image/jpeg,image/gif,image/bmp,image/webp,' + cameraAccept}
								bind:this={ownFile}
								onchange={(e) => file(e.currentTarget)}
							/>
							<button class="action frame" disabled={locked || recovery} onclick={() => (picker = true)}>
								<HardDrive size={17} />{zh ? '从网盘选择' : 'Choose from Drive'}
							</button>
						</div>
						<p class="hint">
							PNG · JPEG · WebP · GIF · BMP · HEIC / HEIF {#if info.data?.max_file_size}
								/ {info.data.max_file_size}{/if}
							{photoLimitText(zh)}
							{cameraHelp(zh)}
						</p>
						<h2>{zh ? '预设图样' : 'Artwork collection'}</h2>
						<div class="plates">
							{#each plates as item, i (item.id)}
								<button
									aria-pressed={selected === item.id}
									disabled={locked || recovery}
									onclick={() => fromPreset(item)}
								>
									<canvas
										aria-hidden="true"
										{@attach (element: HTMLCanvasElement) => {
											draw(element, item)
										}}
									></canvas>
									<span><span class="digits">0{i + 1}</span> {item.label[zh ? 0 : 1]}</span>
								</button>
							{/each}
						</div>
					{/if}
					{#if supported.includes('unsplash')}
						<Unsplash {session} {lang} select={fromSearch} disabled={locked || recovery} />
					{:else if !upload}<p class="notice">
							{zh ? '本站未启用背景来源。' : 'No background provider is enabled on this site.'}
						</p>{/if}
					{#if waiting}<progress aria-label={zh ? '正在准备预览' : 'Preparing preview'}></progress>{/if}
				{/if}
			</section>
		</div>
	</div>
</section>
{#if picker && !concealed}
	{#await openView('drive/DrivePicker', () => import('../drive/DrivePicker.svelte')) then modal}
		<modal.default {session} {lang} images onpick={fromDrive} onclose={() => (picker = false)} />
	{:catch}
		<Modal
			{lang}
			title={zh ? '网盘加载失败' : 'Drive unavailable'}
			kicker="DRIVE"
			close={() => (picker = false)}
		>
			<p>{zh ? '请检查网络后重试。' : 'Check your connection and try again.'}</p>
		</Modal>
	{/await}
{/if}
{#if erase && !concealed}
	<Modal
		{lang}
		title={zh ? '移除当前项目背景？' : 'Remove this background?'}
		kicker={project.title ?? ''}
		close={() => (erase = undefined)}
		locked={busy}
	>
		<p>
			{zh
				? '对所有成员生效。网盘原件将保留。'
				: 'The change affects everyone. The original remains in Drive.'}
		</p>
		{#snippet footer()}
			<button class="action frame" disabled={busy} onclick={() => (erase = undefined)}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button
				class="action danger"
				disabled={locked || recovery || !allowed}
				onclick={() => write({ kind: 'remove' }, erase)}
			>
				{zh ? '确认移除' : 'Confirm removal'}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	.art-panel {
		min-height: 0;
		min-width: 0;
		overflow: auto;
		container: proof / inline-size;
		padding: clamp(8px, 2.4vw, 36px);
		background-image: radial-gradient(var(--line) 0.6px, transparent 0.7px);
		background-size: 9px 9px;
	}
	.page {
		max-width: 1180px;
		margin: auto;
	}
	header,
	.actions,
	.progress {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
	}
	header {
		margin-block: 5px 16px;
	}
	h1,
	h2 {
		margin: 0;
	}
	h1 {
		font-size: clamp(1.38rem, 4cqw, 2rem);
	}
	h2 {
		font-size: 1.04rem;
	}
	.actions {
		justify-content: flex-start;
	}
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
		align-items: start;
		gap: 16px;
	}
	.live,
	.materials {
		min-width: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 10px;
		padding: clamp(10px, 2cqw, 24px);
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 3px solid var(--ink);
		overflow-wrap: anywhere;
	}
	.materials {
		gap: 16px;
	}
	.materials[hidden] {
		display: none;
	}
	.hero {
		position: relative;
		display: grid;
		place-items: center;
		aspect-ratio: 16/9;
		background: var(--paper);
		overflow: hidden;
	}
	.hero :global(img) {
		position: absolute;
		inset: 0;
		object-fit: cover;
		height: 100%;
		width: 100%;
	}
	.caption {
		position: absolute;
		inset-inline: 10px;
		bottom: 10px;
		display: flex;
		align-items: center;
		background: var(--surface);
		gap: 8px;
		padding: 8px 12px;
		width: fit-content;
		max-width: calc(100% - 20px);
	}
	.caption strong {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.caption .digits {
		flex: none;
		white-space: nowrap;
	}
	.empty {
		display: grid;
		place-items: center;
		gap: 4px;
		padding-block-end: 28px;
	}
	.plates {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
	}
	.plates button {
		display: grid;
		text-align: start;
		padding: 0;
		gap: 4px;
		border: 1px solid var(--line);
		overflow: hidden;
	}
	.plates button[aria-pressed='true'] {
		border-color: var(--blue);
		box-shadow: 0 0 0 1px var(--blue);
		color: var(--blue);
	}
	.plates button > span {
		padding: 3px 6px;
	}
	canvas {
		display: block;
		width: 100%;
		height: auto;
	}
	@container proof (max-width:720px) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@container proof (max-width:360px) {
		.plates {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
