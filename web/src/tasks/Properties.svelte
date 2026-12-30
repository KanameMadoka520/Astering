<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import type { Property } from '../board/shortcut'
	import { onMount, tick, untrack } from 'svelte'
	import { BellPlus, Trash2, Star, CalendarDays, Repeat, FileText, SlidersHorizontal } from '@lucide/svelte'
	import type { Card } from '../board/hierarchy'
	import type { BoardModel } from '../board/model.svelte'
	import { dateKeys, dateShift, zoned } from '../views/schedule'
	import { dateLabel, preferredDueTime } from './due'
	import { fields } from '../views/filters'
	import Modal from '../drive/Modal.svelte'
	import Palette from '../editor/Palette.svelte'
	import {
		changes,
		initialize,
		newReminder,
		period,
		priorities,
		setReminderTime,
		switchDay,
		units,
		type Issue,
	} from './properties'
	let {
		board,
		task,
		close,
		startAt,
	}: { startAt?: Property; board: BoardModel; task: Card; close: () => void } = $props()
	let panel: HTMLFieldSetElement
	onMount(() => {
		if (!startAt) return
		const selector = {
			due: '.dates [data-due]',
			color: 'button.swatch[aria-pressed=true], button.swatch',
			priority: 'select',
			reminder: '.add',
		}[startAt]
		void tick().then(() => {
			if (!panel?.isConnected || !panel.closest('dialog[open]')) return
			const field = panel.querySelector<HTMLElement>(selector)
			field?.focus({ preventScroll: true })
			field?.scrollIntoView({ block: 'center', behavior: 'instant' })
		})
	})
	const original = untrack(() => task)
	const clock = zoned(untrack(() => board.props.timezone) || 'UTC')
	const initial = initialize(original, clock)
	let form = $state(structuredClone(initial))
	let lang = $derived(board.props.lang),
		zh = $derived(lang === 'zh-CN'),
		n = $derived(zh ? 0 : 1)
	const offsetLabel = $derived(
		new Intl.DateTimeFormat(lang, {
			timeZone: clock.zone,
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hourCycle: 'h23',
			timeZoneName: 'shortOffset',
		}),
	)
	const reminderOnly = $derived(startAt === 'reminder')
	let key = $derived('task:' + task.id),
		busy = $derived(board.pending.has(key))
	let delta = $derived(changes(form, original, clock))
	let dirty = $derived(typeof delta === 'string' || Object.keys(delta).length > 0)
	let discard = $state(false)
	let error = $derived(board.errors.get(key))
	let invalid = $derived(typeof delta === 'string' ? delta : undefined)
	const writable = $derived(board.editableDetail(task) && !board.props.paused)
	const issues: Record<Issue, string[]> = {
		range: [
			'检查起止时间，避开夏令时跳过或重复的时刻。',
			'Check dates and avoid skipped or ambiguous wall times.',
		],
		delay: [
			'请填入有效间隔，最长 3650 天。全天任务用整天重复。',
			'Use a positive interval up to 3650 days. All-day tasks repeat in whole days.',
		],
		reminder: [
			'请检查提醒时间，偏移量限 3650 天内。',
			'Check the reminder time or enter an offset within 3650 days.',
		],
		duplicate: ['两条提醒时间相同，请移除重复项。', 'Remove duplicate reminders.'],
		missing: ['请先设置提醒所依据的时间，或选固定时间。', 'Set the referenced date or choose a fixed time.'],
		progress: ['进度应为 0 到 100 之间的整数。', 'Enter a whole percentage from 0 to 100.'],
	}
	const names = [
		['周', 'weeks'],
		['天', 'days'],
		['小时', 'hours'],
		['分钟', 'minutes'],
		['秒', 'seconds'],
	]
	const presets = [
		{ seconds: 86400, label: ['每天', 'Every day'] },
		{ seconds: 604800, label: ['每周', 'Every week'] },
		{ seconds: 30 * 86400, label: ['每 30 天', 'Every 30 days'] },
	]
	const reminderPresets = [
		{ seconds: 0, label: ['准时', 'At the scheduled time'] },
		{ seconds: 7200, label: ['提前 2 小时', '2 hours before'] },
		{ seconds: 86400, label: ['提前 1 天', '1 day before'] },
		{ seconds: 3 * 86400, label: ['提前 3 天', '3 days before'] },
		{ seconds: 7 * 86400, label: ['提前 7 天', '7 days before'] },
		{ seconds: 30 * 86400, label: ['提前 30 天', '30 days before'] },
	]
	function tomorrow(value: string) {
		const now = clock.local(new Date().toISOString())
		const preferred = preferredDueTime(board.props.session?.user.settings?.frontend_settings)
		const time = value.slice(11) || (preferred || '12:00') + ':00'
		return dateShift(now.slice(0, 10), 1) + 'T' + time
	}
	function repeatOnSchedule(seconds: number) {
		form.mode = 0
		form.repeat = period(seconds)
	}
	async function save() {
		if (!writable || busy || !dirty || typeof delta === 'string') return
		const patch = $state.snapshot(delta)
		const ok = await board.run(key, () => board.props.onupdate(original, patch), 'saved')
		if (ok) close()
	}
	function dismiss() {
		if (!busy) {
			if (dirty) discard = true
			else close()
		}
	}
</script>

{#snippet reminders()}
	<h3>
		<BellPlus size={17} />{localize('task.attributes.reminders', zh ? '提醒' : 'Reminders')} · {form.reminders
			.length}
		<small>{clock.zone}</small>
	</h3>
	{#each form.reminders as r, i (r)}
		{const relative = $derived(dateKeys.find((key) => key === r.anchor))}
		<div class="remind">
			<div class="summary">
				<select
					aria-label={(zh ? '提醒依据 ' : 'Reminder type ') + (i + 1)}
					bind:value={r.anchor}
					onchange={(e) => {
						if (e.currentTarget.value === 'routine_period_end') r.sign = -1
					}}
				>
					<option value="">{zh ? '固定时间' : 'Fixed time'}</option>
					{#each dateKeys as k}<option value={k} disabled={form.allDay && k !== 'due_date'}>
							{fields[k][n]}
						</option>{/each}
					{#if task.routine?.revision || r.anchor === 'routine_period_end'}<option value="routine_period_end">
							{zh ? '打卡周期结束' : 'End of check-in period'}
						</option>{/if}
				</select>
				<button
					class="icon-key"
					aria-label={(zh ? '删除提醒 ' : 'Delete reminder ') + (i + 1)}
					onclick={() => form.reminders.splice(i, 1)}
				>
					<Trash2 size={16} />
				</button>
			</div>
			{#if r.anchor}
				{#if relative}
					<div class="presets" role="group" aria-label={zh ? '提醒预设' : 'Reminder presets'}>
						{#each reminderPresets as preset}
							<button
								class="ba-control"
								type="button"
								aria-label={preset.seconds === 0
									? preset.label[n]
									: zh
										? dateLabel(relative, zh) + preset.label[n]
										: preset.label[n] + ' ' + dateLabel(relative, zh)}
								aria-pressed={r.amount * r.unit * r.sign === -preset.seconds}
								onclick={() => Object.assign(r, period(preset.seconds), { sign: -1 })}
							>
								{preset.label[n]}
							</button>
						{/each}
					</div>
				{/if}
				<div class="triple">
					<select aria-label={zh ? '提醒方向' : 'Direction'} bind:value={r.sign}>
						<option value={-1}>{zh ? '提前' : 'Before'}</option><option
							value={1}
							disabled={r.anchor === 'routine_period_end'}
						>
							{zh ? '延后' : 'After'}
						</option>
					</select>
					<input
						aria-label={zh ? '提醒间隔' : 'Offset'}
						type="number"
						min="0"
						step="1"
						bind:value={r.amount}
					/>
					<select aria-label={zh ? '提醒单位' : 'Offset unit'} bind:value={r.unit}>
						{#each units as unit, j}<option value={unit}>{names[j][n]}</option>{/each}
					</select>
				</div>
				{#if r.anchor === 'routine_period_end'}
					<p class="reminder-hint">
						{zh ? '仅在本期尚未达标时提醒。' : 'Reminds you only if the period target has not been reached.'}
					</p>
				{/if}
			{:else}
				{const instants = $derived(clock.instants(r.at))}
				<div class="presets">
					<button class="ba-control" type="button" onclick={() => setReminderTime(r, tomorrow(r.at), clock)}>
						{localize('input.datepicker.tomorrow', zh ? '明天' : 'Tomorrow')}
					</button>
				</div>
				<input
					type="datetime-local"
					aria-label={zh ? '提醒时间' : 'Reminder time'}
					step="1"
					bind:value={() => r.at, (value) => setReminderTime(r, value, clock)}
				/>
				{#if instants.length > 1}
					<label class="field">
						{zh ? '这个时刻出现多次，请选 UTC 偏移量。' : 'This local time occurs more than once. Choose a UTC offset.'}
						<select
							aria-label={(zh ? '提醒时间的 UTC 偏移量 ' : 'Reminder time UTC offset ') + (i + 1)}
							bind:value={r.selectedInstant}
						>
							<option value="">{zh ? '请选择' : 'Select an offset'}</option>
							{#each instants as instant (instant)}
								<option value={instant}>{offsetLabel.format(new Date(instant))}</option>
							{/each}
						</select>
					</label>
				{:else if r.at && !instants.length && r.at !== clock.local(r.originalInstant)}
					<p class="reminder-hint">{zh ? '这个本地时间不存在。' : 'This local time does not exist.'}</p>
				{/if}
			{/if}
		</div>
	{/each}
	<button class="action add" onclick={() => form.reminders.push(newReminder(form, clock))}>
		<BellPlus size={15} />{zh ? '添加提醒' : 'Add reminder'}
	</button>
{/snippet}

<Modal
	title={reminderOnly
		? localize('task.attributes.reminders', zh ? '提醒' : 'Reminders')
		: localize('project.list.editTask', zh ? '编辑任务' : 'Edit task')}
	kicker={'TASK / ' + (task.identifier || '#' + task.id)}
	{lang}
	close={dismiss}
	locked={busy}
	wide={!reminderOnly}
>
	<div class="summary">
		<strong>{task.title}</strong>{#if !reminderOnly && !board.props.session?.guest}
			<button
				class="action"
				disabled={busy}
				aria-pressed={form.favorite}
				onclick={() => (form.favorite = !form.favorite)}
			>
				<Star size={16} fill={form.favorite ? 'currentColor' : 'none'} />{form.favorite
					? zh
						? '已收藏'
						: 'In favorites'
					: zh
						? '收藏'
						: 'Favorite'}
			</button>{/if}
	</div>
	<fieldset
		bind:this={panel}
		disabled={busy || !writable}
		class={reminderOnly ? 'layout reminders-only' : 'layout'}
	>
		{#if !reminderOnly}
			<section>
				<h3><SlidersHorizontal size={17} />{zh ? '任务属性' : 'Properties'}</h3>
				<div class="pair">
					<label class="field">
						{fields.priority[n]}<select bind:value={form.priority}>
							{#each priorities(zh) as name, i}<option value={i}>
									{i} · {name}
								</option>{/each}
						</select>
					</label>
					<div class="progress">
						<label class="field">
							{zh ? '进度（%）' : 'Progress (%)'}<input
								type="number"
								min="0"
								max="100"
								step="1"
								bind:value={form.progress}
							/>
						</label>
						<button class="action" disabled={!form.progress} onclick={() => (form.progress = 0)}>
							{zh ? '清除' : 'Clear'}
						</button>
					</div>
				</div>
				<Palette
					bind:color={form.color}
					name={localize('task.attributes.color', zh ? '任务颜色' : 'Task color')}
					{lang}
				/>
				<h3>
					<FileText size={17} />{localize('task.attributes.description', zh ? '任务描述' : 'Description')}
				</h3>
				{#await openView('tasks/AttachmentEditor', () => import('./AttachmentEditor.svelte'))}
					<p class="hint" role="status">{zh ? '正在打开编辑器…' : 'Loading editor…'}</p>
				{:then editor}
					<editor.default
						session={board.props.session}
						task={original}
						{lang}
						label={localize('task.attributes.description', zh ? '任务描述' : 'Description')}
						initial={initial.description}
						change={(html) => (form.description = html)}
						disabled={busy}
					/>
				{:catch}
					<p class="notice">
						{zh
							? '编辑器未载入，原描述将保留。'
							: 'The editor is unavailable. The original description will be kept.'}
					</p>
				{/await}
			</section>
			<section>
				<h3><CalendarDays size={17} />{zh ? '排期' : 'Schedule'} <small>{clock.zone}</small></h3>
				<label class="check">
					<input
						type="checkbox"
						checked={form.allDay}
						onchange={(e) => switchDay(form, e.currentTarget.checked, clock)}
					/>{zh ? '全天，包含首尾两天' : 'All day, including both dates'}
				</label>
				<div class="dates">
					{#each dateKeys as k}
						<label class="field">
							{fields[k][n]}
							{#if form.allDay && k !== 'due_date'}
								<input type="date" min="1970-01-01" max="9998-12-30" bind:value={form.dates[k]} />
							{:else}
								<input
									type="datetime-local"
									data-due={k === 'due_date' ? '' : undefined}
									step="1"
									min="1970-01-01T00:00:00"
									max="9998-12-31T23:59:59"
									bind:value={form.dates[k]}
								/>
							{/if}
						</label>
					{/each}
				</div>
				{#if !task.routine?.enabled}
					<h3><Repeat size={17} />{zh ? '完成后' : 'After completion'}</h3>
					<div class="presets" role="group" aria-label={zh ? '重复周期预设' : 'Recurrence presets'}>
						{#each presets as preset}
							<button
								class="ba-control"
								type="button"
								aria-pressed={form.mode === 0 && form.repeat.amount * form.repeat.unit === preset.seconds}
								onclick={() => repeatOnSchedule(preset.seconds)}
							>
								{preset.label[n]}
							</button>
						{/each}
					</div>
					<label class="field">
						{localize('task.repeat.mode', zh ? '重复方式' : 'Recurrence')}
						<select bind:value={form.mode}>
							<option value={-1}>{zh ? '不重复' : 'Never'}</option>
							<option value={0}>
								{zh ? '按原排期重复，跳过已过期的周期' : 'Repeat on schedule, skipping missed intervals'}
							</option>
							<option value={1}>{zh ? '每月同日，短月取月末' : 'Monthly, clamped to month end'}</option>
							<option value={2}>{zh ? '从完成时开始计时' : 'Delay from completion'}</option>
						</select>
					</label>
					{#if form.mode === 0 || form.mode === 2}
						<div class="pair">
							<label class="field">
								{zh ? '间隔' : 'Interval'}<input
									type="number"
									min="1"
									step="1"
									bind:value={form.repeat.amount}
								/>
							</label>
							<label class="field">
								{zh ? '单位' : 'Unit'}<select bind:value={form.repeat.unit}>
									{#each units as unit, i}<option value={unit}>{names[i][n]}</option>{/each}
								</select>
							</label>
						</div>
					{/if}
				{/if}
				{@render reminders()}
			</section>
		{:else}
			<section>{@render reminders()}</section>
		{/if}
	</fieldset>
	{#snippet footer()}
		<div class="actions">
			{#if discard}
				<p role="alert">{zh ? '放弃未保存的修改？' : 'Discard your edits?'}</p>
				<button class="action" onclick={close}>{zh ? '放弃修改' : 'Discard'}</button>
				<button class="action solid" onclick={() => (discard = false)}>
					{zh ? '继续编辑' : 'Keep editing'}
				</button>
			{:else}
				{#if invalid || error}<p class="critical" role="alert">
						{invalid ? issues[invalid][n] : error ? board.t(error) : ''}
					</p>{/if}
				<button class="action" disabled={busy} onclick={dismiss}>{board.t('cancel')}</button>
				<button class="action solid" disabled={busy || !writable || !dirty || !!invalid} onclick={save}>
					{board.t(busy ? 'saving' : 'save')}
				</button>
			{/if}
		</div>
	{/snippet}
</Modal>

<style>
	.presets {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.presets button[aria-pressed='true'] {
		color: var(--blue);
		border-color: currentColor;
	}
	@media (pointer: coarse) {
		.presets button {
			min-height: 44px;
		}
	}
	fieldset,
	section,
	h3,
	p {
		min-width: 0;
		margin: 0;
		padding: 0;
		border: none;
	}
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr);
		gap: clamp(16px, 3vw, 34px);
		margin-top: 14px;
	}
	.layout.reminders-only {
		grid-template-columns: minmax(0, 1fr);
	}
	.reminder-hint {
		color: var(--muted);
		font-size: 0.875rem;
	}
	section,
	.dates,
	.remind {
		display: grid;
		align-content: start;
		gap: 12px;
	}
	.summary,
	.progress,
	.actions,
	h3 {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.summary {
		justify-content: space-between;
	}
	.summary strong {
		font-size: 1rem;
		text-wrap: pretty;
		min-width: 0;
	}
	.summary button {
		flex: none;
	}
	.pair,
	.triple {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
	}
	.triple {
		grid-template-columns: 1.2fr 1fr 1.15fr;
	}
	.triple > * {
		min-width: 0;
	}
	.progress {
		align-items: flex-end;
	}
	.progress button {
		min-height: 38px;
		flex-shrink: 0;
	}
	h3 {
		margin-top: 5px;
		border-top: 1px solid var(--ink);
		padding: 11px 0 0;
		font-size: 0.95rem;
		flex-wrap: wrap;
	}
	small {
		margin-left: auto;
		color: var(--muted);
		font-weight: 500;
		overflow-wrap: anywhere;
	}
	.actions {
		width: 100%;
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	p {
		margin-inline-end: auto;
		line-height: 1.45;
	}
	.remind {
		background: var(--paper);
		padding: 10px;
	}
	.add {
		justify-self: start;
	}
	.layout :global(input),
	.layout :global(select) {
		min-width: 0;
		box-sizing: border-box;
		color: var(--ink);
	}
	@media (max-width: 760px) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (max-width: 480px) {
		.pair {
			grid-template-columns: 1fr;
		}
		.progress label {
			flex: 1;
		}
		.layout :global(input),
		.layout :global(select) {
			font-size: 16px;
		}
		.triple {
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		}
	}
</style>
