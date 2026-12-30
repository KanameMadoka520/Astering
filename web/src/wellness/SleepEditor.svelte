<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { Check, LockKeyhole, MoonStar, RefreshCw, Sun, Sunset } from '@lucide/svelte'
	import { onDestroy, untrack } from 'svelte'
	import { creationKey } from '../core/creation'
	import { wellnessChangeKey, type WellnessRevision } from '../conversations/wellnessChanges'
	import Modal from '../drive/Modal.svelte'
	import { createSleep, updateSleep } from './api'
	import { duration, elapsed, initialTimes, sleepIssue, sleepKinds, sleepLabel } from './sleep'
	import type { Journal, SleepItem, SleepNew } from './types'

	let {
		journal,
		day,
		entry,
		close,
		saved,
	}: {
		journal: Journal
		day: string
		entry?: SleepItem
		close: () => void
		saved: (date: string) => void
	} = $props()
	const original = untrack(() => entry)
	const date = untrack(() => day)
	const zone = original?.timezone ?? untrack(() => journal.settings.timezone)
	const defaults = initialTimes('night', date, zone)
	const icons = { night: MoonStar, nap: Sun, other: Sunset }
	let zh = $derived(journal.lang === 'zh-CN')
	let kind = $state<SleepItem['kind']>(original?.kind ?? 'night')
	let start = $state(original?.start_local ?? defaults.start)
	let end = $state(original?.end_local ?? defaults.end)
	let quality = $state<number | null>(original?.quality ?? null)
	let description = $state(original?.description ?? '')
	let minutes = $derived(elapsed(start, end, zone))
	let changedTimes = false
	let dirty = $state(false),
		discard = $state(false)
	let busy = $state(false),
		error = $state('')
	let alive = true
	let attempt: SleepNew | undefined
	const latest = createQuery<WellnessRevision>(() => ({
		queryKey: wellnessChangeKey(true, original?.id ?? 0),
		enabled: false,
		gcTime: 0,
	}))
	let stale = $derived(
		!!original && !!latest.data && (latest.data.deleted || latest.data.revision > original.revision),
	)
	let changedZone = $derived(!original && zone !== journal.settings.timezone)
	const title = $derived(original ? (zh ? '编辑睡眠记录' : 'Edit sleep log') : zh ? '记录睡眠' : 'Log sleep')
	$effect(() =>
		journal.nav.guard(
			(leaving) =>
				!busy &&
				(!dirty ||
					(!leaving && window.confirm(zh ? '放弃尚未保存的睡眠记录？' : 'Discard this unsaved sleep log?'))),
		),
	)
	onDestroy(() => (alive = false))

	function choose(next: SleepItem['kind']) {
		if (kind === next) return
		kind = next
		dirty = true
		if (!original && !changedTimes) {
			const suggested = initialTimes(kind, date, zone)
			start = suggested.start
			end = suggested.end
		}
	}
	function requestClose() {
		if (busy) return
		if (dirty) discard = true
		else close()
	}
	async function submit(event: SubmitEvent) {
		event.preventDefault()
		if (busy || stale || changedZone) return
		const checked = elapsed(start, end, zone)
		if (typeof checked === 'string') {
			error = sleepIssue(checked, zh)
			return
		}
		const { session, nav } = journal
		const here = nav.url
		const body = { kind, start_local: start, end_local: end, quality, description: description.trim() }
		const current = () => alive && journal.session === session && !session.signal.aborted && nav.url === here
		busy = true
		error = ''
		try {
			if (original) {
				await updateSleep(session, original.id, { ...body, revision: original.revision })
			} else {
				if (
					!attempt ||
					Object.entries(body).some(([key, value]) => attempt?.[key as keyof SleepNew] !== value)
				)
					attempt = { ...body, client_id: creationKey() }
				await createSleep(session, attempt)
			}
			if (!current()) return
			busy = dirty = false
			saved(body.end_local.slice(0, 10))
		} catch (e) {
			if (current()) error = sleepIssue(e, zh)
		} finally {
			busy = false
		}
	}
</script>

<Modal {title} lang={journal.lang} close={requestClose} locked={busy} kicker="SLEEP">
	{#if discard}
		<div class="wj-form">
			<p>{zh ? '放弃尚未保存的睡眠记录？' : 'Discard this unsaved sleep log?'}</p>
			<div class="wj-row">
				<button class="wj-btn" onclick={() => (discard = false)}>{zh ? '继续编辑' : 'Keep editing'}</button>
				<button class="wj-btn danger" onclick={close}>{zh ? '放弃修改' : 'Discard'}</button>
			</div>
		</div>
	{:else}
		<form
			class="wj-form"
			data-sleep-editor
			id="sleep-editor"
			onsubmit={submit}
			oninput={() => {
				dirty = true
				error = ''
			}}
		>
			<fieldset disabled={busy}>
				<div class="choices" role="group" aria-label={zh ? '睡眠类型' : 'Sleep type'}>
					{#each sleepKinds as item}
						{const Icon = $derived(icons[item])}
						<button
							class="wj-chip"
							type="button"
							data-sleep-kind={item}
							aria-pressed={kind === item}
							onclick={() => choose(item)}
						>
							<Icon size={16} />{sleepLabel(item, zh)}
						</button>
					{/each}
				</div>
				<div class="times">
					<label class="wj-field">
						<span>{zh ? '入睡时间' : 'Fell asleep'}</span>
						<input
							type="datetime-local"
							name="start_local"
							min="1900-01-01T00:00"
							required
							bind:value={start}
							oninput={() => (changedTimes = true)}
						/>
					</label>
					<label class="wj-field">
						<span>{zh ? '醒来时间' : 'Woke up'}</span>
						<input
							type="datetime-local"
							name="end_local"
							min="1900-01-01T00:01"
							required
							bind:value={end}
							oninput={() => (changedTimes = true)}
						/>
					</label>
				</div>
				<p class="interval" aria-live="polite">
					{#if typeof minutes === 'number'}
						<strong>{duration(minutes, zh)}</strong> · {zh ? '记在醒来日' : 'Logged on'} {end.slice(0, 10)}
					{:else}
						{zh ? '按醒来的日期归档，单次最长 48 小时。' : 'Logs use the wake date and last up to 48 hours.'}
					{/if}
				</p>
				<div class="wj-field">
					<span>{zh ? '睡眠质量（选填）' : 'Sleep quality (optional)'}</span>
					<div class="choices scores" role="group" aria-label={zh ? '睡眠质量' : 'Sleep quality'}>
						{#each [1, 2, 3, 4, 5] as score}
							<button
								type="button"
								class="wj-chip"
								data-quality={score}
								aria-pressed={quality === score}
								onclick={() => {
									quality = score === quality ? null : score
									dirty = true
								}}
							>
								{score}
							</button>
						{/each}
					</div>
					<small class="scale">
						<span>{zh ? '很差' : 'Poor'}</span>
						{quality ? (zh ? '再点一次取消评分' : 'Tap again to clear') : zh ? '未评分' : 'Unrated'}
						<span>{zh ? '很好' : 'Excellent'}</span>
					</small>
				</div>
				<label class="wj-field">
					<span>{zh ? '备注（选填）' : 'Notes (optional)'}</span>
					<textarea
						rows="2"
						name="description"
						maxlength="1000"
						bind:value={description}
						placeholder={zh ? '例如，夜里醒了一次，早上精神不错' : 'Woke once and felt rested in the morning'}
					></textarea>
				</label>
				<p class="wj-hint"><LockKeyhole size={14} />{zh ? '仅自己可见' : 'Only me'} · {zone}</p>
			</fieldset>
			{#if stale || changedZone}
				<p role="alert" class="wj-feedback error">
					{zh
						? '原记录或时区已变化。草稿仍在，请复制需要的内容后重新打开。'
						: 'The log or time zone changed. Your draft is still here. Copy what you need, then reopen.'}
				</p>
			{:else if error}
				<p role="alert" class="wj-feedback error">{error}</p>
			{/if}
		</form>
	{/if}
	{#snippet footer()}
		{#if !discard}
			<button class="wj-btn" onclick={requestClose} disabled={busy}>{zh ? '取消' : 'Cancel'}</button>
			<button
				class="wj-btn solid"
				data-save-sleep
				type="submit"
				form="sleep-editor"
				disabled={busy || stale || changedZone}
			>
				{#if busy}<RefreshCw size={16} class="wj-spin" />{zh ? '正在保存…' : 'Saving…'}
				{:else}<Check size={16} />{zh ? '保存睡眠记录' : 'Save sleep log'}{/if}
			</button>
		{/if}
	{/snippet}
</Modal>

<style>
	.times {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
		gap: 0.8rem;
	}
	.choices {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 6px;
	}
	.scores {
		grid-template-columns: repeat(5, minmax(0, 1fr));
	}
	.choices .wj-chip {
		min-height: 42px;
		padding-inline: 3px;
	}
	.wj-field .scale {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.4rem;
		text-align: center;
	}
	.scale span {
		font-size: inherit;
	}
	.interval {
		padding: 0.55rem 0.7rem;
		background: var(--paper);
		font-size: 0.84rem;
		border-inline-start: 3px solid var(--blue);
	}
</style>
