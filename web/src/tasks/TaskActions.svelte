<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { shortcut } from '../board/shortcut'
	import { onDestroy, onMount } from 'svelte'
	import { takeProject } from '../board/projectDrop'
	import { CopyPlus, FolderInput, Trash2 } from '@lucide/svelte'
	import { patchTasksRead, tasksDelete, tasksDuplicate, tasksRead } from '@sdk/sdk.gen'
	import OnDemand from './OnDemand.svelte'
	import { Failure, type Session } from '../core/session'
	import { writeReview, type WriteReview } from '../core/writeReview'
	import { projectIndex } from '../core/projects'
	import { checkTaskScope, revokeTaskRead } from '../core/taskAccess'
	import { taskDeletionKey } from '../conversations/taskDeletion'
	import type { Card } from '../board/hierarchy'
	import type { BoardModel } from '../board/model.svelte'
	import Modal from '../drive/Modal.svelte'
	import { invalidateDrive } from '../drive/service'
	import { showSeparateTabLink } from '../shell/separateTab'
	import { agendaDeletionReturn } from '../workspace/dashboard'
	let {
		session,
		task,
		board,
		editing,
	}: { session: Session; task: Card; board: BoardModel; editing: boolean } = $props()
	const separateTab = showSeparateTabLink()
	let lang = $derived(board.props.lang),
		zh = $derived(lang === 'zh-CN')
	let busy = $state(false),
		message = $state(''),
		retryDelete = $state(false)
	let checkingCopy = $state(false)
	let reviewCopy = $state(false)
	let copyMarker = $state.raw<WriteReview>()
	let copies = $state.raw<Array<{ id: number; title: string }> | null>(null)
	let alive = true
	let target = $state.raw<{
		action: 'move' | 'delete' | 'duplicate'
		id: number
		project: number
		title: string
		updated: string
	}>()
	let duplicating = $derived(target?.action === 'duplicate')
	let moving = $derived(target?.action === 'move')

	let chosen = $state(0),
		search = $state('')
	let dropped = $state(0)
	onDestroy(() => (alive = false))
	onMount(() => {
		const destination = takeProject(board, task)
		if (!destination) return
		prepare('move')
		if (target?.action === 'move') chosen = dropped = destination
	})
	async function prepare(action: 'move' | 'delete' | 'duplicate') {
		message = ''
		retryDelete = false
		if (busy || checkingCopy || !board.editableDetail(task) || (action === 'move' && session.guest)) return
		if (editing || board.pending.size || board.drafts.has(task.id) || board.props.clean?.() === false) {
			message = zh
				? '有未保存的内容或正在处理的操作。请先保存、取消编辑或等操作完成。'
				: 'Save or discard your draft and let pending changes finish first.'
			return
		}
		if (!task.updated || !task.project_id) {
			message = zh ? '请等任务详情加载完成。' : 'Wait for the task details to load.'
			return
		}
		chosen = dropped = 0
		search = ''
		copies = null
		const choice = {
			action,
			id: task.id,
			project: task.project_id,
			title: task.title ?? '',
			updated: task.updated,
		}
		copyMarker = undefined
		if (action === 'duplicate') {
			checkingCopy = true
			try {
				const marker = await writeReview(session, ['duplicate-task', choice.id])
				if (!alive || task.id !== choice.id || !board.editableDetail(task)) return
				copyMarker = marker
			} catch {
				return
			} finally {
				checkingCopy = false
			}
		}
		reviewCopy = copyMarker?.required() ?? false
		target = choice
	}
	function cancel() {
		if (busy || checkingCopy) return
		target = undefined
		message = ''
	}
	async function checkCopies() {
		const choice = target
		if (!choice || !reviewCopy || busy || checkingCopy || !board.editableDetail(task)) return
		checkingCopy = true
		copies = null
		message = ''
		try {
			const { data } = await tasksRead({
				client: session.client,
				path: { task: choice.id },
				signal: session.signal,
			})
			session.check()
			if (!alive || target !== choice || board.props.selection !== choice.id) return
			checkTaskScope(session, data)
			if (data.id !== choice.id || data.project_id !== choice.project) throw new TypeError('Task changed')
			copies = (data.related_tasks?.copiedto ?? [])
				.filter(
					(item): item is typeof item & { id: number } => !!item.id && item.project_id === choice.project,
				)
				.sort((a, b) => b.id - a.id)
				.map((item) => ({ id: item.id, title: item.title || '#' + item.id }))
		} catch (error) {
			if (!alive || target !== choice || session.signal.aborted) return
			if (error instanceof Failure && [403, 404].includes(error.status)) revokeTaskRead(session, choice.id)
			message = zh
				? '无法核对副本。请确认任务仍可访问后再试。'
				: 'Could not check for copies. Check your access and try again.'
		} finally {
			checkingCopy = false
		}
	}
	function finishCopyReview() {
		if (checkingCopy || copies === null || !target || !board.editableDetail(task)) return
		copyMarker?.finish()
		cancel()
	}
	function deletionUnavailable(id: number, status: number) {
		if (!alive || board.closed || board.props.selection !== id || session.signal.aborted) return
		const label = status === 404 ? 'deleteMissing' : 'forbidden'
		target = undefined
		message = board.t(label)
		board.inform(label)
	}
	async function submit(next?: number) {
		if (
			busy ||
			!target ||
			!board.editableDetail(task) ||
			target.id !== task.id ||
			(duplicating && reviewCopy)
		)
			return
		const { id, updated, project, action } = target

		if (action === 'move' && (!next || next === project || session.guest)) return
		let duplicate: number | undefined
		const linkedTasks = Object.values(task.related_tasks ?? {})
		const returnToAgenda = action === 'delete' ? agendaDeletionReturn(session, id) : undefined
		const release = action === 'delete' ? undefined : board.props.guard?.(() => false)
		busy = true
		message = ''
		retryDelete = false
		try {
			const call = { client: session.client, path: { task: id } }
			if (action === 'move') {
				await patchTasksRead({
					...call,
					body: [
						{ op: 'test', path: '/updated', value: updated },
						{ op: 'test', path: '/project_id', value: project },
						{ op: 'replace', path: '/project_id', value: next },
					],
				})
			} else if (action === 'duplicate') {
				if (!copyMarker?.begin()) {
					reviewCopy = true
					return
				}
				const { data } = await tasksDuplicate({ ...call, headers: { 'X-Astering-Task-Updated': updated } })
				duplicate = data.duplicated_task?.id
				if (!duplicate || id === duplicate || data.duplicated_task?.project_id !== project)
					throw new TypeError('Invalid copy receipt')
				copyMarker.finish()
			} else {
				await tasksDelete({ ...call, headers: { 'X-Astering-Task-Updated': updated } })
			}
			session.check()
		} catch (error) {
			if (
				action === 'duplicate' &&
				error instanceof Failure &&
				[401, 403, 404, 409, 412].includes(error.status)
			)
				copyMarker?.finish()
			if (error instanceof Failure && error.status === 409) {
				target = undefined
				message =
					action === 'duplicate'
						? zh
							? '任务已被修改，已取消复制。请检查最新内容。'
							: 'This task changed. Review it before duplicating.'
						: action === 'delete'
							? zh
								? '任务已被修改，已取消删除。请检查最新内容。'
								: 'This task changed. Deletion cancelled. Review the latest details.'
							: zh
								? '任务已被修改，已取消移动。请检查最新内容。'
								: 'This task changed. Move cancelled. Review the latest details.'
				void session.cache.invalidateQueries({ queryKey: ['task', id] })
			} else if (error instanceof Failure && error.status === 412) {
				message = zh ? '目标项目的栏目已满。' : 'The destination column is full.'
			} else if (error instanceof Failure && [401, 403, 404].includes(error.status)) {
				if (action === 'delete') {
					deletionUnavailable(id, error.status)
					void session.cache.invalidateQueries({ queryKey: ['task', id] })
				} else
					message = zh
						? '任务或项目不可用，请检查访问权限。'
						: 'Task or project unavailable. Check your access.'
				void session.cache.invalidateQueries({ queryKey: ['projects'] })
			} else {
				message = zh
					? '无法确认操作结果。请重新打开任务核对状态。'
					: 'Action unconfirmed. Reopen this task to check its status.'
				if (action === 'duplicate' && !session.signal.aborted) {
					reviewCopy = true
					message = ''
				} else if (action === 'delete' && alive && !session.signal.aborted) {
					try {
						const { data: current } = await tasksRead({
							client: session.client,
							path: { task: id },
							signal: session.signal,
						})
						session.check()
						if (!alive || target?.id !== id) return
						checkTaskScope(session, current)
						const same = current.id === id && current.project_id === project && current.updated === updated
						if (same && board.editable(current)) {
							retryDelete = true
							message = zh
								? '任务仍在，可以重试删除。'
								: 'The task is still there. You can retry deleting it.'
						} else {
							target = undefined
							message = board.t(same ? 'forbidden' : 'stale')
							void session.cache.invalidateQueries({ queryKey: ['task', id] })
						}
					} catch (check) {
						if (alive && check instanceof Failure && [401, 403, 404].includes(check.status)) {
							deletionUnavailable(id, check.status)
							if (check.status !== 401) revokeTaskRead(session, id)
						}
					}
				}
			}
			return
		} finally {
			busy = false
			release?.()
		}
		target = undefined
		if (alive && !board.closed && board.props.selection === id) {
			if (!duplicate) board.forgetRemovedCard(id)
			if (!returnToAgenda?.()) board.props.onselect(duplicate ?? null, true)
		}
		const { cache } = session
		const taskQuery = { queryKey: ['task', id], exact: true } as const
		const keys = new Set(['task-image', 'task-reactions', 'comments', 'routine', 'routine-history'])
		if (action === 'move') keys.add('task')
		if (!duplicate)
			cache.removeQueries({ predicate: (q) => keys.has(String(q.queryKey[0])) && q.queryKey[1] === id })
		if (action === 'delete') {
			cache.setQueryData(taskDeletionKey(project, id), { project, task: id, deletedByUser: true })
			await cache.cancelQueries(taskQuery)
		}
		if (session.signal.aborted) return
		if (action !== 'move') void cache.invalidateQueries(taskQuery)
		for (const key of ['board', 'views', 'history', 'calendar-tasks', 'upcoming'])
			void cache.invalidateQueries({ queryKey: [key] })
		// These changes update a project timestamp but no directory fields shown
		// by the shell. Refresh on next use instead of replaying every project page.
		void cache.invalidateQueries({ queryKey: ['projects'], refetchType: 'none' })
		for (const related of linkedTasks) {
			for (const item of related ?? [])
				if (item.id) void cache.invalidateQueries({ queryKey: ['task', item.id] })
		}
		void invalidateDrive(session)
		if (duplicate && !board.closed) board.inform('duplicated')
		if (action === 'move' && !board.closed) board.inform('projectMoved')
	}
</script>

<div class="remove">
	<button class="ba-control" onclick={() => prepare('duplicate')} disabled={busy}>
		<CopyPlus size={16} />{localize('task.detail.actions.duplicate', zh ? '复制任务' : 'Duplicate task')}
	</button>
	{#if !session.guest}
		<button class="ba-control" {@attach shortcut('move')} onclick={() => prepare('move')} disabled={busy}>
			<FolderInput size={16} />{localize('task.detail.move', zh ? '移到其他项目' : 'Move to project')}
		</button>
	{/if}
	<button
		class="ba-control red"
		{@attach shortcut('delete')}
		onclick={() => prepare('delete')}
		disabled={busy}
	>
		<Trash2 size={15} />{localize('task.detail.actions.delete', zh ? '删除任务' : 'Delete task')}
	</button>
	{#if message && !target}<p role="alert">{message}</p>{/if}
</div>
{#if target}
	<OnDemand options={() => ({ ...projectIndex(session), enabled: moving && !session.guest })}>
		{#snippet children(projects)}
			{const destinations = $derived(
				(projects.data ?? []).filter(
					(p) =>
						p.id && p.id > 0 && p.id !== target?.project && !p.is_archived && (p.max_permission ?? 0) >= 1,
				),
			)}
			{const term = $derived(search.trim().toLocaleLowerCase())}
			{const results = $derived(
				destinations
					.filter((p) =>
						dropped
							? p.id === dropped
							: !term || [p.id, p.identifier, p.title].join(' ').toLocaleLowerCase().includes(term),
					)
					.slice(0, 40),
			)}
			{const destination = $derived(
				!projects.isError && !projects.isPending ? results.find((p) => p.id === chosen) : undefined,
			)}
			<Modal
				title={duplicating
					? zh
						? '创建任务副本？'
						: 'Duplicate this task?'
					: moving
						? localize('task.detail.move', zh ? '移到其他项目' : 'Move to project')
						: localize('task.detail.delete.header', zh ? '删除这项任务？' : 'Delete this task?')}
				kicker={'TASK / ' + target?.id}
				{lang}
				close={cancel}
				locked={busy || checkingCopy}
			>
				<strong>{target?.title}</strong>
				{#if duplicating && reviewCopy}
					{#if !copyMarker?.saved}
						<p>
							{zh
								? '此浏览器无法保留核对提醒，请在刷新或离开前完成核对。'
								: 'This browser cannot save the reminder. Check the copies before reloading or leaving.'}
						</p>
					{/if}
					{#if checkingCopy}
						<p role="status">{zh ? '正在核对已有副本…' : 'Checking for copies…'}</p>
					{:else if !message && copies === null}
						<p role="alert">
							{zh
								? '无法确认是否已创建副本。请先核对已有副本。'
								: 'Could not confirm the copy. Check existing copies first.'}
						</p>
					{/if}
					<button class="action" disabled={checkingCopy} onclick={checkCopies}>
						{zh ? '核对已有副本' : 'Check for copies'}
					</button>
					{#if copies}
						<p role="status">
							{copies.length
								? zh
									? '以下是可见的关联副本，请核对。'
									: 'Review these linked copies.'
								: zh
									? '未找到可见的关联副本。'
									: 'No linked copies were found.'}
						</p>
						{#if copies.length && !session.guest && !separateTab}<p>
								{zh
									? '保留当前任务，在浏览器中按编号核对副本。'
									: 'Keep this task open and check these copies by ID in a browser.'}
							</p>{/if}
						{#if copies.length}<ul>
								{#each copies.slice(0, 10) as item (item.id)}<li>
										{#if session.guest}
											<button
												class="action"
												onclick={() => {
													cancel()
													board.props.onselect(item.id, true)
												}}
											>
												{item.title} · #{item.id}
											</button>
										{:else if separateTab}
											<a href={'/tasks/' + item.id} target="_blank" rel="noopener noreferrer">
												{item.title} · #{item.id}
											</a>
										{:else}
											<bdi>{item.title}</bdi> · #{item.id}
										{/if}
									</li>{/each}
							</ul>{/if}
						{#if copies.length > 10}<small>
								{zh ? '任务关系中可查看所有副本。' : 'See related tasks for all copies.'}
							</small>{/if}
					{/if}
				{:else if duplicating}
					<p>
						{zh
							? '将在当前项目创建未完成的任务，保留标签、负责人、时间和提醒。评论和打卡记录留在原任务中。'
							: 'Creates an open task in this project with its labels, assignees, dates and reminders. Comments and check-ins stay on the original.'}
					</p>
					{#if task.attachments?.length}
						<p>
							{session.guest
								? zh
									? '附件将生成独立副本。'
									: 'Attachments will be copied independently.'
								: zh
									? '附件会复制到你的网盘，占用额外空间。'
									: 'Attachments will use additional space in your Drive.'}
						</p>
					{/if}
				{:else if moving}
					<p>
						{zh
							? '任务、已有评论和附件会对目标项目的成员及有权查看的访客可见。子任务留在原项目。'
							: 'Members and authorized guests of the destination will see the task, its comments and files. Subtasks stay in their projects.'}
					</p>
					{#if projects.isPending}
						<p role="status">{zh ? '正在读取可写项目…' : 'Loading writable projects…'}</p>
					{:else if projects.isError}
						<button class="action" onclick={() => projects.refetch()}>
							{zh ? '重试加载项目' : 'Reload projects'}
						</button>
					{:else if dropped && !destination}
						<p role="alert">
							{zh ? '目标项目不可用，请检查访问权限。' : 'Destination unavailable. Check your access.'}
						</p>
					{:else if !destinations.length}
						<p>{zh ? '暂无其他可写入的项目。' : 'No other writable projects.'}</p>
					{:else if !dropped}
						<label>
							{zh ? '查找目标项目' : 'Find destination'}
							<input
								type="search"
								bind:value={search}
								oninput={() => (chosen = 0)}
								disabled={busy}
								placeholder={zh ? '输入项目名或编号' : 'Name or ID'}
							/>
						</label>
						<div class="choices">
							{#each results as project (project.id)}
								<label class={{ chosen: chosen === project.id }}>
									<input
										type="radio"
										name="destination"
										bind:group={chosen}
										value={project.id}
										disabled={busy}
									/>
									<span>{project.title}</span><small>#{project.id}</small>
								</label>
							{:else}
								<p>{zh ? '没有匹配的项目。' : 'No matches.'}</p>
							{/each}
						</div>
						{#if results.length === 40}<small>
								{zh
									? '最多显示前 40 项，输入关键词可以缩小范围。'
									: 'Showing the first 40 matches. Type to narrow the list.'}
							</small>{/if}
					{/if}
					{#if destination}<p role="status">
							{zh ? '将移入' : 'Moving to'} <strong>{destination.title}</strong> · #{destination.id}
						</p>{/if}
				{:else}
					<p>
						{zh
							? '删除后，所有成员都将看不到这项任务。关联的其他任务和网盘中已有的文件会保留。仅存在于此任务的附件，请先下载。'
							: 'This deletes the task for everyone. Linked tasks and existing Drive files will remain. Download any attachments that only exist on this task first.'}
					</p>
				{/if}
				{#if message}<p role="alert">{message}</p>{/if}
				{#snippet footer()}
					<button class="action" onclick={cancel} disabled={busy || checkingCopy}>
						{localize('misc.cancel', zh ? '取消' : 'Cancel')}
					</button>
					{#if duplicating && reviewCopy && copies !== null}
						<button class="action" onclick={finishCopyReview}>{zh ? '结束核对' : 'Finish checking'}</button>
					{/if}
					<button
						class={['action', { danger: target?.action === 'delete' }]}
						disabled={busy ||
							(!!message && !retryDelete) ||
							(moving && !destination) ||
							(duplicating && reviewCopy)}
						onclick={() => submit(destination?.id)}
					>
						{#if duplicating}
							{busy
								? zh
									? '正在复制…'
									: 'Copying…'
								: localize('task.detail.actions.duplicate', zh ? '确认复制' : 'Duplicate')}
						{:else if moving}
							{busy
								? zh
									? '正在移动…'
									: 'Moving…'
								: localize('task.detail.actions.moveProject', zh ? '确认移动' : 'Move task')}
						{:else}
							{busy
								? zh
									? '正在删除…'
									: 'Deleting…'
								: retryDelete
									? zh
										? '重试删除'
										: 'Retry delete'
									: localize('task.detail.actions.delete', zh ? '确认删除' : 'Delete task')}
						{/if}
					</button>
				{/snippet}
			</Modal>
		{/snippet}
	</OnDemand>
{/if}

<style>
	.remove {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-block-start: 18px;
		border-block-start: 1px solid var(--line);
		padding-block: 14px 6px;
	}
	.remove .red,
	[role='alert'] {
		color: var(--error);
	}
	.danger {
		background: var(--error);
		color: white;
		border-color: var(--error);
	}
	.choices {
		max-height: min(28dvh, 18rem);
		overflow: auto;
		border: 1px solid var(--line);
		overscroll-behavior: contain;
	}
	.choices label {
		display: flex;
		align-items: center;
		min-height: 44px;
		padding: 0.45rem;
		gap: 0.55rem;
		cursor: pointer;
	}
	.choices span {
		flex: 1;
		overflow-wrap: anywhere;
	}
	.choices .chosen {
		background: color-mix(in srgb, var(--blue) 12%, var(--surface));
	}
	input[type='search'] {
		display: block;
		width: 100%;
		margin: 6px 0;
		padding: 0.6rem;
		font: inherit;
		font-size: 1rem;
		background: var(--surface);
		color: inherit;
		border: 1px solid var(--line);
	}
</style>
