<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, untrack } from 'svelte'
	import { ArrowRight, CalendarClock, RefreshCw, Repeat, Tag, Timer, UserCheck } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Lang, Project, Task } from '../board/types'
	import Modal from '../drive/Modal.svelte'
	import { showSeparateTabLink } from '../shell/separateTab'
	import ConfirmClose from './ConfirmClose.svelte'
	import { zoned } from '../views/schedule'
	import { literal, type Plan } from './parse'
	import { Ineligible, type Issue, type Options } from './plan'
	import { created, missing, planBatch, recovery, saveBatch, type Batch, type RelationTarget } from './batch'
	import { service } from './service'
	const separateTab = showSeparateTabLink()
	let {
		session,
		lang,
		source,
		parsed,
		draft,
		options,
		close,
		finish,
		abandonUnconfirmed,
		guard,
		relation,
		allowed,
		nextDraft,
	}: {
		session: Session
		lang: Lang
		source: Project
		parsed: Plan
		draft: string
		options: Options
		close: () => void
		finish: (tasks: Task[]) => void
		abandonUnconfirmed?: () => void
		guard?: import('../core/navigation.svelte').Navigation['guard']
		relation?: RelationTarget
		allowed?: () => boolean
		nextDraft?: { value: string; input: (value: string) => void }
	} = $props()
	const life = new AbortController()
	const openingSession = untrack(() => session)
	const submitted = untrack(() => draft)
	const api = service(openingSession, life.signal)
	let signedOut = $state(openingSession.signal.aborted)
	let active = $derived(!signedOut && session === openingSession)
	let zh = $derived(lang === 'zh-CN')
	let ready = $state.raw<Batch>()
	let result = $state.raw(recovery())
	let problem = $state.raw<Ineligible>()
	let loading = $state(true),
		writing = $state(false),
		approved = $state(false),
		plain = $state(false),
		failed = $state(false)
	let clock = $derived(zoned(parsed.zone))
	let cross = $derived(!!ready?.groups.some(({ ready }) => ready.cross))
	let needsApproval = $derived(
		cross || ready?.groups.some(({ ready }) => ready.rows.some((r) => r.links.length)),
	)
	let byRow = $derived(ready ? created(ready, result) : new Map<number, Task>())
	let tasks = $derived([...byRow].sort(([a], [b]) => a - b).map(([, task]) => task))
	let entries = $derived(
		new Map(
			ready?.groups.flatMap(({ ready, indices }) =>
				ready.rows.map((entry, i) => [indices[i], { entry, project: ready.target }] as const),
			),
		),
	)
	let pending = $derived(missing(result))
	let relations = $derived((relation ? 1 : (parsed.parents?.size ?? 0)) - result.linked.size)
	let unfinished = $derived(pending.length + relations)
	let hasMissing = $derived(tasks.length < parsed.rows.length || pending.length > 0 || relations > 0)
	let uncertain = $derived(result.unknown.size > 0)
	let endRecovery = $derived(abandonUnconfirmed
		? localize('misc.close', zh ? '关闭窗口' : 'Close window')
		: zh ? '结束恢复' : 'End recovery')
	let scopeBlocked = $state(false),
		checkingScope = $state(false)
	let blocked = $derived(allowed?.() === false || scopeBlocked)
	let started = $derived(tasks.length > 0 || uncertain)
	let showNext = $derived(!!nextDraft && started && (hasMissing || writing))
	let showReceipts = $derived(!nextDraft || !blocked)
	let retryable = $derived(result.rejected.size > 0 || pending.length > 0 || result.relations.size > 0)
	let confirmingClose = $state(false)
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
		count: ['一次最多添加 100 项任务。', 'Add up to 100 tasks per batch.'],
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
			const value = await planBatch(
				source,
				raw ? { ...parsed, rows: parsed.rows.map((r) => literal(r.source)) } : parsed,
				api.directory,
				relation,
			)
			if (id === generation) ready = value
		} catch (e) {
			if (id === generation) problem = e instanceof Ineligible ? e : new Ineligible('lookup')
		} finally {
			if (id === generation) loading = false
		}
	}
	function check() {
		api.bindings.check()
		if (allowed && !allowed()) throw new Ineligible('permission')
	}
	async function verifyScope(model: Batch) {
		const projects = new Set(model.groups.map(({ ready }) => ready.target.id))
		if (source.id) projects.add(source.id)
		try {
			await Promise.all([...projects].map((project) => api.checkProject(project)))
			api.bindings.check()
			scopeBlocked = false
			return true
		} catch {
			if (!life.signal.aborted) scopeBlocked = true
			return false
		}
	}
	async function recheckScope() {
		const model = ready
		if (!model || !active || checkingScope || writing) return
		checkingScope = true
		try {
			if (await verifyScope(model)) await openingSession.cache.invalidateQueries({ queryKey: ['projects'], exact: true })
		} finally {
			if (!life.signal.aborted) checkingScope = false
		}
	}
	function dismiss() {
		if (writing || !active) return
		if (uncertain || (started && hasMissing && abandonUnconfirmed)) {
			confirmingClose = true
			return
		}
		if (!tasks.length) return close()
		if (
			hasMissing &&
			!window.confirm(
				zh
					? '仍有未完成的任务或关联。关闭会结束本次恢复。'
					: 'Some tasks or links are unfinished. Closing ends recovery for this batch.',
			)
		)
			return
		finish(tasks)
	}
	onMount(() => {
		const exit = () => (signedOut = true)
		openingSession.signal.addEventListener('abort', exit, { once: true })
		const release = guard?.((silent) => {
			if (!active || openingSession.signal.aborted) return true
			if (writing) return false
			if (uncertain) {
				if (!silent) confirmingClose = true
				return false
			}
			return !started || !hasMissing || (!silent && window.confirm(zh
				? '仍有未完成的任务或关联。离开会结束本次恢复。'
				: 'Some tasks or links are unfinished. Leaving ends recovery for this batch.'))
		})
		void lookup()
		return () => {
			++generation
			release?.()
			openingSession.signal.removeEventListener('abort', exit)
			life.abort()
		}
	})
	async function submit() {
		const model = ready
		if (!active || !model || writing || checkingScope || loading || blocked || (needsApproval && !approved) || (started && !retryable)) return
		const continued = started
		if (continued && nextDraft) {
			checkingScope = true
			const verified = await verifyScope(model)
			if (life.signal.aborted) return
			checkingScope = false
			if (!active || !verified || blocked) return
		}
		failed = false
		writing = true
		try {
			await saveBatch(model, result, api, options, (state) => (result = state), check)
		} catch {
			if (!life.signal.aborted) failed = true
		} finally {
			const refresh = model.groups.map(({ ready }) =>
				api.refresh(ready.target.id, result.receipts.get(ready.target.id)?.tasks),
			)
			if (relation?.task.project_id) refresh.push(api.refresh(relation.task.project_id, [relation.task]))
			void Promise.allSettled(refresh)
			writing = false
		}
		if (!active || life.signal.aborted) return
		// Read receipt state synchronously before deciding whether to close this panel.
		if (!hasMissing && ((!cross && !continued) || (nextDraft?.value.trim() && continued))) finish(tasks)
	}
</script>

{#if active}<Modal
	{lang}
	title={tasks.length
		? tasks.length < parsed.rows.length
			? zh
				? '部分任务已创建'
				: 'Batch partially saved'
			: hasMissing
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
		{:else if ready && showReceipts}
			{#each ready.groups as group (group.ready.target.id)}
				<div class="target">
					<small>{zh ? '目标项目' : 'Destination'}</small>
					{#if group.ready.cross}<bdi>{source.title}</bdi><ArrowRight size={17} />{/if}
					<strong><bdi>{group.ready.target.title}</bdi> · #{group.ready.target.id}</strong>
					<span>
						{group.ready.target.max_permission === 2
							? localize('project.share.permission.admin', zh ? '管理' : 'Admin')
							: localize('project.share.permission.readWrite', zh ? '可编辑' : 'Write')}
					</span>
				</div>
			{/each}
			{#if cross}<p class="notice">
					{zh
						? '跨项目任务进入各自项目的默认分组，可访问对应项目的成员将看到这些任务。'
						: 'Tasks in other projects go into their default columns and are visible to their members.'}
				</p>{/if}
			{#if relation}<p>{zh ? '关联到' : 'Link to'} <bdi>{relation.task.title}</bdi></p>{/if}
			{#if options.start_date && options.end_date}<p class="hint">
					{time(options.start_date)} – {time(options.end_date)} · {parsed.zone}
				</p>{/if}
		{/if}
		{#if blocked && nextDraft}
			<p class="notice critical" role="alert">
				{checkingScope
					? zh ? '正在核对项目权限…' : 'Checking project access…'
					: zh ? '暂时无法核对项目权限。已保留本机输入。' : 'Project access cannot be verified. Your local text is retained.'}
			</p>
		{:else if uncertain}
			<p class="notice critical" role="alert">
				{zh
					? '未收到可靠的创建回执。为防止重复提交，请先核对项目里的任务。已保留原始输入。'
					: 'Unconfirmed creation. Check the project before retrying to avoid duplicate tasks. Original input retained.'}
			</p>
			{#if !blocked && ready}
				{#if !separateTab}<p>
						{zh ? '保留当前输入，在浏览器中核对以下项目。' : 'Keep this screen open and check these projects in a browser.'}
					</p>{/if}
				<ul>
					{#each ready.groups as group (group.ready.target.id)}
						{#if result.unknown.has(group.ready.target.id)}<li>
							{#if separateTab}
								<a href={'/projects/' + group.ready.target.id} target="_blank" rel="noopener noreferrer">
									{zh ? '在新标签页核对项目' : 'Check project in a new tab'} · <bdi>{group.ready.target.title}</bdi>
								</a>
							{:else}
								<bdi>{group.ready.target.title}</bdi>
							{/if}
						</li>{/if}
					{/each}
				</ul>
			{/if}
		{:else if blocked}
			<p class="notice critical" role="alert">
				{zh ? '暂时无法核对项目权限。已保留原始输入。' : 'Could not verify project permissions. Original input retained.'}
			</p>
		{:else if failed || (!started && result.rejected.size)}
			<p class="notice critical" role="alert">
				{zh
					? '保存失败。请检查权限、分组容量和任务内容。已保留原始输入。'
					: 'Could not save. Check permissions, column limits and task contents. Original input retained.'}
			</p>
		{/if}
		{#if showNext && nextDraft}
			<label class="next-draft">
				<span>{zh ? '下一份草稿' : 'Next draft'}</span>
				<textarea
					rows="2"
					value={nextDraft.value}
					oninput={(event) => nextDraft?.input(event.currentTarget.value)}
					onkeydown={(event) => {
						if (event.key === 'Enter') event.stopPropagation()
					}}
				></textarea>
			</label>
			{#if nextDraft.value.trim() && nextDraft.value.trim() === submitted.trim()}
				<p class="notice" role="status">
					{zh ? '这与已提交的一批原文相同。请在新建前修改草稿。' : 'This matches the submitted batch. Edit the draft before creating it.'}
				</p>
			{/if}
		{/if}
		{#if writing}
			<p role="status">{zh ? '正在保存任务及关联…' : 'Saving tasks and links…'}</p>
		{:else if started && hasMissing && showReceipts}
			<p role="status">
				{zh
					? `${tasks.length} 项已创建 · ${parsed.rows.length - tasks.length} 项待确认 · ${unfinished} 项关联未完成`
					: `${tasks.length} created · ${parsed.rows.length - tasks.length} pending · ${unfinished} ${unfinished === 1 ? 'link' : 'links'} unfinished`}
			</p>
			{#if pending.length || result.relations.size}
				<p role="alert" class="notice critical">
					{zh
						? '只会重试下列缺失的关联，不会重复创建任务。'
						: 'Retry checks only the missing links below. Tasks will not be recreated.'}
				</p>
				<ul>
					{#each pending as action}<li>
							#{action.task} · {action.link.type === 'person' ? '@' : '*'}<bdi>{action.link.name}</bdi>
						</li>{/each}
				</ul>
			{/if}
		{/if}
		{#if showReceipts}<ol>
			{#each parsed.rows as item, i}
				{const entry = $derived(entries.get(i)?.entry)}
				{const pid = $derived(entries.get(i)?.project.id)}
				<li>
					<small class="digits">
						{byRow.has(i) ? '#' + byRow.get(i)!.id : String(i + 1).padStart(2, '0')}
					</small>
					<div>
						<bdi>{entry?.row.task.title ?? item.source}</bdi>
						{#if (ready?.groups.length ?? 0) > 1}<small class="original">
								{entries.get(i)?.project.title}
							</small>{/if}
						{#if parsed.parents?.has(i)}
							<small class="original">{zh ? '上级任务' : 'Parent task'} · {parsed.parents.get(i)! + 1}</small>
						{/if}
						{#if pid && result.unknown.has(pid)}
							<small class="original">{zh ? '未确认' : 'Unconfirmed'}</small>
						{:else if pid && result.rejected.has(pid)}
							<small class="original">{zh ? '创建失败，可重试' : 'Creation rejected, retry available'}</small>
						{/if}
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
		</ol>{/if}
		{#if ready && needsApproval && !started && !problem && showReceipts}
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
		{#if nextDraft && blocked && started && ready}
			<button class="action frame" disabled={writing || checkingScope} onclick={recheckScope}>
				{zh ? '核对项目权限' : 'Check project access'}
			</button>
		{/if}
		{#if tasks.length}
			<button class="action frame" disabled={writing} onclick={dismiss}>
				{uncertain ? endRecovery : localize('misc.close', zh ? '关闭' : 'Close')}
			</button>
		{:else}
			<button class="action frame" disabled={writing} onclick={dismiss}>
				{uncertain ? endRecovery : (zh ? '返回编辑' : 'Edit text')}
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
						disabled={loading || writing || blocked || (needsApproval && !approved)}
						onclick={submit}
					>
						{localize('misc.create', zh ? '确认添加' : 'Create')} · {parsed.rows.length}
					</button>{/if}
			{/if}
		{/if}
		{#if started && retryable}<button class="action solid" aria-disabled={writing || checkingScope || blocked} onclick={submit}>
				<RefreshCw size={15} />{result.rejected.size
					? zh
						? '重试未完成项'
						: 'Retry unfinished entries'
					: zh
						? '重试缺失关联'
						: 'Retry missing links'}
			</button>{/if}
	{/snippet}
</Modal>{/if}
{#if active && confirmingClose}<ConfirmClose
		{lang}
		pending
		original={uncertain ? submitted : undefined}
		standalone={!!abandonUnconfirmed}
		close={() => (confirmingClose = false)}
		discard={() => {
			if (!active || openingSession.signal.aborted) return
			confirmingClose = false
			if (!tasks.length && abandonUnconfirmed) abandonUnconfirmed()
			else finish(tasks)
		}}
	/>{/if}

<style>
	.summary {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 12px;
	}
	.next-draft {
		display: grid;
		gap: 0.375rem;
	}
	.next-draft textarea {
		box-sizing: border-box;
		min-width: 0;
		width: 100%;
		padding: 0.5rem;
		border: 1px solid var(--line);
		font: inherit;
		color: var(--ink);
		background: var(--surface);
		resize: vertical;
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
