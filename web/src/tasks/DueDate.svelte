<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, tick, untrack } from 'svelte'
	import { ChevronRight, ChevronLeft, X } from '@lucide/svelte'
	import type { Card } from '../board/hierarchy'
	import type { BoardModel } from '../board/model.svelte'
	import { zoneFor, localDate } from '../history/dates'
	import { dateShift, isDay, zoned, type DateKey } from '../views/schedule'
	import { dateLabel, monthGrid, otherMonth, dueOn, dueShortcuts, preferredDueTime } from './due'
	let {
		board,
		task,
		close,
		field = 'due_date',
		confirmSelection = false,
	}: {
		board: BoardModel
		task: Card
		close: () => void
		field?: DateKey
		confirmSelection?: boolean
	} = $props()
	let dialog: HTMLDialogElement
	const zh = $derived(board.props.lang === 'zh-CN')
	const zone = $derived(zoneFor(board.props.timezone))
	const clock = $derived(zoned(zone))
	const allDay = $derived(field !== 'due_date' && !!task.all_day)
	const selected = $derived(clock.draft(task)[field])
	const preferred = $derived(
		field === 'due_date'
			? preferredDueTime(board.props.session?.user.settings?.frontend_settings)
			: undefined,
	)
	const defaultTime = $derived(field === 'start_date' ? '00:00' : (preferred ?? '23:59'))
	const calendarDueTime = $derived(preferred ?? '12:00')
	const today = $derived(localDate(zone))
	const start = $derived(board.props.session?.user.settings?.week_start ?? 1)
	const weekdays = $derived((zh ? '日一二三四五六' : 'Sun Mon Tue Wed Thu Fri Sat').split(zh ? '' : ' '))
	const key = $derived('task:' + task.id)
	const busy = $derived(board.pending.has(key))
	const anchored = $derived(task.reminders?.some((reminder) => reminder.relative_to === field))
	const title = $derived(dateLabel(field, zh))
	let cursor = $state(untrack(() => (isDay(selected.slice(0, 10)) ? selected.slice(0, 10) : today)))
	const days = $derived(monthGrid(cursor, start))
	let staged = $state(untrack(() => confirmSelection))
	let observedDate = $state(untrack(observed))
	let originalTime = $state(untrack(() => selected.slice(11, 16) || defaultTime))
	let proposedDay = $state(untrack(() => selected.slice(0, 10)))
	let proposedTime = $state(untrack(() => originalTime))
	let timeEdited = $state(false)
	let highlightedDay = $derived(staged ? proposedDay : selected.slice(0, 10))
	let timeInput = $state<HTMLInputElement>()
	const quickDays = $derived(dueShortcuts(today, Number(clock.local(new Date().toISOString()).slice(11, 13))))
	let error = $state('')
	let outcome = $state('')
	let outside = false
	function dismiss() {
		if (!busy) close()
	}
	onMount(() => {
		dialog.showModal()
		const block = (event: Event) => {
			if (event.target === dialog || !dialog.contains(event.target as Node)) event.preventDefault()
		}
		const life = new AbortController()
		// Touch browsers synthesize a click after pointerup. Keep it on the backdrop.
		dialog.addEventListener(
			'click',
			(event) => {
				if (outside && event.target === dialog) dismiss()
				outside = false
			},
			{ signal: life.signal },
		)
		for (const name of ['wheel', 'touchmove'])
			document.addEventListener(name, block, { passive: false, capture: true, signal: life.signal })
		return () => {
			life.abort()
			dialog.close()
		}
	})
	function writable() {
		return !busy && !board.mask && !board.props.session?.guest && board.editableDetail(task)
	}
	function observed() {
		if (field === 'due_date') return task.due_date
		return JSON.stringify([
			task.start_date,
			task.end_date,
			task.all_day,
			task.all_day_start,
			task.all_day_end,
		])
	}
	async function enterTime() {
		if (!writable()) return
		observedDate = observed()
		originalTime = selected.slice(11, 16) || defaultTime
		proposedTime = originalTime
		timeEdited = false
		proposedDay = selected.slice(0, 10) || cursor
		error = ''
		staged = true
		await tick()
		if (dialog.isConnected && dialog.open) timeInput?.focus()
	}
	async function save(day: string, fallbackTime?: string) {
		if (!writable() || board.props.detail?.id !== task.id || (!day && (allDay || anchored))) return
		error = ''
		outcome = ''
		if (staged && observed() !== observedDate) {
			error = zh
				? '日期已更新。请关闭并重新打开选择器，查看最新日期。'
				: 'The date changed. Reopen this picker to see the latest date.'
			return
		}
		const timeChanged = staged && proposedTime !== originalTime
		let changes
		if (field === 'due_date') {
			const due_date =
				timeChanged && day
					? clock.utc(day + 'T' + proposedTime)
					: dueOn(clock, day, task.due_date, staged ? proposedTime : (fallbackTime ?? defaultTime))
			if (due_date) changes = due_date === task.due_date || (!day && !selected) ? {} : { due_date }
		} else {
			const draft = clock.draft(task)
			const time = timeChanged ? `T${proposedTime}:00` : selected.slice(10) || `T${defaultTime}:00`
			draft[field] = day && (allDay ? day : day + time)
			if (draft.start_date && draft.end_date && draft.start_date > draft.end_date) {
				error = zh ? '开始日期不能晚于结束日期。' : 'The start must be on or before the end.'
				return
			}
			if (!allDay || (isDay(draft.end_date) && isDay(dateShift(draft.end_date, 1))))
				changes = clock.changes(draft, task)
		}
		if (!changes) {
			error = zh
				? '所选日期的当地时间无效，请选择其他时间。'
				: 'This local time is invalid on the selected date. Choose another time.'
			return
		}
		if (day) cursor = day
		if (!Object.keys(changes).length) {
			if (staged) dismiss()
			return
		}
		const patch = changes
		const result = await board.run(key, () => board.props.onupdate(task, patch), 'saved')
		if (!dialog.isConnected || !dialog.open) return
		if (result && staged) dismiss()
		else if (result) outcome = zh ? '已保存' : 'Saved'
		else error = board.t(board.errors.get(key) ?? 'loadFailed')
	}
	function pick(day: string, fromCalendar = false) {
		const fallbackTime = field === 'due_date' && fromCalendar ? calendarDueTime : undefined
		if (!staged) {
			void save(day, fallbackTime)
			return
		}
		if (!writable()) return
		if (field === 'due_date' && !selected && !timeEdited) proposedTime = fallbackTime ?? defaultTime
		error = ''
		proposedDay = day
		if (day) cursor = day
	}
	function quickKey(event: KeyboardEvent, index: number, day: string) {
		if (
			event.isComposing ||
			event.keyCode === 229 ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.shiftKey
		)
			return
		if (event.key === 'Enter') {
			event.preventDefault()
			if (!event.repeat) {
				pick(day)
				void save(day)
			}
		}
		if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
			event.preventDefault()
			const offset = event.key === 'ArrowUp' ? -1 : 1
			dialog.querySelectorAll<HTMLButtonElement>('[data-quick-date]')[index + offset]?.focus()
		}
	}
	async function move(event: KeyboardEvent) {
		const offset: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
		let to = ''
		if (Object.hasOwn(offset, event.key)) to = dateShift(cursor, offset[event.key])
		else if (event.key === 'PageUp' || event.key === 'PageDown')
			to = otherMonth(cursor, event.key === 'PageUp' ? -1 : 1)
		else return
		event.preventDefault()
		event.stopPropagation()
		if (!isDay(to)) return
		cursor = to
		await tick()
		dialog.querySelector<HTMLButtonElement>('[data-date="' + to + '"]')?.focus()
	}
</script>

<dialog
	bind:this={dialog}
	aria-label={title}
	oncancel={(event) => {
		event.preventDefault()
		dismiss()
	}}
	onpointerdown={(event) => (outside = event.target === dialog)}
	onpointerup={(event) => (outside = outside && event.target === dialog)}
>
	<div class="picker">
		<header>
			<h3>{title}</h3>
			<button class="ba-control" aria-label={board.t('close')} onclick={dismiss} disabled={busy}>
				<X size={17} />
			</button>
		</header>
		{#if staged}
			<div
				class="quick"
				role="group"
				aria-label={localize('input.datepicker.quickSelect', zh ? '快速日期' : 'Quick dates')}
			>
				{#each quickDays as option, index (option.day)}
					<button
						class="ba-control"
						data-quick-date={option.day}
						aria-pressed={option.day === proposedDay}
						disabled={busy}
						onclick={() => pick(option.day)}
						onkeydown={(event) => quickKey(event, index, option.day)}
					>
						{option.title[zh ? 1 : 0]}
					</button>
				{/each}
			</div>
		{/if}
		<div class="value">
			{#if staged}
				<strong>{proposedDay || localize('misc.notSet', zh ? '未设置' : 'Not set')}</strong>
				{#if !allDay}<label>
						{zh ? '时刻' : 'Time'}
						<input
							type="time"
							bind:this={timeInput}
							bind:value={proposedTime}
							disabled={busy}
							oninput={() => {
								timeEdited = true
								if (!proposedDay) proposedDay = cursor
							}}
							onkeydown={(event) => {
								if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
								event.preventDefault()
								if (!event.repeat) void save(proposedDay || cursor)
							}}
						/>
					</label><small>
						{zone}{#if field === 'due_date' && !selected && !timeEdited}
							· {zh ? '日历日期默认为 ' : 'Calendar days default to '}{calendarDueTime}{/if}
					</small>{:else}
					<small>{zh ? '全天，包含首尾两天' : 'All day, including both dates'}</small>
				{/if}
			{:else}
				<strong>
					{selected
						? selected.replace('T', ' ').slice(0, 16)
						: localize('misc.notSet', zh ? '未设置' : 'Not set')}
				</strong>
				<button class="ba-control" onclick={enterTime} disabled={busy}>{zh ? '设置时刻' : 'Set time'}</button>
				<small>
					{zone} · {selected
						? zh
							? '保留时间'
							: 'Keep time'
						: preferred || field !== 'due_date'
							? (zh ? '默认时刻 ' : 'Default time ') + defaultTime
							: zh
								? '日历日期 12:00，快捷日期 23:59'
								: 'Calendar day 12:00, quick date 23:59'}
				</small>
			{/if}
		</div>
		<div class="month">
			<button
				class="ba-control"
				disabled={busy || otherMonth(cursor, -1) === cursor}
				aria-label={localize('input.datepicker.previousMonth', zh ? '上个月' : 'Previous month')}
				onclick={() => (cursor = otherMonth(cursor, -1))}
			>
				<ChevronLeft size={17} />
			</button>
			<strong aria-live="polite">{cursor.slice(0, 7)}</strong>
			<button
				class="ba-control"
				disabled={busy || otherMonth(cursor, 1) === cursor}
				aria-label={localize('input.datepicker.nextMonth', zh ? '下个月' : 'Next month')}
				onclick={() => (cursor = otherMonth(cursor, 1))}
			>
				<ChevronRight size={17} />
			</button>
		</div>
		<div class="days">
			{#each weekdays as _, i}
				<small aria-hidden="true">{weekdays[(start + i) % 7]}</small>
			{/each}
			{#each days as day (day)}
				<button
					class={['day', { other: !day.startsWith(cursor.slice(0, 7)) }]}
					data-date={day}
					tabindex={cursor === day ? 0 : -1}
					aria-current={day === today ? 'date' : undefined}
					aria-pressed={highlightedDay === day}
					aria-label={day}
					aria-disabled={busy}
					disabled={!isDay(day)}
					onkeydown={move}
					onclick={() => pick(day, true)}
				>
					{Number(day.slice(-2))}
				</button>
			{/each}
		</div>
		<div class="actions">
			{#if !staged}
				<button class="ba-control" disabled={busy} onclick={() => pick(today)}>
					{localize('input.datepicker.today', zh ? '今天' : 'Today')}
				</button>
				<button class="ba-control" disabled={busy} onclick={() => pick(dateShift(today, 1))}>
					{localize('input.datepicker.tomorrow', zh ? '明天' : 'Tomorrow')}
				</button>
			{/if}
			<button
				class="ba-control"
				disabled={busy || !highlightedDay || allDay || anchored}
				onclick={() => pick('')}
			>
				{localize('input.datepicker.clear', zh ? '清除日期' : 'Clear date')}
			</button>
		</div>
		{#if allDay}
			<small>{zh ? '在编辑任务中可清除全天排期。' : 'Use Edit task to clear an all-day schedule.'}</small>
		{:else if anchored}<small>
				{zh
					? '请先在编辑任务中移除关联的提醒。'
					: 'Remove linked reminders in Edit task before clearing this date.'}
			</small>{/if}
		{#if error}<span role="alert" class="ba-issue">{error}</span>{/if}
		<footer>
			<span role="status">{busy ? board.t('saving') : outcome}</span>
			{#if staged}
				<button class="ba-control ba-solid" onclick={() => save(proposedDay)} disabled={busy}>
					{localize('misc.confirm', zh ? '确认' : 'Confirm')}
				</button>
			{:else}
				<button class="ba-control ba-solid" onclick={dismiss} disabled={busy}>{zh ? '完成' : 'Done'}</button>
			{/if}
		</footer>
	</div>
</dialog>

<style>
	dialog {
		color: var(--ink);
		background: var(--surface);
		width: min(380px, 100vw);
		max-width: 100vw;
		max-height: 92dvh;
		border: 0;
		border-top: 3px solid currentColor;
		padding: 0;
		overscroll-behavior: contain;
	}
	dialog::backdrop {
		background: #121c2c61;
		touch-action: none;
	}
	.picker {
		display: grid;
		gap: 8px;
		padding: 12px 12px max(12px, env(safe-area-inset-bottom));
		text-align: start;
		font: 500 0.9rem var(--font);
		white-space: normal;
	}
	header,
	.month,
	footer,
	.value,
	.actions {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		flex-wrap: wrap;
	}
	header h3 {
		margin: 0;
		font: 700 1rem var(--font);
	}
	.value {
		padding: 9px 0;
		border-block: 1px solid var(--line);
		font: 500 0.87rem var(--mono);
	}
	.quick {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 4px;
	}
	.quick [aria-pressed='true'] {
		border-color: currentColor;
	}
	.value label {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.value input {
		font: inherit;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line);
		min-block-size: 32px;
	}
	small {
		color: var(--muted);
	}
	.days {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		text-align: center;
		row-gap: 2px;
	}
	.days small {
		padding: 3px 0;
	}
	.day {
		font: 500 0.94rem var(--mono);
		color: var(--ink);
		background: transparent;
		cursor: pointer;
		border: 1px solid transparent;
		padding: 0;
		min-height: 42px;
	}
	.day.other {
		color: var(--muted);
	}
	.day[aria-current='date'] {
		border-color: currentColor;
	}
	.day:hover {
		background: var(--dim);
	}
	.day[aria-pressed='true'] {
		color: var(--hot);
		background: var(--accent);
		font-weight: 750;
	}
	.actions .ba-control {
		flex: 1;
	}
	footer {
		border-top: 1px solid var(--line);
		padding-top: 8px;
	}
	@media (max-width: 600px) {
		dialog {
			position: fixed;
			inset: auto 0 0;
			width: 100vw;
			margin: 0;
		}
		.picker {
			padding-inline: 7px;
			gap: 6px;
		}
		.ba-control {
			min-height: 42px;
			min-width: 42px;
		}
	}
</style>
