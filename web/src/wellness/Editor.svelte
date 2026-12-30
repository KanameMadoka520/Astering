<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { wellnessChangeKey, type WellnessRevision } from '../conversations/wellnessChanges'
	import { onDestroy, untrack } from 'svelte'
	import { wellnessCreate, wellnessCreatePhoto, wellnessUpdate, wellnessUpdatePhoto } from '@sdk/sdk.gen'
	import type { WellnessEntry, WellnessNew } from '@sdk/types.gen'
	import { Camera, Check, X, LockKeyhole, UsersRound, RefreshCw } from '@lucide/svelte'
	import { creationKey } from '../core/creation'
	import Modal from '../drive/Modal.svelte'
	import { mealKinds } from './trends'
	import { photoFailure } from '../core/photoPreview'
	import { preparePicture } from './photos'
	import { cameraAccept, cameraHelp, photoLimitText } from '../core/cameraPhoto'
	import { explain, label, timeIn } from './model'
	import type { Journal } from './types'
	import Photo from './Photo.svelte'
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
	let image = $state<Blob>()
	let preview = $state('')
	let clear = $state(false)
	let busy = $state(false),
		loading = $state(false),
		error = $state('')
	let file = $state<HTMLInputElement>()
	let photoLife = new AbortController()
	let dirty = $state(false)
	let showDiscard = $state(false)
	let attempt: WellnessNew | undefined
	let attemptPhoto: Blob | undefined
	const existing = $derived(!!original?.has_photo && !clear)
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
	$effect(() => {
		const url = image ? URL.createObjectURL(image) : ''
		preview = url
		return () => {
			if (url) URL.revokeObjectURL(url)
		}
	})
	onDestroy(() => photoLife.abort())
	async function choose() {
		if (!file) return
		const selection = file.files?.[0]
		file.value = ''
		if (!selection) return
		photoLife.abort()
		photoLife = new AbortController()
		const signal = AbortSignal.any([photoLife.signal, journal.session.signal])
		loading = true
		error = ''
		try {
			const data = await preparePicture(journal.session, selection, signal)
			signal.throwIfAborted()
			image = data
			clear = false
			dirty = true
		} catch (e) {
			if (!signal.aborted) error = photoFailure(e, zh)
		} finally {
			if (!signal.aborted) loading = false
		}
	}
	async function submit(event: SubmitEvent) {
		event.preventDefault()
		if (busy || loading || stale) return
		if (!water && !description.trim() && !image && !existing) {
			error = zh ? '请写下吃了什么，或添加照片。' : 'Add a photo or describe your meal.'
			return
		}
		if (date === today && time > timeIn(zone) && !original) {
			error = zh ? '请不要选择未来时间。' : 'Choose a time no later than now.'
			return
		}
		busy = true
		error = ''
		const { session } = journal
		try {
			const body = {
				kind: category,
				description: description.trim(),
				local_time: date + 'T' + time,
				water_ml: water ? ml : 0,
				kcal: water ? null : (kcal ?? null),
			}
			session.check()
			if (stale) return
			if (original) {
				const options = { client: session.client, path: { id: original.id } }
				const entry = { ...body, revision: original.revision }
				if (image)
					await wellnessUpdatePhoto({ ...options, body: { entry: JSON.stringify(entry), file: image } })
				else
					await wellnessUpdate({ ...options, body: { ...entry, clear_photo: !!original.has_photo && clear } })
			} else {
				// Repeat a lost submission only while the fields and selected photo stay unchanged.
				if (
					!attempt ||
					attemptPhoto !== image ||
					Object.entries(body).some(([k, v]) => attempt?.[k as keyof WellnessNew] !== v)
				) {
					attempt = { ...body, client_id: creationKey() }
					attemptPhoto = image
				}
				if (image)
					await wellnessCreatePhoto({
						client: session.client,
						body: { entry: JSON.stringify(attempt), file: image },
					})
				else await wellnessCreate({ client: session.client, body: attempt })
			}
			session.check()
			dirty = false
			busy = false
			saved(date)
		} catch (e) {
			error = explain(e, zh)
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
							bind:this={file}
							accept={'image/jpeg,image/png,image/webp,image/gif,image/apng,image/avif,' + cameraAccept}
							onchange={choose}
						/>
						{#if preview}<img src={preview} alt={zh ? '待保存的餐食照片' : 'New meal photo'} />
						{:else if original && existing}<Photo
								session={journal.session}
								entry={original}
								{zh}
								small
							/>{/if}
						<div class="wj-file-help">
							<div class="wj-row">
								<button type="button" class="wj-btn" disabled={loading} onclick={() => file?.click()}>
									<Camera size={17} />{loading
										? zh
											? '正在处理…'
											: 'Preparing…'
										: preview || existing
											? zh
												? '换照片'
												: 'Replace photo'
											: zh
												? '添加照片'
												: 'Add photo'}
								</button>
								{#if preview || existing}<button
										class="wj-link"
										disabled={loading}
										type="button"
										onclick={() => {
											image = undefined
											clear = true
											dirty = true
										}}
									>
										<X size={15} />{zh ? '移除' : 'Remove'}
									</button>{/if}
							</div>
							<small>
								{zh
									? '静态照片自动缩小，动图保留原件。'
									: 'Still photos are resized. Animations stay original.'}
								{photoLimitText(zh)}
								{cameraHelp(zh)}
							</small>
						</div>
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
			<button class="wj-btn solid" type="submit" form="wj-editor" disabled={busy || loading || stale}>
				{#if busy}<RefreshCw class="wj-spin" size={16} />{zh ? '正在保存…' : 'Saving…'}{:else}<Check
						size={17}
					/>{zh ? '保存打卡' : 'Save entry'}{/if}
			</button>
		{/if}
	{/snippet}
</Modal>
