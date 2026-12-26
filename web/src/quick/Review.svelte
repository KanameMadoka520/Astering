<script lang="ts">
	import { onMount, untrack } from 'svelte'
	import { ArrowRight, CalendarClock, RefreshCw, Repeat, Tag, Timer, UserCheck } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Lang, Project, Task } from '../board/types'
	import Modal from '../drive/Modal.svelte'
	import { zoned } from '../views/schedule'
	import { literal, type Plan } from './parse'
	import { apply, Ineligible, plan, type Issue, type Options, type Ready, type Receipt } from './plan'
	import { service } from './service'
	let {
		session,
		lang,
		source,
		parsed,
		options,
		close,
		finish,
		guard,
	}: {
		session: Session
		lang: Lang
		source: Project
		parsed: Plan
		options: Options
		close: () => void
		finish: (tasks: Task[]) => void
		guard?: import('../core/navigation.svelte').Navigation['guard']
	} = $props()
	const life = new AbortController()
	const api = untrack(() => service(session, life.signal))
	let zh = $derived(lang === 'zh-CN')
	let ready = $state.raw<Ready>(),
		saved = $state.raw<Receipt>(),
		problem = $state.raw<Ineligible>()
	let loading = $state(true),
		writing = $state(false),
		approved = $state(false),
		plain = $state(false),
		uncertain = $state(false),
		failed = $state(false),
		done = $state(0),
		total = $state(0)
	let clock = $derived(zoned(parsed.zone))
	let needsApproval = $derived(ready?.cross || ready?.rows.some((r) => r.links.length))
	let hasMissing = $derived(!!saved?.missing.length)
	let generation = 0
	const reasons: Record<Issue, [string, string]> = {
		conflict: ['同一行指定了多个项目或优先级。', 'Use only one project and priority per line.'],
		date: [
			'日期或当地时刻无效或不唯一。请换个时间。',
			'Invalid or ambiguous local date or time. Choose a different time.',
		],
		repeat: [
			'重复周期必须大于 0 且不超过 10 年。',
			'Repeat interval must be positive and no longer than 10 years.',
		],
		reminders: ['默认提醒超出支持范围，请先检查偏好设置。', 'Check default reminders in your preferences.'],
		person: [
			'无法唯一匹配可指派的成员。请用准确的用户名。',
			'No unique match for the assignee. Use their exact username.',
		],
		label: [
			'有重名标签。请更换名称，或创建后手动关联。',
			'More than one label matches. Use a different name or link it later.',
		],
		mixed: ['每批请放到同一个项目，不同项目分开添加。', 'Split the batch by project before adding.'],
		permission: [
			'目标项目已归档或没有新建任务的权限。',
			'This project is archived or you cannot add tasks there.',
		],
		project: [
			'未找到唯一项目。请填写完整名称或项目代号。',
			'No unique project match. Use its full name or identifier.',
		],
		lookup: [
			'未能核对成员、标签或项目，尚未提交。',
			'Unable to check members, labels or projects. Nothing submitted.',
		],
		changed: ['项目或权限有变化，请重新核对。', 'The project or permissions changed. Check again.'],
	}
	function time(iso: string) {
		return clock.local(iso).replace('T', ' ').slice(0, 16)
	}
	function offsets(values: { relative_period?: number }[]) {
		return values
			.map((v) => {
				const seconds = v.relative_period ?? 0
				return (
					(seconds > 0 ? '+' : '') +
					(seconds % 60 === 0 ? seconds / 60 + (zh ? ' 分钟' : ' min') : seconds + (zh ? ' 秒' : ' s'))
				)
			})
			.join(' · ')
	}
	async function lookup(raw = false) {
		const id = ++generation
		loading = true
		plain = raw
		approved = false
		ready = undefined
		failed = false
		problem = undefined
		try {
			const value = await plan(
				source,
				raw ? parsed.rows.map((r) => literal(r.source)) : parsed.rows,
				api.directory,
			)
			if (id === generation) ready = value
		} catch (e) {
			if (id === generation) problem = e instanceof Ineligible ? e : new Ineligible('lookup')
		} finally {
			if (id === generation) loading = false
		}
	}
	function dismiss() {
		if (writing) return
		if (!saved) {
			close()
			return
		}
		if (
			hasMissing &&
			!window.confirm(
				zh
					? '任务已保存。现在关闭会放弃本次重试，可以稍后到任务中补充缺失的关联。'
					: 'Tasks are saved. Skip retry and add missing links later from the task?',
			)
		)
			return
		finish(saved.tasks)
	}
	onMount(() => {
		const release = guard?.(
			(silent) =>
				!writing &&
				(!hasMissing ||
					(!silent &&
						window.confirm(
							zh
								? '任务已保存。离开后需要手动补上缺失的关联。'
								: 'Tasks are saved. Leave and add missing links later?',
						))),
		)
		void lookup()
		return () => {
			++generation
			release?.()
			life.abort()
		}
	})
	async function submit() {
		const model = ready
		if (!model || writing || loading || uncertain || problem || (needsApproval && !approved)) return
		if (saved && !saved.missing.length) return dismiss()
		const previous = saved
		failed = false
		writing = true
		done = total = 0
		try {
			const result = previous ?? (await api.create(model, options))
			saved = result
			total = result.missing.length
			if (total) saved = await apply(model, result, !!previous, api.bindings, (n) => (done = n))
		} catch (e) {
			if (life.signal.aborted) return
			if (e instanceof Ineligible) problem = e
			else if (
				!saved &&
				!(
					typeof e === 'object' &&
					e !== null &&
					'status' in e &&
					Number(e.status) >= 400 &&
					Number(e.status) < 500
				)
			)
				uncertain = true
			else failed = true
		} finally {
			await api.refresh(model.target.id, saved?.tasks).catch(() => {})
			writing = false
		}
		if (life.signal.aborted) return
		if (saved && !hasMissing && !model.cross && !previous) finish(saved.tasks)
	}
</script>

<Modal
	{lang}
	title={saved
		? hasMissing
			? zh
				? '任务已创建，部分关联未完成'
				: 'Tasks created with missing links'
			: zh
				? '任务已创建'
				: 'Tasks created'
		: zh
			? '核对快速添加'
			: 'Review quick entry'}
	kicker="ASTERING / QUICK ENTRY"
	close={dismiss}
	locked={writing}
>
	<div class="summary">
		{#if loading}<p class="notice" role="status">
				{zh ? '正在核对项目和成员…' : 'Checking project and members…'}
			</p>
		{:else if problem}<p class="notice critical" role="alert">
				{reasons[problem.reason][zh ? 0 : 1]} <bdi>{problem.value}</bdi>
			</p>
		{:else if ready}
			<div class="target">
				<small>{zh ? '目标项目' : 'Destination'}</small>
				{#if ready.cross}<bdi>{source.title}</bdi><ArrowRight size={17} />{/if}
				<strong><bdi>{ready.target.title}</bdi> · #{ready.target.id}</strong>
				<span>{ready.target.max_permission === 2 ? (zh ? '管理' : 'Admin') : zh ? '可编辑' : 'Write'}</span>
			</div>
			{#if ready.cross}<p class="notice">
					{zh
						? '目标项目不同，任务进入目标项目的默认分组。可访问该项目的成员将看到这些任务。'
						: 'These tasks will go into the other project’s default column and will be visible to its members.'}
				</p>{/if}
			{#if options.start_date && options.end_date}<p class="hint">
					{time(options.start_date)} – {time(options.end_date)} · {parsed.zone}
				</p>{/if}
		{/if}
		{#if uncertain}
			<p class="notice critical" role="alert">
				{zh
					? '未收到可靠的创建回执。为防止重复提交，请先核对项目里的任务。已保留原始输入。'
					: 'Unconfirmed creation. Check the project before retrying to avoid duplicate tasks. Original input retained.'}
			</p>
		{:else if failed}
			<p class="notice critical" role="alert">
				{zh
					? '保存失败。请检查权限、分组容量和任务内容。已保留原始输入。'
					: 'Could not save. Check permissions, column limits and task contents. Original input retained.'}
			</p>
		{/if}
		{#if writing}
			<div role="status">
				<p>
					{total
						? zh
							? '正在关联成员和标签'
							: 'Applying assignees and labels'
						: zh
							? '正在创建任务…'
							: 'Creating tasks…'}
					{total ? done + ' / ' + total : ''}
				</p>
				{#if total}<progress value={done} max={total}></progress>{/if}
			</div>
		{:else if hasMissing}
			<p role="alert" class="notice critical">
				{zh
					? '只会重试下列缺失的关联，不会重复创建任务。'
					: 'Retry checks only the missing links below. Tasks will not be recreated.'}
			</p>
			<ul>
				{#each saved?.missing ?? [] as action}<li>
						#{action.task} · {action.link.type === 'person' ? '@' : '*'}<bdi>{action.link.name}</bdi>
					</li>{/each}
			</ul>
		{/if}
		<ol>
			{#each parsed.rows as item, i}
				{const entry = $derived(ready?.rows[i])}
				<li>
					<small class="digits">{saved ? '#' + saved.tasks[i].id : String(i + 1).padStart(2, '0')}</small>
					<div>
						<bdi>{entry?.row.task.title ?? item.source}</bdi>
						{#if entry}
							{const row = $derived(entry.row)}
							<div class="tags">
								{#if row.task.priority !== undefined}<span>!{row.task.priority}</span>{/if}
								{#if row.task.due_date}<span>
										<CalendarClock size={14} />{time(row.task.due_date)} · {parsed.zone}
									</span>{/if}
								{#if row.repeat}<span><Repeat size={14} />{row.repeat}</span>{/if}
								{#if row.task.reminders?.length}<span>
										<Timer size={14} />{offsets(row.task.reminders)}
									</span>{/if}
								{#each entry.links as link}
									{#if link.type === 'person'}<span>
											<UserCheck size={14} /><bdi>@{link.name}</bdi> · #{link.id}
										</span>
									{:else}<span>
											<Tag size={14} /><bdi>{link.name}</bdi>{link.id
												? ' · #' + link.id
												: zh
													? ' · 新标签'
													: ' · Create'}
										</span>{/if}
								{/each}
							</div>
							{#if row.source !== row.task.title}<small class="original">
									{zh ? '原文' : 'Original'} · <bdi>{row.source}</bdi>
								</small>{/if}
						{/if}
					</div>
				</li>
			{/each}
		</ol>
		{#if ready && needsApproval && !saved && !uncertain && !problem}
			<label class="check">
				<input type="checkbox" disabled={writing} bind:checked={approved} />
				<span>
					{zh
						? '确认写入该项目，并应用以上分配和标签设置。'
						: 'Confirm destination and apply listed assignees and labels.'}
				</span>
			</label>
		{/if}
	</div>
	{#snippet footer()}
		{#if saved}
			<button class="action frame" disabled={writing} onclick={dismiss}>{zh ? '关闭' : 'Close'}</button>
			{#if hasMissing}<button class="action solid" disabled={writing} onclick={submit}>
					<RefreshCw size={15} />{zh ? '重试缺失关联' : 'Retry missing links'}
				</button>{/if}
		{:else}
			<button class="action frame" disabled={writing} onclick={dismiss}>
				{zh ? '返回编辑' : 'Edit text'}
			</button>
			{#if !uncertain}
				<button class="action frame" disabled={writing} onclick={() => lookup(!plain)}>
					{plain ? (zh ? '恢复解析' : 'Parse') : zh ? '按原文添加' : 'Use literal text'}
				</button>
				{#if problem}<button class="action solid" disabled={writing} onclick={() => lookup(plain)}>
						{zh ? '重新核对' : 'Recheck'}
					</button>
				{:else}<button
						class="action solid"
						disabled={loading || writing || (needsApproval && !approved)}
						onclick={submit}
					>
						{zh ? '确认添加' : 'Create'} · {parsed.rows.length}
					</button>{/if}
			{/if}
		{/if}
	{/snippet}
</Modal>

<style>
	.summary {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 12px;
	}
	.summary small,
	.target span {
		font-size: 0.77rem;
		color: var(--muted);
	}
	.target,
	.tags,
	.tags span {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.target strong {
		color: var(--blue);
	}
	.summary ol {
		margin: 0;
		padding: 0;
		list-style: none;
		border-top: 1px solid var(--line);
	}
	.summary ol li {
		display: grid;
		gap: 10px;
		grid-template-columns: auto minmax(0, 1fr);
		padding-block: 12px;
		border-bottom: 1px solid var(--line);
	}
	.summary ol li > div > bdi {
		font-size: 1rem;
		font-weight: 670;
		white-space: pre-wrap;
	}
	.original {
		display: block;
		margin-top: 6px;
	}
	.tags span {
		margin-top: 5px;
		font-size: 0.81rem;
		padding: 3px 6px;
		background: var(--paper);
	}
	.summary :global(svg) {
		flex: none;
	}
</style>
