<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy } from 'svelte'
	import { refreshTaskLists } from '../filters/access'
	import { recordedAt, recordedBy, sameProgress, simpleDaily } from './periods'
	import { createQuery } from '@tanstack/svelte-query'
	import { ChevronLeft, ChevronRight, Check, Save } from '@lucide/svelte'
	import * as api from '@sdk/sdk.gen'
	import type { TaskRoutine, TaskRoutineProgressRequestWritable, TaskRoutineWritable } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import type { Card } from '../board/hierarchy'
	import type { BoardModel } from '../board/model.svelte'
	import { calendarDateAt } from '../calendar/calendar'
	import Modal from '../drive/Modal.svelte'
	import { capabilities } from '../settings/service'
	import RoutineMonth from './RoutineMonth.svelte'
	let {
		session,
		task,
		board,
		writable,
		close,
	}: { session: Session; task: Card; board: BoardModel; writable: boolean; close: () => void } = $props()
	let lang = $derived(board.props.lang),
		zh = $derived(lang === 'zh-CN')
	let section = $state<'status' | 'configure' | 'history'>('status')
	let month = $state(''),
		amount = $state<number>(),
		error = $state(''),
		busy = $state(false),
		notice = $state('')
	let draft = $state<TaskRoutineWritable>(),
		clock = $state('00:00')
	const lifetime = new AbortController()
	onDestroy(() => lifetime.abort())
	const pad = (n: number | undefined) => String(n ?? 0).padStart(2, '0')
	const routine = createQuery(() => {
		const id = task.id
		return {
			queryKey: ['routine', id],
			staleTime: 0,
			queryFn: async ({ signal }) =>
				(await api.taskRoutineRead({ client: session.client, path: { task: id }, signal })).data,
		}
	})
	let r = $derived(routine.data)
	let daily = $derived(r && simpleDaily(r))
	let completed = $derived(r?.completed_period ?? r?.completed_today)
	let completionTime = $derived(completed && recordedAt(lang, r?.completed_at, r?.timezone))
	const blocker = $derived(
		!r?.enabled && (task.done ? 'done' : task.repeat_after || task.repeat_mode ? 'repeat' : undefined),
	)
	let today = $derived((r?.timezone && calendarDateAt(new Date(), r.timezone)) || r?.date || '')
	let newestMonth = $derived(today.slice(0, 7))
	let currentMonth = $derived(month && month <= newestMonth ? month : r?.date?.slice(0, 7) || newestMonth)
	let canGoBack = $derived(currentMonth > '1970-01')
	let canGoForward = $derived(currentMonth < newestMonth)
	const history = createQuery(() => {
		const id = task.id
		const [year, m] = currentMonth.split('-').map(Number)
		return {
			queryKey: ['routine-history', id, year, m],
			enabled: section === 'history' && !!year && !!m,
			queryFn: async ({ signal }) =>
				(
					await api.taskRoutineHistory({
						client: session.client,
						signal,
						path: { task: id },
						query: { year, month: m },
					})
				).data,
		}
	})
	let records = $derived(
		[
			...(history.data?.items ?? []).map((x) => ({
				date: x.date,
				zone: x.timezone,
				completedAt: x.completed_at,
				completedBy: x.completed_by_id,
				amount: 1,
				target: 1,
				unit: '',
				done: true,
			})),
			...(history.data?.periods ?? []).map((x) => ({
				date: x.date,
				zone: x.timezone,
				completedAt: x.completed_at,
				completedBy: x.completed_by_id,
				amount: x.amount,
				target: x.target,
				unit: x.unit,
				done: !!x.completed_at,
			})),
		].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')),
	)
	const dailyPeriods = $derived((history.data?.periods ?? []).filter(({ period }) => period === 'daily'))
	const checkedDays = $derived(
		new Set([
			...(history.data?.items ?? []).flatMap(({ date }) => (date ? [date] : [])),
			...dailyPeriods.flatMap(({ date, completed_at }) => (date && completed_at ? [date] : [])),
		]),
	)
	const monthCompletions = $derived(records.filter((item) => item.done).length)
	let initial = $state.raw<TaskRoutine>()
	let reviewProgress = $state(false)
	let reviewed = $state.raw<TaskRoutine>()
	let progressReadDenied = $state(false)
	const samePeriod = $derived(
		!!reviewed &&
			reviewed.enabled &&
			!reviewed.paused &&
			reviewed.date === initial?.date &&
			reviewed.revision === initial?.revision,
	)
	function inputAmount(next?: number) {
		if (amount === undefined) initial = r
		amount = next
	}
	let pristine = $state('')
	let dirty = $derived(
		section === 'configure'
			? JSON.stringify({ draft, clock }) !== pristine
			: amount !== undefined && amount !== initial?.current_amount,
	)
	function leave(unloading = false) {
		if (busy) return false
		return (
			!dirty ||
			(!unloading && window.confirm(zh ? '放弃尚未保存的打卡修改？' : 'Discard unsaved check-in changes?'))
		)
	}
	$effect(() => board.props.guard?.(leave))
	function dismiss() {
		if (leave()) close()
	}
	function configure(cfg: TaskRoutine) {
		if (!writable || blocker || !leave()) return
		draft = {
			enabled: cfg.revision ? cfg.enabled : true,
			paused: cfg.paused,
			timezone: cfg.timezone,
			period: cfg.period ?? 'daily',
			target: cfg.target ?? 1,
			unit: cfg.unit ?? '',
			revision: cfg.revision ?? 0,
			week_start: cfg.week_start ?? 1,
			month_day: cfg.month_day ?? 1,
		}
		clock = pad(cfg.reset_hour) + ':' + pad(cfg.reset_minute)
		pristine = JSON.stringify({ draft, clock })
		section = 'configure'
		amount = undefined
		reviewProgress = false
		reviewed = undefined
		notice = error = ''
	}
	function select(s: 'status' | 'history') {
		if (!leave()) return
		section = s
		notice = error = ''
		amount = undefined
		reviewProgress = false
		reviewed = undefined
	}
	function shift(delta: number) {
		if (delta < 0 ? !canGoBack : !canGoForward) return
		const [year, m] = currentMonth.split('-').map(Number)
		const date = new Date(Date.UTC(year, m - 1 + delta, 1))
		if (date.getUTCFullYear() >= 1970 && date.getUTCFullYear() <= 9998) month = date.toISOString().slice(0, 7)
	}
	async function refresh() {
		if (session.signal.aborted) return
		void refreshTaskLists(session.cache, task.project_id)
		await Promise.all(
			[
				['task', task.id],
				['routine', task.id],
				['routine-history', task.id],

				['calendar-tasks'],
				['upcoming'],
			].map((queryKey) => session.cache.invalidateQueries({ queryKey })),
		)
	}
	async function verifyProgress() {
		if (!reviewProgress || busy || session.signal.aborted) return
		const id = task.id
		const signal = AbortSignal.any([session.signal, lifetime.signal])
		busy = true
		error = ''
		reviewed = undefined
		try {
			const { data } = await api.taskRoutineRead({ client: session.client, path: { task: id }, signal })
			if (signal.aborted || task.id !== id) return
			session.cache.setQueryData(['routine', id], data)
			progressReadDenied = false
			reviewed = data
		} catch (e) {
			if (signal.aborted || task.id !== id) return
			if (e instanceof Failure && [403, 404].includes(e.status)) {
				progressReadDenied = true
				error = zh ? '此任务的进度已无法读取。' : 'This task’s progress is no longer available.'
			} else {
				error = zh
					? '无法核对当前累计量，请再次读取。'
					: 'Could not check the current total. Try reading again.'
			}
		} finally {
			busy = false
		}
	}
	function resumeProgress() {
		if (!reviewed || busy || !writable) return
		if (!samePeriod) amount = undefined
		initial = reviewed
		reviewed = undefined
		reviewProgress = false
		error = ''
	}
	async function save() {
		if (busy || !writable || blocker || !r?.date || (section === 'status' && reviewProgress)) return
		busy = true
		notice = error = ''
		const opts = {
			path: { task: task.id },
			client: session.client,
			signal: AbortSignal.any([session.signal, lifetime.signal]),
		}
		let submittedProgress = false
		try {
			if (section === 'configure' && draft) {
				const [reset_hour, reset_minute] = clock.split(':').map(Number)
				if (
					!draft.timezone?.trim() ||
					!Number.isSafeInteger(draft.target) ||
					!draft.target ||
					draft.target < 1 ||
					!Number.isInteger(reset_hour) ||
					!Number.isInteger(reset_minute) ||
					(draft.period === 'monthly' && !draft.month_day)
				) {
					error = zh ? '请检查时间、时区和目标。' : 'Check time, time zone and target.'
					return
				}
				await api.taskRoutineUpdate({
					...opts,
					body: { ...draft, timezone: draft.timezone.trim(), reset_hour, reset_minute },
				})
			} else if (
				section === 'status' &&
				Number.isSafeInteger(amount) &&
				amount !== undefined &&
				amount >= 0
			) {
				if (!sameProgress(initial, r)) {
					reviewProgress = true
					error = zh
						? '本期或累计量已变，请核对后继续。'
						: 'The period or total changed. Check the current total before continuing.'
					return
				}
				const info = await session.cache.fetchQuery(capabilities(session))
				if (!writable || opts.signal.aborted || task.id !== opts.path.task) return
				if (!r?.date || !sameProgress(initial, r)) {
					reviewProgress = true
					return
				}
				const body: TaskRoutineProgressRequestWritable & {
					expected_current_amount?: number
					expected_completed_at?: string
				} = { date: r.date, amount, revision: r.revision ?? 0 }
				if ('routine_progress_guards' in info && info.routine_progress_guards === true) {
					if (r.current_amount === undefined || !r.completed_at) {
						reviewProgress = true
						return
					}
					body.expected_current_amount = r.current_amount
					body.expected_completed_at = r.completed_at
				}
				submittedProgress = true
				await api.taskRoutineProgress({ ...opts, body })
			} else return
			await refresh()
			section = 'status'
			month = ''
			draft = undefined
			amount = undefined
			notice = zh ? '已保存' : 'Saved'
		} catch (e) {
			if (opts.signal.aborted || task.id !== opts.path.task) return
			if (
				submittedProgress &&
				(!(e instanceof Failure) || [403, 404, 409].includes(e.status) || e.status >= 500)
			) {
				reviewProgress = true
				if (e instanceof Failure && [403, 404].includes(e.status)) {
					error = zh
						? '目前无法保存此任务的进度。'
						: 'This task’s progress could not be saved with your access.'
				} else if (e instanceof Failure && e.status === 409) {
					error = zh
						? '这次累计量未保存。请核对当前累计量后继续。'
						: 'This total was not saved. Check the current total before continuing.'
				} else {
					error = zh
						? '无法确认这次累计量。请先核对当前累计量。'
						: 'Could not confirm this total. Check the current total first.'
				}
				return
			}
			error =
				e instanceof Failure && e.status === 409
					? zh
						? '本期或设置已变，请重新读取再操作。'
						: 'Period or settings changed. Reload before continuing.'
					: e instanceof Failure && e.code === 20004
						? zh
							? '已有提醒超出了最短周期，请先调整任务提醒。'
							: 'A reminder no longer fits the shortest period. Adjust reminders first.'
						: zh
							? '请核对时区、任务状态和权限，刷新后再试。'
							: 'Check time zone, status and access, then reload.'
		} finally {
			busy = false
		}
	}
</script>

<Modal
	{lang}
	close={dismiss}
	locked={busy}
	title={zh ? '周期打卡' : 'Periodic check-ins'}
	kicker={task.identifier || '#' + task.id}
>
	<nav>
		<button
			class="action"
			disabled={busy || reviewProgress}
			aria-pressed={section === 'status'}
			onclick={() => select('status')}
		>
			{zh ? '本期' : 'Current'}
		</button>
		<button
			class="action"
			disabled={!r || busy || progressReadDenied}
			aria-pressed={section === 'history'}
			onclick={() => select('history')}
		>
			{zh ? '历史' : 'History'}
		</button>
		{#if writable}
			<button
				class="action"
				disabled={!r || busy || !!blocker || progressReadDenied}
				aria-pressed={section === 'configure'}
				onclick={() => r && configure(r)}
			>
				{localize('navigation.settings', zh ? '设置' : 'Settings')}
			</button>
		{/if}
	</nav>
	{#if routine.isError}
		<button class="action" onclick={() => routine.refetch()}>
			{zh ? '未能加载，重试' : 'Retry loading'}
		</button>
	{:else if r}
		{#if section === 'configure' && draft && writable && !blocker}
			<form
				id="routine-settings"
				onsubmit={(e) => {
					e.preventDefault()
					void save()
				}}
			>
				<div class="choices">
					<label>
						<input type="checkbox" bind:checked={draft.enabled} />
						{zh ? '启用周期打卡' : 'Enable check-ins'}
					</label>
					<label>
						<input type="checkbox" disabled={!draft.enabled} bind:checked={draft.paused} />
						{zh ? '暂停打卡' : 'Pause'}
					</label>
				</div>
				<div class="fields">
					<label class="field">
						{zh ? '周期' : 'Period'}<select bind:value={draft.period}>
							<option value="daily">{zh ? '每天' : 'Daily'}</option><option value="weekly">
								{zh ? '每周' : 'Weekly'}
							</option><option value="monthly">{zh ? '每月' : 'Monthly'}</option>
						</select>
					</label>
					<label class="field">
						{zh ? '重置时间' : 'Reset at'}<input type="time" required bind:value={clock} />
					</label>
					{#if draft.period === 'weekly'}
						<label class="field">
							{zh ? '每周起始日' : 'Start day'}<select bind:value={draft.week_start}>
								{#each [1, 2, 3, 4, 5, 6, 0] as day}<option value={day}>
										{new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' }).format(
											Date.UTC(2023, 0, 1 + day),
										)}
									</option>{/each}
							</select>
						</label>
					{:else if draft.period === 'monthly'}
						<label class="field">
							{zh ? '每月起始日' : 'Day of month'}<input
								type="number"
								min="1"
								max="31"
								required
								bind:value={draft.month_day}
							/>
						</label>
					{/if}
					<label class="field">
						{zh ? '打卡时区' : 'Time zone'}<input
							required
							maxlength="100"
							list="routine-zones"
							bind:value={draft.timezone}
						/>
					</label>
					<datalist id="routine-zones">
						{#each Intl.supportedValuesOf?.('timeZone') ?? ['Asia/Shanghai', 'UTC'] as tz}<option value={tz}
							></option>{/each}
					</datalist>
					<label class="field">
						{zh ? '每期目标' : 'Target per period'}<input
							type="number"
							min="1"
							max="9007199254740991"
							required
							bind:value={draft.target}
						/>
					</label>
					<label class="field">
						{zh ? '单位' : 'Unit'}<input
							bind:value={draft.unit}
							maxlength="40"
							placeholder={zh ? '如 次、页、分钟' : 'sessions, pages, min'}
						/>
					</label>
				</div>
				{#if simpleDaily(draft, clock)}
					<p>{zh ? '每天打卡一次即可。每天在所选时区的午夜重置。' : 'Just one check-in a day. It resets at midnight in the selected time zone.'}</p>
				{/if}
				<p>
					{zh
						? '项目成员共用进度。修改时区、周期或目标后，旧记录保留在历史中。短月按月末重置。'
						: 'Progress is shared. A new schedule, zone or goal keeps past history. Short months use their final day.'}
				</p>
			</form>
		{:else if section === 'history'}
			<div class="period">
				<button
					class="icon-key"
					aria-label={localize('input.datepicker.previousMonth', zh ? '上个月' : 'Previous month')}
					aria-disabled={!canGoBack}
					onclick={() => shift(-1)}
				>
					<ChevronLeft size={16} />
				</button>
				<b class="digits" aria-live="polite">{currentMonth}</b>
				<button
					class="icon-key"
					aria-label={localize('input.datepicker.nextMonth', zh ? '下个月' : 'Next month')}
					aria-disabled={!canGoForward}
					onclick={() => shift(1)}
				>
					<ChevronRight size={16} />
				</button>
				<button class="action" onclick={() => (month = '')}>{zh ? '返回本期' : 'Back to this period'}</button>
			</div>
			{#if history.isError}
				<button class="action" onclick={() => history.refetch()}>
					{zh ? '重试读取历史' : 'Retry history'}
				</button>
			{:else if history.data}
				<div class="stats">
					<div>{zh ? '本月达标' : 'This month'}<b>{monthCompletions}</b></div>
					<div>{zh ? '累计达标' : 'Total completed'}<b>{history.data.total_checkins}</b></div>
					<div>{zh ? '连续达标' : 'Streak'}<b>{history.data.current_streak}</b></div>
					<div>{zh ? '最长连续' : 'Best streak'}<b>{history.data.longest_streak}</b></div>
				</div>
				{#if r.period === 'daily' || checkedDays.size || dailyPeriods.length}
					<RoutineMonth
						month={currentMonth}
						{today}
						weekStart={session.user.settings?.week_start ?? 1}
						checked={checkedDays}
						{lang}
					/>
				{/if}
				<p>
					{zh
						? '按周期开始月份展示，连续达标按当前规则计算。'
						: 'Grouped by start month. Streaks use the current schedule.'}
				</p>
				{#each records as item}
					{const when = $derived(recordedAt(lang, item.completedAt, item.zone))}
					<div class="line" data-date={item.date}>
						<time datetime={item.date}>{item.date}</time><strong>
							{item.amount} / {item.target}
							{item.unit}
						</strong>
						{#if item.done}
							<Check size={16} aria-label={zh ? '达标' : 'Completed'} />
						{:else}
							<small>{zh ? '未达标' : 'Below target'}</small>
						{/if}
						<small class="recorded">
							{#if when}<time datetime={item.completedAt}>{when}</time>{' · '}
							{/if}{item.zone || 'UTC'}
							{#if item.done}
								· {recordedBy(zh, session.user.id, item.completedBy)}{/if}
						</small>
					</div>
				{:else}<p>{zh ? '这个月没有打卡记录' : 'No check-ins this month'}</p>{/each}
			{:else}<p role="status">{zh ? '正在读取记录…' : 'Loading records…'}</p>{/if}
		{:else if blocker && writable}
			<p role="status">
				{#if blocker === 'done'}
					{zh
						? '先关闭面板并在任务中选择「重新打开」，再启用周期打卡。'
						: 'Close this panel and select Reopen on the task before enabling check-ins.'}
				{:else}
					{zh
						? '先在「编辑任务」中将重复方式设为「不重复」，再启用周期打卡。'
						: 'Set Recurrence to Never in Edit task before enabling check-ins.'}
				{/if}
			</p>
		{:else if progressReadDenied}
			{#if amount !== undefined}
				<p>{zh ? `你的未提交累计量是 ${amount}。` : `Your unsent total was ${amount}.`}</p>
			{/if}
		{:else if r.enabled}
			<div class="meter" role="group" aria-label={zh ? '本期打卡' : 'Current check-in'}>
				{#if daily}
					<b>{#if r.paused}{zh ? '已暂停' : 'Paused'}
						{:else if completed}{zh ? '今天已打卡' : 'Checked in today'}
						{:else}{zh ? '今天尚未打卡' : 'Not checked in today'}{/if}</b>
				{:else}
					<b>{r.current_amount ?? 0} / {r.target} {r.unit}</b>
					<span>{r.paused ? (zh ? '已暂停' : 'Paused') : completed ? (zh ? '已达标' : 'Complete') : (zh ? '进行中' : 'Active')}</span>
					<progress max={r.target || 1} value={r.current_amount || 0} aria-label={zh ? '完成量' : 'Progress'}></progress>
				{/if}
				{#if completed}
					<small class="completion">
						{#if completionTime}<time datetime={r.completed_at}>{completionTime}</time> · {r.timezone} · {/if}
						{recordedBy(zh, session.user.id, r.completed_by_id)}
					</small>
				{/if}
				{#if r.next_reset_at}
					<small>{zh ? '下次重置' : 'Next reset'} · <time datetime={r.next_reset_at}>{r.next_reset_at.slice(0, 16).replace('T', ' ')}</time> · {r.timezone}</small>
				{/if}
			</div>
			{#if writable && !r.paused}
				<form
					id="routine-settings"
					onsubmit={(e) => {
						e.preventDefault()
						void save()
					}}
				>
					<label class="field">
						{zh ? '本期累计量' : 'Recorded total'}<input
							type="number"
							required
							min="0"
							max="9007199254740991"
							disabled={busy || reviewProgress}
							placeholder={String(r.current_amount ?? 0)}
							bind:value={() => amount, inputAmount}
						/>
					</label>
					<p>
						{zh
							? '输入本期的最新总量。输入 0 可清空本期进度。'
							: 'Enter the new total for this period. Use 0 to clear progress.'}
					</p>
				</form>
			{/if}
		{:else}
			<p>
				{zh
					? '打卡只记录本期进度，任务会留在原栏目。适合每日阅读、每周巡检等固定安排。'
					: 'Keep the task in its column and record progress each period. Useful for reading or weekly reviews.'}
			</p>
			{#if writable}<button class="action highlight" onclick={() => configure(r!)}>
					{zh ? '设置周期' : 'Set up'}
				</button>{/if}
		{/if}
	{:else}<p role="status">{localize('misc.loading', zh ? '正在加载…' : 'Loading…')}</p>{/if}
	{#if error}<p role="alert">{error}</p>{/if}
	{#if reviewProgress}
		{#if reviewed}
			<p role="status">
				{zh
					? `${reviewed.date} 开始的周期，当前已保存 ${reviewed.current_amount ?? 0}。`
					: `The period starting ${reviewed.date} has a saved total of ${reviewed.current_amount ?? 0}.`}
			</p>
		{/if}
		<button class="action" disabled={busy} onclick={verifyProgress}>
			{zh ? '核对当前累计量' : 'Check current total'}
		</button>
		{#if reviewed && writable}
			<button class="action" disabled={busy} onclick={resumeProgress}>
				{samePeriod
					? zh
						? '保留我的输入并继续编辑'
						: 'Keep my entry and continue editing'
					: zh
						? '丢弃旧输入并开始新记录'
						: 'Discard old entry and start again'}
			</button>
		{/if}
	{:else if error}
		<button
			class="action"
			onclick={async () => {
				if (!leave()) return
				section = 'status'
				amount = undefined
				error = ''
				await refresh()
			}}
		>
			{zh ? '重新读取' : 'Reload'}
		</button>
	{/if}
	{#if notice}<p role="status">{notice}</p>{/if}
	{#snippet footer()}
		<button class="action" disabled={busy} onclick={dismiss}>{zh ? '关闭面板' : 'Close panel'}</button>
		{#if writable && !blocker && (section === 'configure' || (section === 'status' && r?.enabled && !r.paused))}
			<button
				form="routine-settings"
				disabled={busy || (section === 'status' && (!dirty || reviewProgress))}
				class="action highlight"
			>
				<Save size={16} />{busy ? (localize('misc.saving', zh ? '正在保存…' : 'Saving…')) : zh ? '保存打卡' : 'Save changes'}
			</button>
		{/if}
	{/snippet}
</Modal>

<style>
	nav,
	.choices,
	.meter,
	.line,
	.period {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
	}
	nav {
		border-bottom: 1px solid var(--line);
		margin-bottom: 14px;
	}
	nav button[aria-pressed='true'] {
		box-shadow: inset 0 -3px var(--blue);
		color: var(--blue);
	}
	.completion {
		flex-basis: 100%;
	}
	.period,
	.line,
	.meter {
		justify-content: space-between;
	}
	.meter {
		padding: 14px;
		background: var(--dim);
		margin-block: 12px;
	}
	.meter b {
		font-size: 1.55rem;
		font-variant-numeric: tabular-nums;
	}
	.meter small,
	.line small,
	p {
		color: var(--muted);
	}
	.fields,
	.stats {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 12px;
		margin: 12px 0;
	}
	.stats {
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 4px;
	}
	.stats div {
		padding: 8px;
		background: var(--dim);
		font-size: 0.8rem;
	}
	.stats b {
		display: block;
		font-size: 1.4rem;
	}
	p,
	.meter,
	.line {
		line-height: 1.6;
		overflow-wrap: anywhere;
	}
	p[role='alert'] {
		color: var(--error);
	}
	.line {
		padding: 8px 0;
		border-bottom: 1px solid var(--line);
	}
	.recorded {
		flex-basis: 100%;
	}
	.choices label {
		min-height: 40px;
		display: flex;
		align-items: center;
		gap: 6px;
	}
	@media (max-width: 440px) {
		.fields {
			grid-template-columns: 1fr;
		}
		.stats {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	.period button[aria-disabled='true'] {
		opacity: 0.6;
	}
	@media (pointer: coarse) {
		nav button,
		.period button {
			min-height: 44px;
		}
	}
</style>
