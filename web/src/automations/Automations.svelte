<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { tick, onMount, untrack } from 'svelte'
	import {
		CalendarClock,
		Plus,
		Bell,
		Play,
		ArrowLeft,
		ChevronLeft,
		ChevronRight,
		Pause,
		Trash2,
		Pencil,
		History,
		Orbit,
		ArrowUpRight,
		RotateCw,
		Search,
	} from '@lucide/svelte'
	import type { Automation, AutomationRun, Project } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import Modal from '../drive/Modal.svelte'
	import Editor from './Editor.svelte'
	import Scope from './Scope.svelte'
	import { templates, describe, status, stamp, runFailure, runFeedback, toggleSpec } from './model'
	import * as api from './api'
	import { scheduleCreation } from './creation'
	import { beginRun, manualRuns, settleRun } from './manualRuns'
	import './control.css'
	let {
		lang,
		session,
		nav,
		projects,
	}: { lang: Lang; session: Session; nav: Navigation; projects: Project[] } = $props()
	let zh = $derived(lang === 'zh-CN')
	let id = $derived((nav.url.pathname.split('/')[2] ?? '').toLowerCase())
	let q = $state(''),
		term = $state(''),
		page = $state(1),
		rpage = $state(1)
	let editing = $state.raw<Automation>(),
		removing = $state.raw<Automation>()
	let busy = $state(false),
		loading = $state(''),
		err = $state(''),
		message = $state(''),
		selected = $state('')
	let confirmedRun = $state.raw<AutomationRun>()
	const pending = $derived(manualRuns(session))
	const creation = $derived(scheduleCreation(session))
	const retry = $derived(pending.get(id))
	let hidden = $state(false)
	let dispatch = $state<HTMLElement>()
	let log = $state<HTMLElement>()
	let openedOnce = false
	let historyTitle = $state<HTMLHeadingElement>()
	const directory = createQuery(() => api.list(session, page, term))
	const detail = createQuery(() => api.read(session, id))
	const history = createQuery(() => api.history(session, id, rpage))
	const receipt = createQuery(() => api.receipt(session, id, selected))
	let row = $derived(detail.data)
	let unconfirmedRun = $derived(retry && !busy && row?.id === id)
	let isRunning = $derived(
		row?.last_status === 'running' || history.data?.items?.some((v) => v.status === 'running'),
	)
	onMount(() => {
		const change = () => (hidden = document.hidden)
		change()
		document.addEventListener('visibilitychange', change)
		const release = nav.guard(() => !busy)
		return () => {
			document.removeEventListener('visibilitychange', change)
			release()
		}
	})
	$effect(() => {
		const search = q.trim()
		const handle = setTimeout(() => {
			term = search
			page = 1
		}, 220)
		return () => clearTimeout(handle)
	})
	$effect(() => {
		void id
		void session
		// New scroll containers already start at the top. Only reset retained
		// containers on route changes, without tracking element bindings.
		if (openedOnce) {
			untrack(() => {
				if (dispatch) dispatch.scrollTop = 0
				if (log) log.scrollTop = 0
			})
		}
		openedOnce = true
		selected = ''
		rpage = 1
		editing = removing = undefined
		err = message = ''
		confirmedRun = undefined
	})
	$effect(() => {
		const confirmed = confirmedRun
		if (!confirmed?.id || confirmed.finished) return
		const runId = confirmed.id
		// A later read may complete this receipt. Only take results for the same
		// run, and keep a finished result when its history page is changed.
		const updated = [receipt.data, ...(history.data?.items ?? [])].find(
			(item) => item?.id === runId && (item.finished || (!confirmed.status && item.status)),
		)
		if (updated) confirmedRun = updated
	})
	$effect(() => {
		if (directory.data && page > 1) page = Math.min(page, directory.data.total_pages || 1)
		if (history.data && rpage > 1) rpage = Math.min(rpage, history.data.total_pages || 1)
	})
	$effect(() => {
		// A notification for a plan deleted elsewhere can arrive with an old
		// directory cache. Check the directory before the user returns to it.
		if (detail.error instanceof Failure && detail.error.status === 404)
			untrack(() => void directory.refetch({ cancelRefetch: false }))
	})
	$effect(() => {
		if (hidden || busy || editing || removing) return
		const active = isRunning || directory.data?.items?.some((i) => i.last_status === 'running')
		const timer = setInterval(
			() => {
				void api.refresh(session)
			},
			active ? 1800 : 45000,
		)
		return () => clearInterval(timer)
	})
	async function saved(result: Automation) {
		const owner = session
		editing = undefined
		q = term = ''
		page = 1
		await tick()
		if (owner !== session || owner.signal.aborted) return
		nav.go('/automations/' + result.id)
		await tick()
		if (owner !== session || owner.signal.aborted) return
		message = zh ? '计划已保存' : 'Schedule saved'
		await api.refresh(owner)
	}
	function openExisting(result: Automation) {
		if (!result.id || session.signal.aborted) return
		const owner = session
		editing = undefined
		void tick().then(() => {
			if (owner === session && !owner.signal.aborted) nav.go('/automations/' + result.id)
		})
	}
	function focusHistory() {
		historyTitle?.focus({ preventScroll: true })
		historyTitle?.scrollIntoView({ block: 'start', inline: 'nearest' })
	}
	async function act(a: Automation, kind: 'run' | 'toggle' | 'remove') {
		if (!a.id || busy || a.id !== id || session.signal.aborted) return
		if (kind === 'run' && isRunning && !retry) return
		const target = a.id
		const owner = session
		const retrying = kind === 'run' && manualRuns(owner).has(target)
		const attempt = kind === 'run' ? beginRun(owner, target, a.revision) : undefined
		err = message = ''
		confirmedRun = undefined
		busy = true
		loading = kind
		try {
			if (kind === 'remove') {
				await api.erase(session, a)
				removing = undefined
				manualRuns(owner).delete(target)
				busy = false
				nav.go('/automations', true)
				if (directory.data?.items?.length === 1 && page > 1) page--
			} else if (kind === 'toggle') {
				const body = toggleSpec(a)
				await api.save(session, body, a)
				message = body.enabled
					? zh
						? '定时执行已开启'
						: 'Schedule resumed'
					: zh
						? '已暂停后续执行。正在执行的任务会继续。'
						: 'Future runs paused. Active runs continue.'
			} else if (attempt) {
				const run = await api.run(owner, a, attempt.request, attempt.revision)
				settleRun(owner, target, attempt)
				if (owner !== session || target !== id) return
				rpage = 1
				selected = run.id!
				confirmedRun = run
			}
		} catch (e) {
			if (owner !== session || owner.signal.aborted || target !== id) return
			removing = undefined
			if (attempt && e instanceof Failure) {
				const invalid = e.status === 400 || e.status === 422
				if (invalid && retrying) {
					// A restored server can reject this replay's format without knowing the first outcome.
					err = zh
						? '当前服务器无法确认原执行。请查看历史记录，再重试同一次运行。'
						: 'The current server cannot confirm the original run. Check the history before retrying.'
					return
				}
				if (
					invalid ||
					e.status === 404 ||
					(e.status === 409 &&
						(e.detail === 'automation_run_receipt_expired' || e.detail === 'automation_changed'))
				) {
					settleRun(owner, target, attempt)
				}
			}
			err = api.error(e, zh)
		} finally {
			busy = false
			loading = ''
			if (!owner.signal.aborted) await api.refresh(owner)
		}
	}
</script>

{#snippet pager(current: number, pages: number, go: (n: number) => void)}
	{#if pages > 1}<div class="pages">
			<button
				class="icon-key"
				aria-label={localize('misc.previous', zh ? '上一页' : 'Previous')}
				disabled={current <= 1}
				onclick={() => go(current - 1)}
			>
				<ChevronLeft size={17} />
			</button>
			<span class="digits">{current}/{pages}</span>
			<button
				class="icon-key"
				aria-label={localize('misc.next', zh ? '下一页' : 'Next')}
				disabled={current >= pages}
				onclick={() => go(current + 1)}
			>
				<ChevronRight size={17} />
			</button>
		</div>{/if}
{/snippet}
<div class={['dispatch drive-ui', { opened: !!id }]} bind:this={dispatch}>
	<div class="head">
		<div class="caption">
			<small class="digits">AT / 08　PROGRAM</small>
			<h1>{zh ? '自动化' : 'Automations'}</h1>
		</div>
		{#if id}
			<button class="action frame back" onclick={() => nav.go('/automations')}>
				<ArrowLeft size={16} />{zh ? '所有计划' : 'Schedules'}
			</button>
		{/if}
		<button
			class="action highlight"
			data-new
			disabled={busy}
			onclick={() => {
				editing = {}
			}}
		>
			<Plus size={18} />{creation.has('pending')
				? zh
					? '核对待确认的计划'
					: 'Review pending schedule'
				: zh
					? '新建计划'
					: 'New schedule'}
		</button>
	</div>
	<div class="station">
		<aside>
			<div class="find">
				<Search size={17} /><input
					type="search"
					bind:value={q}
					aria-label={zh ? '按名称搜索' : 'Search by title'}
					placeholder={zh ? '搜索计划' : 'Find schedules'}
					maxlength="120"
				/>
				<button class="icon-key" aria-label={zh ? '刷新' : 'Refresh'} onclick={() => api.refresh(session)}>
					<RotateCw size={16} />
				</button>
			</div>
			{#if directory.isError}<p role="alert" class="notice">{api.error(directory.error, zh)}</p>
			{:else if directory.isPending}<p role="status" class="notice">
					{zh ? '正在读取计划…' : 'Loading schedules…'}
				</p>
			{:else if directory.data?.items?.length}
				<div class="directory">
					{#each directory.data.items as a (a.id)}
						<button
							class="record"
							aria-current={a.id === id ? 'page' : undefined}
							onclick={() => nav.go('/automations/' + a.id)}
						>
							<span class="mark">
								{#if a.kind === 'agent'}<Orbit size={19} />{:else}<Bell size={18} />{/if}
							</span>
							<span>
								<b>{a.title}</b><small>{describe(a, zh)} · {a.timezone}</small>
								<small class={{ signal: a.last_status === 'running' }}>
									{a.last_status === 'running'
										? status(a.last_status, zh)
										: a.enabled
											? a.next_run
												? (zh ? '下次 ' : 'Next ') + stamp(a.next_run, a.timezone, zh)
												: zh
													? '已结束'
													: 'Ended'
											: zh
												? '已暂停'
												: 'Paused'}
								</small>
							</span>
							<ChevronRight size={15} />
						</button>
					{/each}
				</div>
				{@render pager(page, directory.data.total_pages ?? 0, (n) => (page = n))}
			{:else}<p class="notice">
					{term
						? zh
							? '没有匹配的计划'
							: 'No matches'
						: zh
							? '还没有计划。可以从模板开始。'
							: 'No schedules yet. Start with a template.'}
				</p>{/if}
		</aside>
		<section class="log" bind:this={log}>
			{#if unconfirmedRun}
				<div class={['notice', 'history-notice', { critical: !!err }]}>
					<p role={err ? 'alert' : 'status'}>{err || api.unconfirmed(zh)}</p>
					<button class="action frame" data-show-run-history onclick={focusHistory}>
						{zh ? '查看执行历史' : 'View run history'}
					</button>
				</div>
			{:else if err}<p role="alert" class="notice critical">{err}</p>
			{:else if message}<p role="status" class="notice">{message}</p>
			{:else if confirmedRun}<p role="status" class="notice">{runFeedback(confirmedRun.status, zh)}</p>{/if}
			{#if !id}
				<div class="poster">
					<div>
						<small class="digits">
							AT / {session.user.settings?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone}
						</small>
						<h2>{zh ? '把重复的事交给时间' : 'Set a rhythm'}</h2>
						<p>
							{zh
								? '定时提醒自己，或让阿罗娜在指定时间处理任务。每次执行都有记录。'
								: 'Schedule a reminder or let Arona work on a task. Review the result of every run.'}
						</p>
					</div>
					<svg viewBox="0 0 210 210" aria-hidden="true">
						{#each [39, 57, 76, 90] as r}<circle
								cx="105"
								cy="105"
								{r}
								fill="none"
								stroke="currentColor"
								opacity=".35"
							/>{/each}
						{#each Array(60) as _, i}<path
								d={i % 5 ? 'M105 10v4' : 'M105 6v11'}
								transform={'rotate(' + i * 6 + ' 105 105)'}
								stroke="currentColor"
								stroke-width={i % 5 ? 1 : 2}
							/>{/each}
						<path d="M105 105L105 15A90 90 0 0 1 181 153Z" fill="var(--accent)" />
						<path d="M105 15V105L59 148" fill="none" stroke="currentColor" stroke-width="4" /><circle
							cx="105"
							cy="105"
							r="13"
							fill="currentColor"
						/><circle cx="105" cy="105" r="3" fill="var(--surface)" />
					</svg>
				</div>
				<h3>{zh ? '从模板开始' : 'Start with a template'}</h3>
				<div class="choices">
					{#each templates(zh) as a, i}
						<button
							data-template={i}
							onclick={() => {
								editing = a
							}}
						>
							<small class="digits">0{i + 1}　/　{a.kind === 'agent' ? 'ARONA' : 'REM'}</small><b>
								{a.title}
							</b><span>{describe(a, zh)}</span><ArrowUpRight size={19} />
						</button>
					{/each}
				</div>
				<div class="delivery">
					<p class="hint">
						{zh
							? '服务器启用调度后，关闭浏览器也能执行计划。站内通知已保存不代表手机已经收到。'
							: 'With server scheduling enabled, runs continue when your browser is closed. A saved notification does not confirm phone delivery.'}
					</p>
					<button class="action frame" onclick={() => nav.go('/user/settings/push')}>
						{zh ? '通知设置' : 'Notification settings'}<ArrowUpRight size={15} />
					</button>
				</div>
			{:else if detail.isError}<p class="notice" role="alert">
					{api.error(detail.error, zh)}
					<button class="action" onclick={() => detail.refetch()}>
						{localize('sharing.retry', zh ? '重试' : 'Retry')}
					</button>
				</p>
			{:else if !row}<p role="status">{zh ? '正在读取计划详情…' : 'Loading schedule…'}</p>
			{:else}
				<article data-schedule>
					<div class="intro">
						<small class="digits">{row.kind === 'agent' ? 'ARONA' : 'REMINDER'}　/　REV {row.revision}</small>
						<strong>
							{row.enabled
								? row.next_run
									? zh
										? '已启用'
										: 'Scheduled'
									: zh
										? '已结束'
										: 'Ended'
								: zh
									? '已暂停'
									: 'Paused'}
						</strong>
					</div>
					<h2>{row.title}</h2>
					<div class="timing">
						<CalendarClock size={23} />
						<div>
							<b>{describe(row, zh)}</b>
							<small>{row.timezone}</small>
						</div>
						<div class="next">
							{#if !row.enabled}
								<b>{zh ? '定时执行已暂停' : 'Scheduled runs paused'}</b>
								<small>
									{zh ? '恢复时不会补跑暂停期间的任务。' : 'Missed runs will be skipped on resume.'}
								</small>
							{:else if row.next_run}
								<small>{zh ? '下次执行' : 'Next run'}</small>
								<time datetime={row.next_run}>{stamp(row.next_run, row.timezone, zh, true)}</time>
							{:else}
								<b>{zh ? '没有后续执行时间' : 'No further runs scheduled'}</b>
							{/if}
						</div>
					</div>
					{#if row.kind === 'agent'}
						{#if row.options}<Scope options={row.options} {projects} {zh} />{/if}
						{#key row.id}
							<details>
								<summary>{zh ? '查看指令与执行设置' : 'Instructions and run settings'}</summary>
								<p class="prompt">{row.prompt}</p>
								<p class="hint">
									{zh ? '执行上限' : 'Runtime limit'}
									{row.max_runtime_seconds} s ·
									{zh ? '成功通知' : 'Success alerts'}
									{row.notify_on_success ? (zh ? '开' : 'On') : zh ? '关' : 'Off'} ·
									{zh ? '失败通知' : 'Failure alerts'}
									{row.notify_on_failure ? (zh ? '开' : 'On') : zh ? '关' : 'Off'}
								</p>
							</details>
						{/key}
					{:else}
						<p class="prompt">{row.prompt}</p>
					{/if}
					<div class="actions">
						<button
							class="action highlight"
							data-run
							aria-disabled={busy || (!retry && isRunning)}
							onclick={() => act(row!, 'run')}
						>
							<Play size={16} />{retry && !busy
								? zh
									? '重试同一次运行'
									: 'Retry same run'
								: isRunning || loading === 'run'
									? zh
										? '执行中'
										: 'Running'
									: zh
										? '立即运行'
										: 'Run now'}
						</button>
						<button class="action frame" data-edit disabled={busy} onclick={() => (editing = row)}>
							<Pencil size={15} />{localize('menu.edit', zh ? '编辑' : 'Edit')}
						</button>
						<button class="action frame" data-toggle aria-disabled={busy} onclick={() => act(row!, 'toggle')}>
							{#if row.enabled}<Pause size={15} />{zh ? '暂停' : 'Pause'}{:else}<Play size={15} />{zh
									? '恢复'
									: 'Resume'}{/if}
						</button>
						<button
							class="icon-key critical"
							data-remove
							aria-label={zh ? '删除计划' : 'Delete schedule'}
							disabled={busy}
							onclick={() => (removing = row)}
						>
							<Trash2 size={16} />
						</button>
					</div>
					<p class="hint pause">
						{zh
							? '暂停只影响后续定时执行。手动运行不会改变排期。'
							: 'Pausing affects future scheduled runs only. Manual runs leave the schedule unchanged.'}
						{#if row.kind === 'agent' && isRunning}
							{zh ? '要停止当前执行，请打开对应会话。' : 'Open the chat to stop the active run.'}
						{/if}
					</p>
				</article>
				<h3 class="run-history-title" tabindex="-1" bind:this={historyTitle}>
					<History size={17} />{zh ? '执行历史' : 'Run history'}
					{#if history.data && !history.isError}
						<small>{history.data.total ?? 0} / 50</small>
					{/if}
				</h3>
				{#if history.isError}<p class="notice" role="alert">
						{api.error(history.error, zh)}<button class="action" onclick={() => history.refetch()}>
							{localize('sharing.retry', zh ? '重试' : 'Retry')}
						</button>
					</p>
				{:else if history.isPending}<p class="hint">{zh ? '正在读取记录…' : 'Loading history…'}</p>
				{:else if !history.data?.items?.length}<p class="notice">
						{zh
							? '尚未执行。这里保留最近 50 条执行摘要。'
							: 'No runs yet. The last 50 summaries are kept here.'}
					</p>
				{:else}
					{#each history.data.items as r (r.id)}
						<button
							class="run"
							data-history
							aria-expanded={r.id === selected}
							onclick={() => (selected = r.id === selected ? '' : r.id!)}
						>
							<b class={{ critical: ['failed', 'interrupted'].includes(r.status ?? '') }}>
								{status(r.status, zh)}
							</b>
							<small>
								{stamp(r.started, row.timezone, zh)} · {r.trigger === 'manual'
									? zh
										? '手动'
										: 'Manual'
									: zh
										? '定时'
										: 'Scheduled'}
							</small><ChevronRight size={16} />
						</button>
						{#if selected === r.id}
							<div class="receipt" data-receipt>
								{#if receipt.isError}
									<p role="alert">{api.error(receipt.error, zh)}</p>
									<button
										class="action frame"
										disabled={receipt.isFetching}
										onclick={() => receipt.refetch()}
									>
										{localize('sharing.retry', zh ? '重试' : 'Retry')}
									</button>
								{:else if receipt.data}
									{const v = $derived(receipt.data)}
									<div>
										<span class="digits">REV {v.automation_revision}</span> · {v.notification_status ===
										'failed'
											? zh
												? '通知失败'
												: 'Notification failed'
											: status(v.notification_status, zh)}
									</div>
									<small>
										{zh ? '原定时刻' : 'Scheduled'}
										{stamp(v.scheduled_for, row.timezone, zh)} · {zh ? '结束' : 'Finished'}
										{stamp(v.finished, row.timezone, zh)}
									</small>
									{#if v.error_code || v.error}
										<p role="alert" class="critical">{runFailure(v.error_code, zh)}</p>
									{/if}
									{#if v.error_code === 'CONVERSATION_LIMIT'}
										<button class="action frame" onclick={() => nav.go('/user/settings/storage')}>
											{zh ? '存储空间' : 'Storage'}<ArrowUpRight size={15} />
										</button>
									{/if}
									{#if v.conversation_id}<button
											class="action frame"
											onclick={() => nav.go('/ai?chat=' + v.conversation_id)}
										>
											{zh ? '查看会话和操作记录' : 'View chat and actions'}<ArrowUpRight size={15} />
										</button>{/if}
									<small class="digits">{v.id}</small>
								{:else}<small>{zh ? '正在读取详情…' : 'Loading receipt…'}</small>{/if}
							</div>
						{/if}
					{/each}
					{@render pager(rpage, history.data.total_pages ?? 0, (n) => {
						selected = ''
						rpage = n
					})}
				{/if}
			{/if}
		</section>
	</div>
</div>
{#if editing}<Editor
		row={editing}
		{session}
		{lang}
		{nav}
		{projects}
		cancel={() => (editing = undefined)}
		{openExisting}
		{saved}
	/>{/if}
{#if removing}
	<Modal
		{lang}
		title={zh ? '删除计划？' : 'Delete schedule?'}
		kicker="AT / REMOVE"
		close={() => (removing = undefined)}
		locked={busy}
	>
		<p class="row-name">{removing.title}</p>
		<p class="notice">
			{zh
				? '删除计划及其执行摘要。已创建的会话和任务改动会保留。正在进行的操作请在对应会话中停止。'
				: 'The schedule and its summaries will be deleted. Chats and completed changes remain. Stop an active run from its chat.'}
		</p>
		{#snippet footer()}<button class="action frame" disabled={busy} onclick={() => (removing = undefined)}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button><button
				class="action danger"
				data-confirm-remove
				disabled={busy}
				onclick={() => act(removing!, 'remove')}
			>
				{zh ? '确认删除' : 'Delete schedule'}
			</button>{/snippet}
	</Modal>
{/if}
