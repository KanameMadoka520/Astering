<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, untrack } from 'svelte'
	import { WandSparkles } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import { Failure } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Project, Lang } from '../board/types'
	import type { Clock } from '../views/schedule'
	import Modal from '../drive/Modal.svelte'
	import { frontend } from '../settings/preferred'
	import { draftFrom, fill, pendingDraft, prepare, type Draft, type Entry, type Filters } from './model'
	import { save, refresh } from './service'
	import Find from './Find.svelte'

	let {
		session,
		lang,
		nav,
		projects,
		clock,
		filters,
		row: original,
		active,
		rows,
		labels,
		mode,
		close,
	}: {
		session: Session
		lang: Lang
		nav: Navigation
		projects: Project[]
		clock: Clock
		filters: Filters
		row?: Entry
		active?: Entry | null
		rows: Entry[]
		labels: Map<number, string>
		mode: 'new' | 'edit' | 'delete'
		close: (status?: string) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let row = $state.raw(untrack(() => original))
	let initial = $state.raw<Draft>(
		untrack(() => {
			if (row) return draftFrom(row, clock)
			return {
				task: filters.task,
				project: filters.task ? 0 : filters.project,
				start: clock.local(new Date().toISOString()),
				end: '',
				live: false,
				description: '',
			}
		}),
	)
	let draft = $state<Draft>(untrack(() => ({ ...initial })))
	let unsaved = $state(false)
	let confirmedTimer = $state.raw<Entry>()
	let title = $state(untrack(() => labels.get(initial.task) || ''))
	let action = $state<'confirm' | 'check'>(),
		problem = $state(''),
		busy = $state(false)
	let ready = $derived(!busy && action !== 'check' && (mode === 'delete' || !!draft.task !== !!draft.project))
	let target = $derived(
		row?.project_id
			? projects.find((p) => p.id === row?.project_id)?.title || '#' + row.project_id
			: labels.get(row?.task_id ?? 0) || '#' + row?.task_id,
	)
	onMount(() =>
		nav.guard(
			(quiet) =>
				!busy &&
				(JSON.stringify(initial) === JSON.stringify(draft) ||
					(!quiet &&
						window.confirm(zh ? '离开将放弃当前工时修改，继续吗？' : 'Discard time entry changes?'))),
		),
	)
	function suggest() {
		const preference = frontend(session.user.settings).time_tracking_default_start
		const result = fill(
			rows,
			session.user.id!,
			clock,
			typeof preference === 'string' ? preference : '',
			new Date().toISOString(),
		)
		draft.start = result.start
		draft.end = result.end
	}
	async function apply() {
		if (!ready) return
		const body = mode === 'delete' ? undefined : prepare(draft, clock, new Date().toISOString(), row)
		if (mode !== 'delete' && !body) {
			problem = zh
				? '检查起止时间、时区和夏令时。计时起点不能晚于当前时间。'
				: 'Check times, time zone and daylight transitions. A timer cannot start in the future.'
			return
		}
		if (!row && draft.live && active && !action) {
			confirmedTimer = active
			action = 'confirm'
			return
		}
		problem = ''
		busy = true
		const submitted = { ...draft }
		try {
			const written = await save(session, row, body, action === 'confirm' ? confirmedTimer : active)
			await refresh(session, [row?.task_id ?? 0, submitted.task])
			if (written) {
				const saved = draftFrom(written, clock)
				const newer = pendingDraft(submitted, draft, saved)
				if (newer) {
					initial = saved
					row = written
					draft = newer
					action = undefined
					unsaved = true
					return
				}
			}
			close(
				mode === 'delete'
					? zh
						? '已删除工时。'
						: 'Entry deleted.'
					: zh
						? '已保存工时，请按开始日期查看。'
						: 'Time saved. Find it under its start date.',
			)
		} catch (error) {
			if (error instanceof Failure && [400, 422].includes(error.status)) {
				problem = zh ? '请检查时间和所选项目或任务。' : 'Check the time and selected task or project.'
				action = undefined
			} else {
				action = 'check'
				problem =
					error instanceof Failure && error.status === 412
						? zh
							? '计时器或工时已在别处变更。请关闭并核对最新记录。'
							: 'The timer or entry changed elsewhere. Close and review the updated data.'
						: zh
							? '结果未确认，请核对最新工时和权限。'
							: 'Changes unconfirmed. Verify the list and your access.'
				await refresh(session, [row?.task_id ?? 0, draft.task])
			}
		} finally {
			busy = false
		}
	}
</script>

<Modal
	{lang}
	title={mode === 'delete'
		? zh
			? '删除工时'
			: 'Delete time entry'
		: row
			? zh
				? '编辑工时'
				: 'Edit time entry'
			: localize('timeTracking.logTime', zh
				? '记录工时'
				: 'Log time')}
	kicker={clock.zone}
	locked={busy}
	close={() => close()}
>
	<div class="integration-form">
		{#if mode === 'delete' && row}
			<strong>{target}</strong>
			<p class="notice">
				{clock.local(row.start_time).replace('T', ' ')} · {row.end_time
					? zh
						? '删除后无法撤销。'
						: 'This cannot be undone.'
					: zh
						? '删除会直接丢弃正在计时的工时。'
						: 'Deleting discards the running timer.'}
			</p>
		{:else if action === 'confirm' && confirmedTimer}
			<p class="notice">
				{zh ? '开始新计时会先结束当前计时。' : 'Starting this timer ends the current one.'}
			</p>
			<strong>#{confirmedTimer.id} · {clock.local(confirmedTimer.start_time).replace('T', ' ')}</strong>
		{:else}
			<label class="field">
				{zh ? '归属项目' : 'Book to project'}
				<select
					value={draft.project}
					onchange={(e) => {
						draft.project = Number(e.currentTarget.value)
						if (draft.project) {
							draft.task = 0
							title = ''
						}
					}}
				>
					<option value="0">{zh ? '选择项目或下方任务' : 'Choose a project or a task below'}</option>
					{#each projects as item (item.id)}<option value={item.id}>#{item.id} · {item.title}</option>{/each}
				</select>
			</label>
			<Find
				{session}
				{zh}
				label={zh ? '归属任务' : 'Book to task'}
				value={draft.task ? '#' + draft.task + ' ' + title : ''}
				choose={(id, name) => {
					draft.task = id
					title = name
					if (id) draft.project = 0
				}}
			/>
			<p class="hint">
				{zh
					? '项目和任务只选其一，记录对有相应阅读权限的人可见。'
					: 'Choose either a project or a task. Anyone who can read it can see these entries.'}
			</p>
			{#if !row || !row.end_time}<label class="check">
					<input type="checkbox" disabled={busy} bind:checked={draft.live} />{zh
						? '持续计时，稍后手动停止'
						: 'Run timer and stop it later'}
				</label>{/if}
			<label class="field">
				{zh ? '开始时间' : 'Start time'}<input type="datetime-local" step="1" bind:value={draft.start} />
			</label>
			{#if !draft.live}
				<label class="field">
					{zh ? '结束时间（留空计至现在）' : 'End time (leave blank for now)'}<input
						type="datetime-local"
						step="1"
						bind:value={draft.end}
					/>
				</label>
				{#if !row}
					<button class="action frame" onclick={suggest}>
						<WandSparkles size={16} />{zh ? '补上到现在的工时' : 'Fill until now'}
					</button>
					<small class="hint">
						{zh
							? '起点取本页自己最近结束的工时，未找到时采用个人设置的默认起点。'
							: 'Starts at your latest completed entry on this page or the default in your settings.'}
					</small>
				{/if}
			{/if}
			<label class="field">
				{zh ? '备注' : 'Comment'}<textarea rows="3" bind:value={draft.description}></textarea>
			</label>
		{/if}
		{#if unsaved && !problem}
			<p class="notice" role="status">
				{zh
					? '先前的修改已保存。后续修改仍在草稿中，请确认后再次保存。'
					: 'The earlier changes were saved. Review your newer edits and save again.'}
			</p>
		{/if}
		{#if problem}<p role="alert" class="issue">{problem}</p>{/if}
	</div>
	{#snippet footer()}
		<button
			class="action frame"
			disabled={busy}
			onclick={() => (action === 'confirm' ? (action = undefined) : close())}
		>
			{action === 'confirm' ? (zh ? '返回' : 'Back') : localize('misc.close', zh ? '关闭' : 'Close')}
		</button>
		<button class={['action', mode === 'delete' ? 'danger' : 'solid']} disabled={!ready} onclick={apply}>
			{busy
				? localize('misc.saving', zh
					? '正在保存…'
					: 'Saving…')
				: mode === 'delete'
					? zh
						? '确认删除'
						: 'Delete'
					: draft.live && !row
						? action === 'confirm'
							? zh
								? '切换计时'
								: 'Switch timer'
							: zh
								? '开始计时'
								: 'Start timer'
						: zh
							? '保存工时'
							: 'Save time'}
		</button>
	{/snippet}
</Modal>

<style>
	textarea {
		width: 100%;
		border: 1px solid var(--line);
		padding: 9px;
		resize: vertical;
		min-height: 84px;
		font: inherit;
		color: var(--ink);
		background: var(--surface);
	}
	@media (max-width: 600px) {
		textarea {
			font-size: 1rem;
		}
	}
</style>
