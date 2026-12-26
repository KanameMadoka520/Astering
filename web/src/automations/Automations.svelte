<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { tick, onMount } from 'svelte'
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
	import type { Automation, Project } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import Modal from '../drive/Modal.svelte'
	import Editor from './Editor.svelte'
	import { templates, describe, status, stamp, draft, spec } from './model'
	import * as api from './api'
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
	let retry = $state<Record<string, string>>({})
	let hidden = $state(false)
	const directory = createQuery(() => api.list(session, page, term))
	const detail = createQuery(() => api.read(session, id))
	const history = createQuery(() => api.history(session, id, rpage))
	const receipt = createQuery(() => api.receipt(session, id, selected))
	let row = $derived(detail.data)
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
		selected = ''
		rpage = 1
		editing = removing = undefined
		err = message = ''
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
		editing = undefined
		q = term = ''
		page = 1
		await tick()
		nav.go('/automations/' + result.id)
		await tick()
		message = zh ? '计划已保存' : 'Schedule saved'
		await api.refresh(session)
	}
	async function act(a: Automation, kind: 'run' | 'toggle' | 'remove') {
		if (!a.id || busy) return
		const target = a.id
		err = message = ''
		busy = true
		loading = kind
		try {
			if (kind === 'remove') {
				await api.erase(session, a)
				removing = undefined
				delete retry[target]
				busy = false
				nav.go('/automations', true)
				if (directory.data?.items?.length === 1 && page > 1) page--
			} else if (kind === 'toggle') {
				const d = draft(a)
				d.enabled = !a.enabled
				const body = spec(d, a)
				if (!body) throw new Failure(400)
				await api.save(session, body, a)
				message = d.enabled
					? zh
						? '定时执行已开启'
						: 'Schedule resumed'
					: zh
						? '已暂停后续执行。正在执行的任务会继续。'
						: 'Future runs paused. Active runs continue.'
			} else {
				const uid = retry[target] ?? crypto.randomUUID()
				retry[target] = uid
				const run = await api.run(session, a, uid)
				delete retry[target]
				rpage = 1
				selected = run.id!
				message = zh ? '已受理，可离开此页。' : 'Run accepted. You can leave this page.'
			}
		} catch (e) {
			if (kind === 'run' && e instanceof Failure && e.status >= 400 && e.status < 500) delete retry[target]
			removing = undefined
			err = api.error(e, zh)
		} finally {
			busy = false
			loading = ''
			if (!session.signal.aborted) await api.refresh(session)
		}
	}
</script>

{#snippet pager(current: number, pages: number, go: (n: number) => void)}
	{#if pages > 1}<div class="pages">
			<button
				class="icon-key"
				aria-label={zh ? '上一页' : 'Previous'}
				disabled={current <= 1}
				onclick={() => go(current - 1)}
			>
				<ChevronLeft size={17} />
			</button>
			<span class="digits">{current}/{pages}</span>
			<button
				class="icon-key"
				aria-label={zh ? '下一页' : 'Next'}
				disabled={current >= pages}
				onclick={() => go(current + 1)}
			>
				<ChevronRight size={17} />
			</button>
		</div>{/if}
{/snippet}
<div class={['dispatch drive-ui', { opened: !!id }]}>
	<div class="head">
		<div>
			<small class="digits">AT / 08　PROGRAM</small>
			<h1>{zh ? '自动化' : 'Automations'}</h1>
		</div>
		<button
			class="action highlight"
			data-new
			disabled={busy}
			onclick={() => {
				editing = {}
			}}
		>
			<Plus size={18} />{zh ? '新建计划' : 'New schedule'}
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
								<b>{a.title}</b><small>{describe(a, zh)}</small>
								<small class={{ signal: a.last_status === 'running' }}>
									{a.last_status === 'running'
										? status(a.last_status, zh)
										: a.enabled
											? a.next_run
												? stamp(a.next_run, a.timezone, zh)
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
		<section class="log">
			{#if id}
				<button class="action frame back" onclick={() => nav.go('/automations')}>
					<ArrowLeft size={16} />{zh ? '所有计划' : 'Schedules'}
				</button>
			{/if}
			{#if err}<p role="alert" class="notice critical">{err}</p>{:else if message}<p
					role="status"
					class="notice"
				>
					{message}
				</p>{/if}
			{#if !id}
				<div class="poster">
					<div>
						<small class="digits">01 / 03　•　UTC</small>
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
			{:else if detail.isError}<p class="notice" role="alert">
					{api.error(detail.error, zh)}
					<button class="action" onclick={() => detail.refetch()}>{zh ? '重试' : 'Retry'}</button>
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
							<b>{describe(row, zh)}</b><small>
								{row.timezone} · {zh ? '下次执行' : 'Next'}
								{stamp(row.next_run, row.timezone, zh)}
							</small>
						</div>
					</div>
					<p class="prompt">{row.prompt}</p>
					{#if row.kind === 'agent'}<p class="hint">
							{row.options?.mode === 'write' ? (zh ? '可修改' : 'Can write') : zh ? '只读' : 'Read only'} · {row
								.options?.mcp_server_ids?.length ?? 0} MCP · {row.max_runtime_seconds} s
						</p>{/if}
					<div class="actions">
						<button
							class="action highlight"
							data-run
							disabled={busy || (!retry[id] && isRunning)}
							onclick={() => act(row!, 'run')}
						>
							<Play size={16} />{retry[id] && !busy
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
							<Pencil size={15} />{zh ? '编辑' : 'Edit'}
						</button>
						<button class="action frame" data-toggle disabled={busy} onclick={() => act(row!, 'toggle')}>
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
				</article>
				<h3>
					<History size={17} />{zh ? '执行历史' : 'Run history'}
					<small>{history.data?.total ?? 0} / 50</small>
				</h3>
				{#if history.isError}<p class="notice" role="alert">
						{api.error(history.error, zh)}<button class="action" onclick={() => history.refetch()}>
							{zh ? '重试' : 'Retry'}
						</button>
					</p>
				{:else if history.isPending}<p class="hint">{zh ? '正在读取记录…' : 'Loading history…'}</p>
				{:else if !history.data?.items?.length}<p class="notice">
						{zh
							? '尚未执行。立即运行一次不会改变下次执行时间。'
							: 'No runs yet. Run now without changing the schedule.'}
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
								{#if receipt.isError}<p role="alert">{api.error(receipt.error, zh)}</p>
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
									{#if v.error}<p role="alert" class="critical">{v.error_code} · {v.error}</p>{/if}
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
				{zh ? '取消' : 'Cancel'}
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
