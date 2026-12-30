<script lang="ts">
	import { onDestroy, untrack } from 'svelte'
	import { ArrowRight, Plus, X } from '@lucide/svelte'
	import { draft, prepare, resolve, units, reminderKinds, type Issue, type Moment } from './draft'
	import { calendarTimeLabel, resolveCalendarWallTime } from './calendar'
	import { create } from './service'
	import type { Context, Slot } from './model'
	import Modal from '../drive/Modal.svelte'
	import { projectChoice } from '../settings/preferred'
	let {
		session,
		projects,
		lang,
		slot,
		project,
		zone,
		onclose,
		onopen,
	}: {
		slot: Slot
		project?: number
		zone: string
		onclose: () => void
		onopen: (id: number) => void
	} & Omit<Context, 'nav'> = $props()
	let zh = $derived(lang === 'zh-CN')
	let accessible = $derived(
		projects.filter((p) => p.id && p.id > 0 && !p.is_archived && (p.max_permission ?? 0) >= 1),
	)
	const initial = untrack(() => draft(slot, projectChoice(accessible, session.user.settings, project)))
	const baseline = JSON.stringify(initial)
	let form = $state(initial)
	let busy = $state(false),
		discard = $state(false)
	let dirty = $derived(JSON.stringify(form) !== baseline)
	let issue = $state<Issue | 'failed' | 'unknown'>()
	let direction = $state(-1),
		amount = $state(15),
		unit = $state<keyof typeof units>('minute')
	let anchor = $state<string>('')
	let target = $derived(form.allDay ? 'due_date' : anchor || 'start_date')
	let zoneNames = $derived({
		start_date: zh ? '开始' : 'Start',
		end_date: zh ? '结束' : 'End',
		due_date: zh ? '截止' : 'Due',
	})
	let names = $derived({
		minute: zh ? '分钟' : 'minutes',
		hour: zh ? '小时' : 'hours',
		day: zh ? '天' : 'days',
		week: zh ? '周' : 'weeks',
	})
	let bad = $derived({
		time: zh ? '请填写有效日期。' : 'Enter valid dates.',
		offset: zh
			? '请检查时间。时钟跳过的时间无效，重复的时刻需选择偏移量。'
			: 'Check each time. Skipped times are invalid. Choose an offset for repeated times.',
		order: zh
			? '请检查起止顺序，定时安排的结束必须晚于开始。'
			: 'Check the order. A timed event must end after it starts.',
		repeat: zh
			? '请填写正整数间隔。全天安排请用整天或整周。'
			: 'Use a positive integer interval. All-day events need whole days or weeks.',
		reminders: zh ? '请检查提醒时间和间隔。' : 'Check the reminder time or interval.',
		relative: zh
			? '全天没有具体钟点。请移除相对开始、结束的提醒，或改为定时安排。'
			: 'Remove reminders based on start or end before switching to all day.',
		due: zh ? '相对截止的提醒需要设置截止时间。' : 'Add a due time for reminders based on the deadline.',
		failed: zh
			? '保存失败，请检查项目权限和安排信息。草稿已保留。'
			: 'Save failed. Check project access and dates. Your draft is retained.',
		unknown: zh
			? '未能确认结果，请先检查日历，避免重复创建。'
			: 'Could not confirm the result. Check the calendar before trying again.',
	})
	const life = new AbortController()
	onDestroy(() => life.abort())
	function close() {
		if (!busy) {
			if (dirty) discard = true
			else onclose()
		}
	}
	function unload(e: BeforeUnloadEvent) {
		if (dirty || busy) {
			e.preventDefault()
			e.returnValue = true
		}
	}
	function absolute() {
		if (busy || !form.dates.absolute) return
		const reminder = resolve(form, 'absolute', zone)
		if (!reminder) {
			issue = 'offset'
			return
		}
		if (!form.reminders.some((r) => r.reminder === reminder))
			form.reminders.push({ reminder, relative_period: 0, relative_to: '' })
		form.dates.absolute = ''
		form.offset.absolute = ''
		issue = undefined
	}
	function relative() {
		if (busy) return
		if (!Number.isSafeInteger(amount) || amount < 0 || amount * units[unit] > 315360000) {
			issue = 'reminders'
			return
		}
		if (target === 'due_date' && !form.dates.due) {
			issue = 'due'
			return
		}
		const seconds = direction * amount * units[unit]
		if (!form.reminders.some((r) => r.relative_period === seconds && r.relative_to === target))
			form.reminders.push({ relative_to: target, relative_period: seconds })
		issue = undefined
	}
	async function save() {
		if (busy || !form.title.trim() || !accessible.some((p) => p.id === form.project)) return
		const body = prepare(form, zone)
		if (typeof body === 'string') {
			issue = body
			return
		}
		busy = true
		issue = undefined
		try {
			const id = await create(session, form.project, body, life.signal)
			if (life.signal.aborted || session.signal.aborted) return
			onclose()
			onopen(id)
		} catch (e) {
			if (!life.signal.aborted)
				issue =
					(e as { status?: number })?.status && Number((e as { status: number }).status) < 500
						? 'failed'
						: 'unknown'
		} finally {
			busy = false
		}
	}
</script>

<svelte:window onbeforeunload={unload} />
{#snippet moment(key: Moment, label: string)}
	{const resolution = $derived(resolveCalendarWallTime(form.dates[key], zone))}
	<div class="field">
		<label>
			{label}<input
				type="datetime-local"
				aria-label={label}
				bind:value={form.dates[key]}
				min="1970-01-01T00:00"
				max="9998-12-31T23:59"
				required={key === 'start' || key === 'end'}
				onchange={() => (form.offset[key] = '')}
			/>
		</label>
		{#if resolution.kind === 'ambiguous'}
			<label>
				{zh ? '选择 UTC 偏移量' : 'Select UTC offset'}
				<select
					required
					aria-label={label + ' · ' + (zh ? '选择 UTC 偏移量' : 'Select UTC offset')}
					bind:value={form.offset[key]}
				>
					<option value="">{zh ? '请选择' : 'Select…'}</option>
					{#each resolution.instants as instant}<option value={instant}>
							{calendarTimeLabel(instant, zone, lang, false, true)}
						</option>{/each}
				</select>
			</label>
		{:else if resolution.kind === 'invalid' && form.dates[key]}<span class="issue">
				{zh ? '该时间不存在' : 'Skipped time'}
			</span>{/if}
	</div>
{/snippet}
<Modal {lang} title={zh ? '新建安排' : 'Schedule an event'} kicker={'CAL / ' + zone} {close} locked={busy}>
	{#if accessible.length}
		<form
			id="schedule-form"
			onsubmit={(e) => {
				e.preventDefault()
				save()
			}}
		>
			<fieldset disabled={busy}>
				<label class="field">
					{zh ? '标题' : 'Title'}
					<!-- svelte-ignore a11y_autofocus (The user explicitly opened this dialog.) -->
					<input
						type="text"
						maxlength="250"
						required
						autofocus
						bind:value={form.title}
						placeholder={zh ? '要安排什么？' : 'What are you planning?'}
					/>
				</label>
				<div class="pair">
					<label class="field">
						{zh ? '项目' : 'Project'}<select bind:value={form.project}>
							{#if !accessible.some((p) => p.id === form.project)}
								<option disabled value={form.project}>
									{zh ? '项目不可用，请选择' : 'Unavailable · choose project'}
								</option>
							{/if}
							{#each accessible as p}<option value={p.id}>
									{p.title}{p.id === session.user.settings?.default_project_id
										? zh
											? ' · 默认'
											: ' · Default'
										: ''}
								</option>{/each}
						</select>
					</label>
					<label class="field">
						{zh ? '优先级' : 'Priority'}<select bind:value={form.priority}>
							{#each zh ? ['未设置', '低', '中', '高', '紧急', '立即'] : ['Unset', 'Low', 'Medium', 'High', 'Urgent', 'Immediate'] as text, i}<option
									value={i}
								>
									{text}
								</option>{/each}
						</select>
					</label>
				</div>
				<label class="check">
					<input role="switch" type="checkbox" bind:checked={form.allDay} />{zh ? '全天' : 'All day'}
				</label>
				<div class="pair">
					{#if form.allDay}
						<label class="field">
							{zh ? '开始日期' : 'First day'}<input
								type="date"
								min="1970-01-01"
								max="9998-12-30"
								required
								bind:value={form.first}
							/>
						</label>
						<label class="field">
							{zh ? '最后一天（含当天）' : 'Last day, inclusive'}<input
								type="date"
								min={form.first}
								max="9998-12-30"
								required
								bind:value={form.last}
							/>
						</label>
					{:else}
						{@render moment('start', zh ? '开始时间' : 'Starts')}
						{@render moment('end', zh ? '结束时间' : 'Ends')}
					{/if}
				</div>
				<details>
					<summary>{zh ? '截止时间与备注' : 'Deadline and notes'}</summary>
					{@render moment('due', zh ? '独立截止时间' : 'Due at')}
					<label class="field">
						{zh ? '地点与备注' : 'Location and notes'}<textarea
							rows="3"
							bind:value={form.notes}
							placeholder={zh ? '将保存为任务描述' : 'Saved in the task description'}></textarea>
					</label>
				</details>
				<details>
					<summary>{zh ? '提醒' : 'Reminders'} · {form.reminders.length}</summary>
					<p class="hint">
						{zh
							? '按上方账户时区保存。全天安排可使用准确时间或相对截止的提醒。'
							: 'Uses your account time zone. All-day events support exact or deadline-based reminders.'}
					</p>
					{#each form.reminders as r, i}
						<div class="reminder">
							<span>
								{r.relative_to
									? zoneNames[r.relative_to as keyof typeof zoneNames] +
										' ' +
										((r.relative_period ?? 0) > 0 ? '+' : '') +
										(r.relative_period ?? 0) / 60 +
										(zh ? ' 分钟' : ' min')
									: new Date(r.reminder!).toLocaleString(lang, {
											timeZone: zone,
											dateStyle: 'medium',
											timeStyle: 'short',
										})}
							</span>
							<button
								class="icon-key"
								type="button"
								aria-label={zh ? '移除提醒' : 'Remove reminder'}
								onclick={() => form.reminders.splice(i, 1)}
							>
								<X size={15} />
							</button>
						</div>
					{/each}
					<div class="reminder">
						{@render moment('absolute', zh ? '准确提醒时间' : 'Exact reminder time')}
						<button class="action frame" type="button" disabled={!form.dates.absolute} onclick={absolute}>
							{zh ? '添加提醒' : 'Add reminder'}
						</button>
					</div>
					{#if !form.allDay || form.dates.due}
						<div class="relative">
							<select
								aria-label={zh ? '提醒参照' : 'Reminder anchor'}
								value={target}
								onchange={(e) => (anchor = e.currentTarget.value)}
							>
								{#each reminderKinds.filter((kind) => !form.allDay || kind === 'due_date') as kind}<option
										value={kind}
									>
										{zoneNames[kind]}
									</option>{/each}
							</select>
							<select aria-label={zh ? '提醒方向' : 'Direction'} bind:value={direction}>
								<option value={-1}>{zh ? '提前' : 'Before'}</option><option value={1}>
									{zh ? '之后' : 'After'}
								</option>
							</select>
							<input
								aria-label={zh ? '间隔' : 'Interval'}
								type="number"
								min="0"
								step="1"
								bind:value={amount}
							/>
							<select aria-label={zh ? '提醒单位' : 'Reminder unit'} bind:value={unit}>
								{#each Object.entries(names) as [key, value]}<option value={key}>{value}</option>{/each}
							</select>
							<button
								type="button"
								class="action frame"
								aria-label={zh ? '添加相对提醒' : 'Add relative reminder'}
								onclick={relative}
							>
								<Plus size={16} />
							</button>
						</div>
					{/if}
				</details>
				<details>
					<summary>{zh ? '重复' : 'Repeat'}</summary>
					<select aria-label={zh ? '重复方式' : 'Repeat mode'} bind:value={form.repeat.mode}>
						<option value="none">{zh ? '不重复' : 'Once'}</option>
						<option value="regular">{zh ? '按原定间隔' : 'On schedule'}</option>
						<option value="monthly">{zh ? '每月' : 'Monthly'}</option>
						<option value="after">{zh ? '从完成后开始计算' : 'After completion'}</option>
					</select>
					{#if form.repeat.mode === 'regular' || form.repeat.mode === 'after'}
						<div class="pair">
							<input
								aria-label={zh ? '重复间隔' : 'Repeat interval'}
								type="number"
								min="1"
								step="1"
								bind:value={form.repeat.number}
							/>
							<select aria-label={zh ? '重复单位' : 'Repeat unit'} bind:value={form.repeat.unit}>
								{#each Object.entries(names) as [key, value]}<option value={key}>{value}</option>{/each}
							</select>
						</div>
					{/if}
					<p class="hint">
						{zh
							? '任务完成后才推进日期。日历只显示已保存的安排。'
							: 'Dates advance on completion. The calendar displays saved dates only.'}
					</p>
				</details>
			</fieldset>
		</form>
	{:else}
		<p>
			{zh
				? '暂无可写项目，请先创建项目或申请编辑权限。'
				: 'You need a writable project. Create one or request edit access.'}
		</p>
		<button class="action frame" onclick={() => nav.go('/projects')}>
			{zh ? '查看项目' : 'Open projects'}<ArrowRight class="flow-icon" size={17} />
		</button>
	{/if}
	{#snippet footer()}
		{#if issue}<p role="alert" class="issue">{bad[issue]}</p>{/if}
		{#if discard}
			<p role="alert">{zh ? '要放弃尚未保存的安排吗？' : 'Discard your unsaved changes?'}</p>
			<button class="action" onclick={() => (discard = false)}>{zh ? '继续编辑' : 'Keep editing'}</button>
			<button class="action danger" onclick={onclose}>{zh ? '放弃' : 'Discard'}</button>
		{:else}
			<button class="action" disabled={busy} onclick={close}>{zh ? '取消' : 'Cancel'}</button>
			{#if accessible.length}<button
					class="action highlight"
					disabled={busy || !form.title.trim() || !accessible.some((p) => p.id === form.project)}
					type="submit"
					form="schedule-form"
				>
					{busy ? (zh ? '正在保存…' : 'Saving…') : zh ? '保存安排' : 'Save event'}
				</button>{/if}
		{/if}
	{/snippet}
</Modal>

<style>
	fieldset {
		display: grid;
		min-width: 0;
		padding: 0;
		gap: 12px;
		border: 0;
		margin: 0;
	}
	.pair {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
		gap: 10px;
	}
	details {
		border-top: 1px solid var(--dim);
	}
	details > * + * {
		margin-top: 8px;
	}
	summary {
		cursor: pointer;
		line-height: 1.35;
		padding: 12px 0 2px;
		font-weight: 650;
	}
	.field label {
		display: grid;
		gap: 5px;
	}
	.field :is(select, input, textarea) {
		font-size: 0.875rem;
		min-width: 0;
		color: var(--ink);
		font-weight: 450;
	}
	textarea {
		border: 1px solid var(--line);
		background: var(--surface);
		padding: 10px;
		resize: vertical;
		max-width: 100%;
	}
	.reminder,
	.relative {
		display: flex;
		align-items: end;
		gap: 8px;
		flex-wrap: wrap;
	}
	.reminder span {
		margin-right: auto;
		align-self: center;
	}
	.reminder .field {
		flex: 1 1 11rem;
	}
	.relative :is(input, select) {
		flex: 1 1 5rem;
	}
	p[role='alert'] {
		flex-basis: 100%;
		margin: 0;
	}
</style>
