<script lang="ts">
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
	import { hasImage, writable, raster, brightness, unsplash, author } from './model'
	import { photo, save, snapshot, refresh, type Source } from './service'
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
	let allowed = $derived(
		!session.guest && writable(existing) && writable(project) && !record.isError && !!record.data,
	)
	let supported = $derived(info.data?.enabled_background_providers ?? [])
	let upload = $derived(supported.includes('upload'))
	let waiting = $state(false),
		busy = $state(false),
		picker = $state(false),
		erase = $state(false)
	let notice = $state(''),
		issue = $state(''),
		source = $state.raw<Source>(),
		object = $state('')
	let image = $state(false),
		pending = $state(false),
		webp = $state(false),
		changed = $state(false)
	let now = $derived(source?.kind === 'unsplash' ? author(source.image.info) : undefined)
	let previewBox = $state<HTMLElement>(),
		ownFile = $state<HTMLInputElement>()
	let operation = $state.raw<AbortController>()
	let locked = $derived(busy || waiting || record.isFetching || info.isFetching)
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
				(!source ||
					(!quiet &&
						window.confirm(
							zh ? '离开将放弃尚未应用的背景。' : 'Leave without applying the chosen background?',
						))),
		)
		return () => {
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
		selected = undefined
		image = false
		webp = false
	}
	function choose(choice: Source, data: Blob, plate?: Plate) {
		if (life.signal.aborted) return
		notice = issue = ''
		if (!raster(data)) {
			issue = zh ? '所选文件的图片格式无法预览。' : 'This image type is not supported.'
			return
		}
		clear()
		object = URL.createObjectURL(data)
		source = choice
		selected = plate?.id
		webp = !!plate
		void tick().then(() => previewBox?.scrollIntoView({ block: 'nearest' }))
	}
	function file(input: HTMLInputElement) {
		const selected = input.files?.[0]
		input.value = ''
		if (selected) choose({ kind: 'upload', file: selected, webp: false }, selected)
	}
	async function fromDrive(items: DriveFile[]) {
		waiting = true
		try {
			const item = entry(items[0])
			const data = await preview(session, item.file_id, life.signal)
			if (!(data instanceof Blob)) throw new Failure(422)
			choose({ kind: 'drive', item }, data)
		} finally {
			waiting = false
		}
	}
	async function fromPreset(item: Plate) {
		if (locked) return
		waiting = true
		try {
			const file = await preset(item)
			choose({ kind: 'upload', file, webp: true }, file, item)
		} catch {
			issue = zh ? '无法在此浏览器生成图片。' : 'Your browser could not generate the image.'
		} finally {
			waiting = false
		}
	}
	async function fromSearch(item: Image) {
		if (locked) return
		waiting = true
		try {
			const file = await photo(session, item.id!, life.signal, false)
			choose({ kind: 'unsplash', image: item }, file)
		} catch {
			issue = zh ? '预览加载失败，请检查连接。' : 'Could not load the preview. Check your connection.'
		} finally {
			waiting = false
		}
	}
	async function reload() {
		notice = issue = ''
		waiting = true
		try {
			await refresh(session, project.id!)
			changed = false
		} finally {
			waiting = false
		}
	}
	async function write(candidate: Source) {
		const current = record.data
		if (locked || !allowed || !current || changed) return
		if (candidate.kind === 'upload') candidate = { ...candidate, webp }
		notice = issue = ''
		busy = true
		loaded = rate = 0
		total = undefined
		pending = false
		const work = new AbortController()
		operation = work
		const start = performance.now()
		try {
			await save(session, current, candidate, work.signal, (n, bytes) => {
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
			if (e instanceof Failure && e.status === 412) {
				changed = true
				issue = zh
					? '背景已被更改。本次没有覆盖。请重新读取并核对后再应用。'
					: 'The background changed. Nothing was overwritten. Refresh before applying.'
			} else if (e instanceof Failure && e.status === 409) {
				issue = zh ? '网盘文件已变化，请重新选择。' : 'The Drive file changed. Select it again.'
			} else if (work.signal.aborted) {
				issue = zh
					? '已停止上传。请检查当前背景后再决定是否重试。'
					: 'Upload stopped. Check the current background before retrying.'
			} else issue = message(e, zh)
			if (!changed) await refresh(session, project.id!)
		} finally {
			operation = undefined
			busy = false
			erase = false
		}
	}
</script>

<section class="art-panel drive-ui">
	<div class="page">
		<header>
			<div>
				<span class="digits">ASTERING / {project.identifier || '#' + project.id}</span>
				<h1>{zh ? '项目背景' : 'Project background'}</h1>
			</div>
			<button class="action frame" onclick={() => nav.go(projectURL(project, session.user.settings))}>
				<ArrowLeft size={16} />{zh ? '返回项目' : 'Back to project'}
			</button>
		</header>
		<div class="layout">
			<section class="live" bind:this={previewBox}>
				<h2>{source ? (zh ? '预览' : 'Preview') : zh ? '当前背景' : 'Current background'}</h2>
				<div class="hero">
					{#if object}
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
					<div class="caption"><strong>{project.title}</strong><span class="digits">#{project.id}</span></div>
				</div>
				{#if source?.kind === 'upload'}
					<p class="hint"><bdi>{source.file.name}</bdi> · {size(source.file.size)}</p>
					{#if imageInput(source.file)}
						<label class="check">
							<input type="checkbox" disabled={busy} bind:checked={webp} />{zh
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
				{:else if source?.kind === 'drive'}
					<p class="hint">
						<bdi>{source.item.file.name}</bdi> · {zh
							? '复用网盘原件，预览为缩略图。'
							: 'Uses the original Drive file. Thumbnail shown.'}
					</p>
				{:else if now}<a href={now.url} rel="noreferrer noopener" target="_blank">{now.name} · Unsplash ↗</a>
				{:else if by}<a href={by.url} rel="noreferrer noopener" target="_blank">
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
									: zh
										? '正在保存…'
										: 'Saving…'}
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
				{#if changed || record.isError}
					<button class="action frame" disabled={locked} onclick={reload}>
						<RefreshCw size={16} />{zh ? '重新读取' : 'Refresh'}
					</button>
				{/if}
				{#if allowed}
					<p class="hint">
						{zh
							? '背景对项目成员可见，成员可以查看原图。替换或移除背景会保留网盘原件。'
							: 'Project members can view the original. Replacing or removing it keeps your Drive file.'}
					</p>
					<div class="actions">
						{#if source}
							<button
								class="action solid"
								disabled={locked || !image || changed}
								onclick={() => source && write(source)}
							>
								<Check size={16} />{zh ? '应用背景' : 'Apply background'}
							</button>
							<button
								class="action frame"
								disabled={locked}
								onclick={() => {
									clear()
									issue = ''
								}}
							>
								<X size={15} />{zh ? '放弃更改' : 'Discard'}
							</button>
						{:else if hasImage(existing)}
							<button
								class="action frame critical"
								disabled={locked || changed}
								onclick={() => (erase = true)}
							>
								<Trash2 size={16} />{zh ? '移除背景' : 'Remove background'}
							</button>
						{/if}
					</div>
				{/if}
			</section>
			<section class="materials">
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
							<button class="action solid" disabled={locked} onclick={() => ownFile?.click()}>
								<Upload size={17} />{zh ? '本地图片' : 'From device'}
							</button>
							<input
								hidden
								aria-label={zh ? '图片文件' : 'Image file'}
								type="file"
								accept="image/png,image/jpeg,image/gif,image/bmp,image/webp"
								bind:this={ownFile}
								onchange={(e) => file(e.currentTarget)}
							/>
							<button class="action frame" disabled={locked} onclick={() => (picker = true)}>
								<HardDrive size={17} />{zh ? '从网盘选择' : 'Choose from Drive'}
							</button>
						</div>
						<p class="hint">
							PNG · JPEG · WebP · GIF · BMP {#if info.data?.max_file_size}
								/ {info.data.max_file_size}{/if}
						</p>
						<h2>{zh ? '预设图样' : 'Artwork collection'}</h2>
						<div class="plates">
							{#each plates as item, i (item.id)}
								<button
									aria-pressed={selected === item.id}
									disabled={locked}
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
						<Unsplash {session} {lang} select={fromSearch} disabled={locked} />
					{:else if !upload}<p class="notice">
							{zh ? '本站未启用背景来源。' : 'No background provider is enabled on this site.'}
						</p>{/if}
					{#if waiting}<progress aria-label={zh ? '正在准备预览' : 'Preparing preview'}></progress>{/if}
				{/if}
			</section>
		</div>
	</div>
</section>
{#if picker}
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
{#if erase}
	<Modal
		{lang}
		title={zh ? '移除当前项目背景？' : 'Remove this background?'}
		kicker={project.title ?? ''}
		close={() => (erase = false)}
		locked={busy}
	>
		<p>
			{zh
				? '对所有成员生效。网盘原件将保留。'
				: 'The change affects everyone. The original remains in Drive.'}
		</p>
		{#snippet footer()}
			<button class="action frame" disabled={busy} onclick={() => (erase = false)}>
				{zh ? '取消' : 'Cancel'}
			</button>
			<button class="action danger" disabled={busy} onclick={() => write({ kind: 'remove' })}>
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
