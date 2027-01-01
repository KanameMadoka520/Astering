<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { wellnessChangeKey, type WellnessRevision } from '../conversations/wellnessChanges'
	import { onDestroy, tick, untrack } from 'svelte'
	import { wellnessCreate, wellnessUpdate } from '@sdk/sdk.gen'
	import type { WellnessEntry, WellnessNew } from '@sdk/types.gen'
	import {
		Camera,
		Check,
		ChevronLeft,
		ChevronRight,
		X,
		LockKeyhole,
		UsersRound,
		RefreshCw,
	} from '@lucide/svelte'
	import { creationKey } from '../core/creation'
	import { localize } from '../i18n/messages.svelte'
	import { Failure } from '../core/session'
	import Modal from '../drive/Modal.svelte'
	import { mealKinds } from './trends'
	import { photoFailure } from '../core/photoPreview'
	import { preparePicture, savedPhotoIds } from './photos'
	import { discardPhoto, mealFilesChanged, uploadPhoto } from './api'
	import { cameraAccept, cameraHelp, photoLimitText } from '../core/cameraPhoto'
	import { explain, label, timeIn } from './model'
	import type { Journal } from './types'
	import Photo from './Photo.svelte'
	type StoredPhoto = { kind: 'stored'; key: string; id: string | null }
	type NewPhoto = {
		kind: 'new'
		key: number
		name: string
		file?: File
		controller: AbortController
		phase: 'queued' | 'preparing' | 'prepare-failed' | 'ready' | 'uploading' | 'upload-failed' | 'staged'
		blob?: Blob
		preview?: string
		progress?: number
		error?: unknown
		id?: string
	}
	type DraftPhoto = StoredPhoto | NewPhoto
	const photoConcurrency = 2
	let {
		journal,
		day,
		today,
		kind,
		entry,
		close,
		saved,
	}: {
		journal: Journal
		day: string
		today: string
		kind: WellnessEntry['kind']
		entry?: WellnessEntry
		close: () => void
		saved: (date: string) => void
	} = $props()
	const original = untrack(() => entry)
	const session = untrack(() => journal.session)
	const life = new AbortController()
	const signal = AbortSignal.any([life.signal, session.signal])
	const latest = createQuery<WellnessRevision>(() => ({
		queryKey: wellnessChangeKey(false, original?.id ?? 0),
		enabled: false,
		gcTime: 0,
	}))
	let stale = $derived(
		!!original && !!latest.data && (latest.data.deleted || latest.data.revision > original.revision),
	)
	const water = untrack(() => kind === 'water')
	let zh = $derived(journal.lang === 'zh-CN')
	let zone = $derived(journal.settings.timezone)
	let audience = $derived(journal.settings.people.filter((p) => p.outgoing !== null).length)
	let category = $state(untrack(() => kind))
	let date = $state(original?.local_day || untrack(() => day))
	let time = $state(untrack(() => timeIn(zone, original?.logged_at)))
	let description = $state(original?.description ?? '')
	let ml = $state<number | undefined>(original?.water_ml ?? 250)
	let kcal = $state<number | undefined>(original?.kcal ?? undefined)
	const originalPhotos = savedPhotoIds(original)
	let photos = $state<DraftPhoto[]>(originalPhotos.map((id) => ({ kind: 'stored', key: id ?? 'legacy', id })))
	const pendingPreparation = new Set<NewPhoto>()
	let photoKey = 0
	let preparing = 0
	let busy = $state(false),
		error = $state('')
	let file = $state<HTMLInputElement>()
	let dirty = $state(false)
	let showDiscard = $state(false)
	let attempt: { fields: string; input: WellnessNew } | undefined
	const submitted = new Set<string>()
	const newPhotos = $derived(photos.filter((photo): photo is NewPhoto => photo.kind === 'new'))
	const uploaded = $derived(newPhotos.filter((photo) => photo.phase === 'staged').length)
	const needsPreparation = $derived(
		newPhotos.some((photo) => ['queued', 'preparing', 'prepare-failed'].includes(photo.phase)),
	)
	const title = $derived(water ? (zh ? '饮水打卡' : 'Log water') : zh ? '记录一餐' : 'Log a meal')
	function requestClose() {
		if (busy) return
		if (dirty) showDiscard = true
		else close()
	}
	$effect(() =>
		journal.nav.guard(
			(leaving) =>
				(!dirty && !busy) ||
				(!leaving && !busy && window.confirm(zh ? '放弃未保存的打卡内容？' : 'Discard this unsaved entry?')),
		),
	)
	function forgetUpload(id: string) {
		// An acknowledged or possibly committed ID must remain usable by the save.
		if (!submitted.has(id) && !session.signal.aborted) void discardPhoto(session, id).catch(() => {})
	}
	function releasePhoto(photo: NewPhoto) {
		pendingPreparation.delete(photo)
		photo.controller.abort()
		if (photo.preview) URL.revokeObjectURL(photo.preview)
		if (photo.id) forgetUpload(photo.id)
	}
	onDestroy(() => {
		life.abort()
		for (const photo of photos) if (photo.kind === 'new') releasePhoto(photo)
	})
	function choose() {
		if (!file || busy || signal.aborted) return
		const selection = Array.from(file.files ?? [])
		file.value = ''
		if (!selection.length) return
		error = ''
		dirty = true
		const first = photos.length
		const additions = selection.map((file): NewPhoto => ({
			kind: 'new',
			key: ++photoKey,
			name: file.name,
			file,
			controller: new AbortController(),
			phase: 'queued',
		}))
		photos = [...photos, ...additions]
		for (const photo of photos.slice(first)) if (photo.kind === 'new') pendingPreparation.add(photo)
		prepareNext()
	}
	function prepareNext() {
		if (signal.aborted) return
		for (const photo of pendingPreparation) {
			if (preparing >= photoConcurrency) return
			pendingPreparation.delete(photo)
			void prepare(photo)
		}
	}
	async function prepare(photo: NewPhoto) {
		if (!photo.file) return
		photo.phase = 'preparing'
		photo.error = undefined
		preparing++
		const photoSignal = AbortSignal.any([signal, photo.controller.signal])
		try {
			const blob = await preparePicture(session, photo.file, photoSignal)
			photoSignal.throwIfAborted()
			photo.blob = blob
			photo.preview = URL.createObjectURL(blob)
			photo.file = undefined
			photo.phase = 'ready'
		} catch (e) {
			if (!photoSignal.aborted) {
				photo.error = e
				photo.phase = 'prepare-failed'
			}
		} finally {
			preparing--
			prepareNext()
		}
	}
	function retryPreparation(photo: NewPhoto) {
		if (photo.phase !== 'prepare-failed') return
		photo.phase = 'queued'
		pendingPreparation.add(photo)
		prepareNext()
	}
	function removePhoto(photo: DraftPhoto) {
		if (busy) return
		if (photo.kind === 'new') releasePhoto(photo)
		photos = photos.filter(({ key }) => key !== photo.key)
		dirty = true
	}
	async function movePhoto(from: number, step: number, button: HTMLButtonElement) {
		const to = from + step
		if (busy || to < 0 || to >= photos.length) return
		const row = button.closest('.wj-photo-draft')
		const items = [...photos]
		;[items[from], items[to]] = [items[to], items[from]]
		photos = items
		dirty = true
		await tick()
		if (row?.isConnected) row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	}
	async function uploadDraftPhotos() {
		const queue = newPhotos.filter((photo) => !photo.id).reverse()
		async function worker() {
			while (!signal.aborted && queue.length) {
				const photo = queue.pop()!
				if (!photo.blob) continue
				photo.phase = 'uploading'
				photo.progress = undefined
				photo.error = undefined
				try {
					const id = await uploadPhoto(session, photo.blob, signal, (sent, total) => {
						if (!signal.aborted && total) photo.progress = Math.min(1, sent / total)
					})
					if (signal.aborted) {
						forgetUpload(id)
						return
					}
					photo.id = id
					photo.phase = 'staged'
				} catch (e) {
					if (signal.aborted) return
					photo.error = e
					photo.phase = 'upload-failed'
				}
			}
		}
		await Promise.all(Array.from({ length: Math.min(photoConcurrency, queue.length) }, worker))
	}
	async function submit(event: SubmitEvent) {
		event.preventDefault()
		if (busy || needsPreparation || stale || signal.aborted) return
		if (!water && !description.trim() && !photos.length) {
			error = zh ? '请写下吃了什么，或添加照片。' : 'Add a photo or describe your meal.'
			return
		}
		if (date === today && time > timeIn(zone) && !original) {
			error = zh ? '请不要选择未来时间。' : 'Choose a time no later than now.'
			return
		}
		busy = true
		error = ''
		let sent: string[] = []
		try {
			const photosChanged =
				photos.length !== originalPhotos.length ||
				photos.some((photo, i) => photo.kind === 'new' || photo.id !== originalPhotos[i])
			if (photosChanged && photos.some((photo) => photo.kind === 'stored' && !photo.id)) {
				error = zh ? '请重新打开打卡以加载原有照片。' : 'Reopen this entry to load the existing photo.'
				return
			}
			await uploadDraftPhotos()
			signal.throwIfAborted()
			if (stale) return
			if (newPhotos.some((photo) => !photo.id)) {
				error = zh
					? '有照片未上传。再次保存可重试，也可以移除失败的照片。'
					: 'Some photos could not upload. Save again to retry or remove the failed photos.'
				return
			}
			const photoIds = photos.map((photo) => photo.id).filter((id): id is string => typeof id === 'string')
			const body: Omit<WellnessNew, 'client_id'> = {
				kind: category,
				description: description.trim(),
				local_time: date + 'T' + time,
				water_ml: water ? ml : 0,
				kcal: water ? null : (kcal ?? null),
				...(photosChanged ? { photo_ids: photoIds } : {}),
			}
			session.check()
			sent = newPhotos.flatMap(({ id }) => (id && !submitted.has(id) ? [id] : []))
			for (const id of sent) submitted.add(id)
			if (original) {
				await wellnessUpdate({
					client: session.client,
					path: { id: original.id },
					body: { ...body, revision: original.revision },
					signal,
				})
			} else {
				const fields = JSON.stringify(body)
				if (attempt?.fields !== fields) attempt = { fields, input: { ...body, client_id: creationKey() } }
				await wellnessCreate({ client: session.client, body: attempt.input, signal })
			}
			signal.throwIfAborted()
			session.check()
			if (!water && (photos.length || originalPhotos.length)) mealFilesChanged(session)
			dirty = false
			busy = false
			saved(date)
		} catch (e) {
			if (signal.aborted) return
			if (e instanceof Failure && e.status < 500) for (const id of sent) submitted.delete(id)
			if (e instanceof Failure && e.detail === 'wellness_photo_unavailable' && newPhotos.length) {
				for (const photo of newPhotos) {
					if (photo.id) forgetUpload(photo.id)
					photo.id = undefined
					photo.phase = 'ready'
				}
				error = zh
					? '暂存的照片已不可用。再次保存可重新上传。'
					: 'Staged photos are no longer available. Save again to upload them again.'
			} else {
				error = explain(e, zh)
			}
		} finally {
			busy = false
		}
	}
</script>

<Modal
	title={original ? (zh ? '编辑打卡' : 'Edit entry') : title}
	lang={journal.lang}
	close={requestClose}
	locked={busy}
	kicker={water ? '01 / HYDRATION' : '02 / MEALS'}
>
	{#if showDiscard}
		<div class="wj-form">
			<p>{zh ? '这次打卡还未保存，确定放弃吗？' : 'Discard your unsaved changes?'}</p>
			<div class="wj-row">
				<button class="wj-btn" onclick={() => (showDiscard = false)}>
					{zh ? '继续编辑' : 'Keep editing'}
				</button>
				<button class="wj-btn danger" onclick={close}>{zh ? '放弃修改' : 'Discard'}</button>
			</div>
		</div>
	{:else}
		<form class="wj-form" id="wj-editor" onsubmit={submit} oninput={() => (dirty = true)}>
			<fieldset disabled={busy}>
				{#if water}
					<label class="wj-field">
						<span>{zh ? '饮水量（毫升）' : 'Amount (mL)'}</span>
						<input type="number" step="1" inputmode="numeric" min="1" max="5000" bind:value={ml} required />
					</label>
					<div class="wj-row">
						{#each [100, 150, 250, 350, 500, 750] as size}
							<button
								type="button"
								class="wj-chip"
								aria-pressed={ml === size}
								onclick={() => {
									ml = size
									dirty = true
								}}
							>
								{size} mL
							</button>
						{/each}
					</div>
				{:else}
					<div class="wj-choice">
						{#each mealKinds as choice}
							<button
								type="button"
								class="wj-chip"
								aria-pressed={category === choice}
								onclick={() => {
									category = choice
									dirty = true
								}}
							>
								{label(choice, zh)}
							</button>
						{/each}
					</div>
				{/if}
				<label class="wj-field">
					<span>
						{water ? (zh ? '备注（选填）' : 'Note (optional)') : zh ? '吃了什么？' : 'What did you eat?'}
					</span>
					<textarea
						rows={water ? 2 : 3}
						bind:value={description}
						maxlength="2000"
						placeholder={water
							? zh
								? '例如，早起一杯温水'
								: 'A glass of water before breakfast'
							: zh
								? '例如，一小碗米饭、半份番茄炒蛋。写下份量，阿罗娜能更好地估算。'
								: 'For example, a small bowl of rice and two scrambled eggs. Portions help Arona estimate calories.'}
					></textarea>
				</label>
				{#if !water}
					<div class="wj-editor-photo">
						<input
							type="file"
							hidden
							multiple
							bind:this={file}
							accept={'image/jpeg,image/png,image/webp,image/gif,image/apng,image/avif,' + cameraAccept}
							onchange={choose}
						/>
						<div class="wj-file-help">
							<div class="wj-row">
								<button type="button" class="wj-btn" onclick={() => file?.click()}>
									<Camera size={17} />{zh ? '添加照片' : 'Add photos'}
								</button>
								{#if photos.length}<small>
										{zh
											? `${photos.length} 张照片`
											: photos.length === 1
												? '1 photo'
												: `${photos.length} photos`}
									</small>{/if}
							</div>
							<small>
								{zh
									? '可多选或分次添加。静态照片自动缩小，动图保留原件。'
									: 'Select several photos or add them in batches. Still photos are resized. Animations stay original.'}
								{photoLimitText(zh)}
								{localize(
									'wellness.photosInDrive',
									zh ? '保存后可在我的网盘找到照片。' : 'Find these photos in your Drive after saving.',
								)}
								{cameraHelp(zh)}
								{#if originalPhotos.length}
									{localize(
										'wellness.removedPhotosStayInDrive',
										zh ? '从打卡移除的照片仍保存在我的网盘。' : 'Photos removed from the entry stay in your Drive.',
									)}
								{/if}
							</small>
						</div>
						{#if photos.length}
							<!-- svelte-ignore a11y_no_noninteractive_tabindex (The photo strip scrolls from the keyboard.) -->
							<div
								class="wj-photo-strip"
								role="region"
								aria-label={zh ? '待保存的餐食照片' : 'Meal photos in this draft'}
								tabindex={photos.length > 1 ? 0 : undefined}
							>
								{#each photos as photo, i (photo.key)}
									<div class="wj-photo-draft">
										{#if photo.kind === 'stored' && original}
											<Photo entry={original} {session} {zh} photoId={photo.id} index={i + 1} small />
											<small>{zh ? '已保存' : 'Saved'}</small>
										{:else if photo.kind === 'new'}
											{#if photo.preview}
												<img
													class="wj-draft-preview"
													src={photo.preview}
													alt={zh ? `待保存的餐食照片 ${i + 1}` : `New meal photo ${i + 1}`}
													loading="lazy"
												/>
											{:else}
												<div class="wj-photo small"><Camera size={19} aria-hidden="true" /></div>
											{/if}
											<small class="wj-photo-name" title={photo.name}>{photo.name}</small>
											{#if photo.phase === 'queued' || photo.phase === 'preparing'}
												<small>{zh ? '正在处理…' : 'Preparing…'}</small>
											{:else if photo.phase === 'prepare-failed'}
												<small role="alert">{photoFailure(photo.error, zh)}</small>
												<button type="button" class="wj-link" onclick={() => retryPreparation(photo)}>
													<RefreshCw size={14} />{zh ? '重试处理' : 'Retry preparation'}
												</button>
											{:else if photo.phase === 'uploading'}
												<progress
													value={photo.progress}
													max={1}
													aria-label={zh ? '照片上传进度' : 'Photo upload progress'}
												></progress>
												<small>
													{photo.progress === 1
														? zh
															? '正在处理上传…'
															: 'Processing upload…'
														: zh
															? '正在上传…'
															: 'Uploading…'}
												</small>
											{:else if photo.phase === 'upload-failed'}
												<small role="alert">{explain(photo.error, zh)}</small>
											{/if}
										{/if}
										<div class="wj-photo-controls">
											{#if photos.length > 1}
												<button
													type="button"
													class="wj-icon"
													disabled={i === 0}
													aria-label={zh ? `前移照片 ${i + 1}` : `Move photo ${i + 1} earlier`}
													onclick={(e) => movePhoto(i, -1, e.currentTarget)}
												>
													<ChevronLeft size={17} />
												</button>
												<span>{i + 1}</span>
												<button
													type="button"
													class="wj-icon"
													disabled={i === photos.length - 1}
													aria-label={zh ? `后移照片 ${i + 1}` : `Move photo ${i + 1} later`}
													onclick={(e) => movePhoto(i, 1, e.currentTarget)}
												>
													<ChevronRight size={17} />
												</button>
											{/if}
											<button
												class="wj-link delete"
												type="button"
												aria-label={zh ? `移除照片 ${i + 1}` : `Remove photo ${i + 1}`}
												onclick={() => removePhoto(photo)}
											>
												<X size={15} />{zh ? '移除' : 'Remove'}
											</button>
										</div>
									</div>
								{/each}
							</div>
						{/if}
						{#if busy && newPhotos.length}
							<small role="status">
								{zh
									? `已上传 ${uploaded} / ${newPhotos.length} 张新照片`
									: `${uploaded} of ${newPhotos.length} new photos uploaded`}
							</small>
						{/if}
					</div>
					<label class="wj-field">
						<span>{zh ? '热量（选填，kcal）' : 'Calories (optional, kcal)'}</span>
						<input
							type="number"
							inputmode="numeric"
							step="1"
							min="1"
							max="99999"
							bind:value={kcal}
							placeholder={zh ? '手填数值优先于阿罗娜的估算' : 'Overrides Arona’s estimate'}
						/>
					</label>
				{/if}
				<div class="wj-pair">
					<label class="wj-field">
						<span>{zh ? '日期' : 'Date'}</span><input
							type="date"
							min="1900-01-01"
							max={today}
							bind:value={date}
							required
						/>
					</label>
					<label class="wj-field">
						<span>{zh ? '时间' : 'Time'}</span><input type="time" bind:value={time} required />
					</label>
				</div>
				<p class="wj-hint">
					{#if audience}<UsersRound size={15} />{zh
							? `对 ${audience} 位指定好友可见`
							: `Shared with ${audience} selected users`}{:else}<LockKeyhole size={15} />{zh
							? '仅自己可见'
							: 'Only me'}{/if} · {zone}
				</p>
				{#if original && !water}<small>
						{zh
							? '修改后保留已有评论，旧版分析不再计入热量。'
							: 'Existing comments stay. Earlier estimates will stop counting toward totals.'}
					</small>{/if}
			</fieldset>
			{#if stale}
				<p class="wj-feedback error" role="alert">
					{latest.data?.deleted
						? zh
							? '阿罗娜已删除这条记录。草稿仍在，请先复制需要的内容。'
							: 'Arona deleted this entry. Your draft is still here. Copy what you need before closing.'
						: zh
							? '阿罗娜已修改这条记录。请复制需要的内容，重新打开最新记录后再编辑。'
							: 'Arona changed this entry. Copy what you need, then reopen the updated log.'}
				</p>
			{:else if error}<p class="wj-feedback error" role="alert">{error}</p>{/if}
		</form>
	{/if}
	{#snippet footer()}
		{#if !showDiscard}
			<button class="wj-btn" onclick={requestClose} disabled={busy}>{zh ? '取消' : 'Cancel'}</button>
			<button
				class="wj-btn solid"
				type="submit"
				form="wj-editor"
				aria-disabled={busy || needsPreparation || stale}
			>
				{#if busy}<RefreshCw class="wj-spin" size={16} />{zh ? '正在保存…' : 'Saving…'}{:else}<Check
						size={17}
					/>{zh ? '保存打卡' : 'Save entry'}{/if}
			</button>
		{/if}
	{/snippet}
</Modal>
