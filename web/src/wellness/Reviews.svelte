<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowLeft,
		ArrowRight,
		BookMarked,
		CirclePlus,
		LockKeyhole,
		MoonStar,
		RefreshCw,
		Sparkles,
		Trash2,
	} from '@lucide/svelte'
	import { onDestroy, untrack } from 'svelte'
	import { wellnessGenerateReview, wellnessRemoveReview } from '@sdk/sdk.gen'
	import type { WellnessReviewInput, WellnessReviewMeta } from '@sdk/types.gen'
	import { addCalendarDays } from '../calendar/calendar'
	import { creationKey } from '../core/creation'
	import { Failure } from '../core/session'
	import portrait from '../conversations/portrait'
	import Modal from '../drive/Modal.svelte'
	import { reviewDetail, reviewHistory, reviewPreview } from './api'
	import { destination, explain, label, stamp } from './model'
	import {
		periodLabel,
		periodText,
		reviewName,
		periods,
		interval,
		shiftPeriod,
		validInterval,
		type Period,
	} from './reviews'
	import ReviewFacts from './ReviewFacts.svelte'
	import type { Journal } from './types'
	import './reviews.css'

	let { journal, day, today }: { journal: Journal; day: string; today: string } = $props()
	let zh = $derived(journal.lang === 'zh-CN')
	let period = $state<Period>('day')
	let anchor = $state(untrack(() => day))
	let from = $state(untrack(() => addCalendarDays(day, -29)))
	let until = $state(untrack(() => day))
	let includeSleep = $state(false),
		focus = $state('')
	let busy = $state(false),
		error = $state(''),
		confirm = $state<number>()
	let historyPages = $state<number[]>([])
	let live = true
	let pending: { signature: string; body: WellnessReviewInput } | undefined
	onDestroy(() => (live = false))
	let selected = $derived.by(() => {
		const value = Number(journal.nav.url.searchParams.get('review_id'))
		return Number.isSafeInteger(value) && value > 0 ? value : 0
	})
	let span = $derived(interval(period, anchor, today, from, until))
	let range = $derived({ ...span, include_sleep: includeSleep })
	let valid = $derived(validInterval(span.date_from, span.date_until, today))
	const preview = createQuery(() => reviewPreview(journal.session, range, valid && !selected))
	const details = createQuery(() => reviewDetail(journal.session, selected))
	const history = createQuery(() => reviewHistory(journal.session, historyPages.at(-1)))
	let record = $derived(
		selected && details.data?.id === selected && !details.isError ? details.data : undefined,
	)
	let draft = $derived(!selected && valid && !preview.isError ? preview.data : undefined)
	let model = $derived(journal.settings.model?.model)
	let active = $derived(record?.facts ?? draft?.facts)
	let hasEntries = $derived(!!active?.current.recorded_days)
	let prefs = $derived(journal.settings.preferences)
	let allowNext = $derived(period !== 'custom' && shiftPeriod(period, span.date_from, 1) <= today)
	let sheet: HTMLElement
	function open(id: number, replace = false) {
		error = ''
		const target = destination('reviews', day === today ? undefined : day)
		journal.nav.go(target + (id ? '&review_id=' + id : ''), replace)
		sheet?.scrollIntoView({ block: 'start' })
	}
	function select(p: Period) {
		if (p === 'custom' && period !== 'custom') {
			from = span.date_from
			until = span.date_until
		}
		if (p !== 'custom' && period === 'custom' && valid) anchor = until
		period = p
		error = ''
	}
	function step(direction: -1 | 1) {
		const next = shiftPeriod(period, span.date_from, direction)
		if (next > today || next < '1900-01-01') return
		anchor = next
		error = ''
	}
	function rerun(item: WellnessReviewMeta) {
		anchor = item.date_until
		period = item.period
		from = item.date_from
		until = item.date_until
		includeSleep = item.include_sleep
		if (interval(period, anchor, today, from, until).date_until !== until) period = 'custom'
		focus = ''
		open(0)
	}
	async function generate() {
		if (busy || !draft || !valid || !journal.settings.model || !hasEntries || preview.isFetching) return
		const spec = {
			...range,
			period,
			focus: focus.trim(),
			language: zh ? ('zh' as const) : ('en' as const),
			source_digest: draft.source_digest,
			model_binding: journal.settings.model.binding,
		}
		const signature = JSON.stringify(spec)
		if (pending?.signature !== signature) pending = { signature, body: { ...spec, client_id: creationKey() } }
		error = ''
		busy = true
		try {
			const { data } = await wellnessGenerateReview({ client: journal.session.client, body: pending.body })
			journal.session.check()
			pending = undefined
			journal.refresh()
			if (!live) return
			historyPages = []
			focus = ''
			if (!selected) open(data.id)
		} catch (e) {
			if (!live) return
			error = explain(e, zh)
			if (e instanceof Failure) pending = undefined
			if (e instanceof Failure && e.detail === 'wellness_settings_changed') {
				journal.refresh()
			} else if (e instanceof Failure && e.status === 409 && e.detail !== 'wellness_busy') {
				error = zh
					? '生成期间记录有更新，请核对新统计后重试。'
					: 'The entries changed. Check the refreshed figures and try again.'
				await preview.refetch()
			}
		} finally {
			busy = false
		}
	}
	async function remove() {
		if (!confirm || busy) return
		const id = confirm
		busy = true
		error = ''
		try {
			await wellnessRemoveReview({ client: journal.session.client, path: { id } })
			journal.session.check()
			if (!live) return
			confirm = undefined
			historyPages = []
			if (selected === id) open(0, true)
			journal.refresh()
			journal.notice(zh ? '复盘已删除，原始记录保留' : 'Review deleted. Original logs kept.')
		} catch (e) {
			if (live) error = explain(e, zh)
		} finally {
			busy = false
		}
	}
</script>

<div class="wj-reviews" data-reviews>
	<section class="wr-sheet" bind:this={sheet}>
		<header class="wr-heading">
			<div class="wr-byline">
				<img src={portrait} width="42" height="42" alt="" />
				<div>
					<small><LockKeyhole size={12} />{zh ? '仅自己可见' : 'Only me'}</small>
					<h2>{record ? reviewName(record.period, zh) : zh ? '阿罗娜复盘' : 'Review with Arona'}</h2>
				</div>
			</div>
			{#if selected}
				<button class="wj-btn" data-new-review disabled={busy} onclick={() => open(0)}>
					<CirclePlus size={16} />{zh ? '新复盘' : 'New review'}
				</button>
			{:else}
				<a
					href="#review-archive"
					class="wj-link wr-jump"
					onclick={(e) => {
						e.preventDefault()
						document.getElementById('review-archive')?.scrollIntoView({ block: 'start' })
					}}
				>
					<BookMarked size={16} />{zh ? '往期' : 'Archive'}
				</a>
			{/if}
		</header>
		{#if !selected}
			<fieldset disabled={busy} class="wr-select">
				<div class="wr-periods">
					{#each periods as p}
						<button class="wj-chip" aria-pressed={p === period} data-period={p} onclick={() => select(p)}>
							{periodLabel(p, zh)}
						</button>
					{/each}
				</div>
				<div class="wr-selection">
					{#if period === 'custom'}
						<label>
							{zh ? '从' : 'From'}
							<input type="date" data-from min="1900-01-01" max={today} bind:value={from} />
						</label>
						<label>
							{zh ? '至' : 'Through'}
							<input type="date" data-until min="1900-01-01" max={today} bind:value={until} />
						</label>
					{:else}
						<div class="wr-date">
							<button
								aria-label={zh ? '上一时段' : 'Previous period'}
								class="wj-icon"
								disabled={span.date_from <= '1900-01-01'}
								onclick={() => step(-1)}
							>
								<ArrowLeft size={17} />
							</button>
							<input
								type="date"
								min="1900-01-01"
								max={today}
								aria-label={zh ? '定位到日期' : 'Go to date'}
								value={anchor}
								onchange={(e) => {
									if (validInterval(e.currentTarget.value, e.currentTarget.value, today))
										anchor = e.currentTarget.value
								}}
							/>
							<button
								aria-label={zh ? '下一时段' : 'Next period'}
								class="wj-icon"
								disabled={!allowNext}
								onclick={() => step(1)}
							>
								<ArrowRight size={17} />
							</button>
							<button class="wj-chip" onclick={() => (anchor = today)}>{zh ? '本期' : 'Current'}</button>
						</div>
					{/if}
					<label class="wr-sleep-choice">
						<input type="checkbox" bind:checked={includeSleep} data-include-sleep />
						<MoonStar size={15} />{zh ? '纳入睡眠' : 'Include sleep'}
					</label>
				</div>
			</fieldset>
			{#if !valid}
				<p class="wj-feedback error" role="alert">
					{zh
						? '请选过去或今天的日期，起止顺序正确，最多 3,660 天。'
						: 'Choose a valid range through today, up to 3,660 days.'}
				</p>
			{:else if preview.isError}
				<p class="wj-feedback error" role="alert">
					{explain(preview.error, zh)}
					<button class="wj-btn" onclick={() => preview.refetch()}>{zh ? '重新读取' : 'Reload'}</button>
				</p>
			{:else if !draft}
				<div class="wj-placeholder" role="status">
					{zh ? '正在核对本期和上期的记录…' : 'Comparing this period with the previous one…'}
				</div>
			{/if}
		{:else if details.isError}
			<p class="wj-feedback error" role="alert">
				{explain(details.error, zh)}<button class="wj-btn" onclick={() => details.refetch()}>
					{zh ? '重新读取' : 'Reload'}
				</button>
			</p>
		{:else if !record}
			<p role="status">{zh ? '正在读取这份复盘…' : 'Opening the saved review…'}</p>
		{:else}
			<div class="wr-identity">
				<b>{zh ? '阿罗娜' : 'Arona'}</b>
				<span>{record.model}</span>
				<time datetime={record.created_at}>{stamp(record.created_at, journal.settings.timezone, zh)}</time>
			</div>
			<p class="wr-summary" data-review-summary>{record.report.summary}</p>
		{/if}
		{#if active}
			<ReviewFacts
				facts={active}
				{zh}
				open={(date, metric) => journal.nav.go(destination(metric === 'sleep' ? 'sleep' : 'day', date))}
			/>
		{/if}
		{#if record}
			<div class="wr-reading">
				{#each [{ label: zh ? '这一段吃得怎么样' : 'Meals', text: record.report.meals }, { label: zh ? '饮水节奏' : 'Hydration', text: record.report.hydration }, { label: zh ? '睡眠与休息' : 'Sleep and rest', text: record.include_sleep ? record.report.sleep : '' }, { label: zh ? '长期建议' : 'Longer term', text: record.report.outlook }] as part}
					{#if part.text}<section>
							<h3>{part.label}</h3>
							<p>{part.text}</p>
						</section>{/if}
				{/each}
				<section class="wr-actions">
					<h3>{zh ? '接下来可以试试' : 'Things to try'}</h3>
					<ol>
						{#each record.report.actions as action}<li>{action}</li>{/each}
					</ol>
				</section>
				<small>
					{zh
						? '这里保留生成时的统计快照。修改原始记录后，可以按相同时段重新复盘。AI 的建议仅供日常参考。'
						: 'These figures are a snapshot. Start a fresh review after editing a log. AI suggestions are for everyday reference.'}
				</small>
				<div class="wr-overline">
					<button class="wj-btn" data-refresh-review disabled={busy} onclick={() => record && rerun(record)}>
						<RefreshCw size={15} />{zh ? '按同一时段再复盘' : 'Review this period again'}
					</button>
					<button class="wj-link" disabled={busy} data-delete-review onclick={() => (confirm = record?.id)}>
						<Trash2 size={15} />{zh ? '删除这份复盘' : 'Delete review'}
					</button>
				</div>
			</div>
		{:else if draft}
			{#if !hasEntries}
				<div class="wr-empty">
					<strong>{zh ? '这个时段还没有可复盘的记录。' : 'Nothing to review yet.'}</strong>
					<p>
						{zh
							? '先记下一餐或一杯水，也可以选有记录的日期，或勾选睡眠。'
							: 'Log a meal or water, choose another date, or include sleep.'}
					</p>
					<button class="wj-btn" onclick={() => journal.nav.go(destination('day', span.date_until))}>
						{zh ? '去打卡' : 'Add a log'}
					</button>
				</div>
			{:else}
				<label class="wr-focus">
					<b>{zh ? '这次想重点看看什么？' : 'Anything to focus on?'}</b>
					<textarea
						rows="2"
						data-review-focus
						disabled={busy}
						maxlength="600"
						bind:value={focus}
						placeholder={zh
							? '选填，例如工作日和周末的饮食有什么不同？'
							: 'Optional, e.g. how do my weekdays differ from weekends?'}></textarea>
				</label>
				<div class="wr-consent">
					<div>
						<strong>{model || (zh ? '尚未设置默认模型' : 'No default model')}</strong>
						<small>{zh ? '饮食偏好' : 'Preference'} · {label(prefs.preset, zh)}</small>
					</div>
					<p>
						{zh
							? `生成时只发送本人本期和上期的统计、最多 ${draft.facts.sample_count} 条本期餐食文字摘录、偏好和本次重点。照片、评论和睡眠备注不会发送。${includeSleep ? '包含睡眠统计。' : '不包含睡眠。'}`
							: `Only your figures for both periods, up to ${draft.facts.sample_count} meal excerpts, preferences and focus go to your model. No photos, comments or sleep notes. Sleep totals ${includeSleep ? 'included' : 'excluded'}.`}
					</p>
				</div>
				{#if error && !confirm}<p class="wj-feedback error" role="alert">{error}</p>{/if}
				{#if model}
					<button
						class="wj-btn solid wr-generate"
						data-generate-review
						disabled={busy || preview.isFetching}
						onclick={generate}
					>
						<Sparkles size={17} />{busy
							? zh
								? '正在整理，完成后会保存到往期复盘…'
								: 'Preparing and saving your review…'
							: zh
								? '让阿罗娜生成' + reviewName(period, true)
								: 'Ask Arona for a review'}
					</button>
				{:else}
					<button class="wj-btn" onclick={() => journal.nav.go('/user/settings/ai')}>
						{zh ? '设置阿罗娜默认模型' : 'Set up Arona'}
					</button>
				{/if}
			{/if}
		{/if}
	</section>
	<aside class="wr-sheet wr-archive" id="review-archive" data-review-archive>
		<h2><BookMarked size={18} />{zh ? '往期复盘' : 'Saved reviews'}</h2>
		{#if history.isError}
			<button class="wj-btn" onclick={() => history.refetch()}>{zh ? '重新读取' : 'Reload'}</button>
		{:else if !history.data}
			<p role="status">{zh ? '正在读取往期复盘…' : 'Loading reviews…'}</p>
		{:else}
			<div class="wr-index">
				{#each history.data.items as review (review.id)}
					<button
						data-review-id={review.id}
						class={{ active: review.id === selected }}
						disabled={busy}
						onclick={() => open(review.id)}
					>
						<strong>{reviewName(review.period, zh)}</strong>
						<span>{periodText(review)}</span>
						<small>{stamp(review.created_at, journal.settings.timezone, zh)}</small>
					</button>
				{:else}
					<p>
						{zh
							? '每次复盘会保存在这里，方便回看当时的记录与建议。'
							: 'Reviews you create appear here, with the original figures and advice.'}
					</p>
				{/each}
			</div>
			{#if historyPages.length || history.data.more}
				<div class="wr-overline">
					<button class="wj-chip" disabled={!historyPages.length} onclick={() => historyPages.pop()}>
						{zh ? '较新' : 'Newer'}
					</button>
					<button
						class="wj-chip"
						disabled={!history.data.more}
						onclick={() => {
							const last = history.data?.items.at(-1)
							if (last) historyPages.push(last.id)
						}}
					>
						{zh ? '更早' : 'Older'}
					</button>
				</div>
			{/if}
		{/if}
	</aside>
</div>
{#if confirm}
	<Modal
		title={zh ? '删除这份复盘？' : 'Delete this review?'}
		kicker="WELLNESS / REVIEW"
		lang={journal.lang}
		close={() => (confirm = undefined)}
		locked={busy}
	>
		<p>
			{zh
				? '只删除这份分析和统计快照。原始打卡、照片和评论都会保留。'
				: 'The report and its snapshot will be removed. Logs, photos and comments stay.'}
		</p>
		{#if error}<p class="wj-feedback error" role="alert">{error}</p>{/if}
		{#snippet footer()}
			<button class="wj-btn" disabled={busy} onclick={() => (confirm = undefined)}>
				{zh ? '取消' : 'Cancel'}
			</button>
			<button class="wj-btn danger" data-confirm-delete-review disabled={busy} onclick={remove}>
				{zh ? '确认删除' : 'Delete review'}
			</button>
		{/snippet}
	</Modal>
{/if}
