<script lang="ts">
	import { Trash2 } from '@lucide/svelte'
	import { tasksDelete } from '@sdk/sdk.gen'
	import { Failure, type Session } from '../core/session'
	import type { Card } from '../board/hierarchy'
	import type { BoardModel } from '../board/model.svelte'
	import Modal from '../drive/Modal.svelte'
	import { invalidateDrive } from '../drive/service'
	let {
		session,
		task,
		board,
		editing,
	}: { session: Session; task: Card; board: BoardModel; editing: boolean } = $props()
	let lang = $derived(board.props.lang),
		zh = $derived(lang === 'zh-CN')
	let busy = $state(false),
		message = $state('')
	let target = $state.raw<{ id: number; title: string; updated: string }>()
	function prepare() {
		message = ''
		if (busy || !board.editable(task)) return
		if (editing || board.pending.size || board.drafts.has(task.id) || board.props.clean?.() === false) {
			message = zh
				? '有未保存的内容或正在处理的操作。请先保存、取消编辑或等操作完成。'
				: 'Save or discard your draft and let pending changes finish first.'
			return
		}
		if (!task.updated) {
			message = zh ? '请等任务详情加载完成。' : 'Wait for the task details to load.'
			return
		}
		target = { id: task.id, title: task.title ?? '', updated: task.updated }
	}
	function cancel() {
		if (busy) return
		target = undefined
		message = ''
	}
	async function remove() {
		if (busy || !target || !board.editable(task) || target.id !== task.id) return
		const { id, updated } = target
		const linkedTasks = Object.values(task.related_tasks ?? {})
		const release = board.props.guard?.(() => false)
		busy = true
		message = ''
		try {
			await tasksDelete({
				client: session.client,
				path: { task: id },
				headers: { 'X-Astering-Task-Updated': updated },
			})
			session.check()
		} catch (error) {
			if (error instanceof Failure && error.status === 409) {
				target = undefined
				message = zh
					? '任务已被修改，已取消删除。请检查最新内容。'
					: 'This task changed. Deletion cancelled. Review the latest details.'
				void session.cache.invalidateQueries({ queryKey: ['task', id] })
			} else {
				message = zh
					? '无法确认删除结果。请重新打开任务核对状态。'
					: 'Deletion unconfirmed. Reopen this task to check its status.'
			}
			return
		} finally {
			busy = false
			release?.()
		}
		target = undefined
		if (!board.closed && board.props.selection === id) board.props.onselect(null, true)
		// Discard the deleted record, including cached reactions. Other projects may contain references.
		const { cache } = session
		const keys = new Set(['task', 'task-reactions', 'comments', 'routine', 'routine-history'])
		cache.removeQueries({ predicate: (q) => keys.has(String(q.queryKey[0])) && q.queryKey[1] === id })
		for (const key of ['board', 'views', 'history', 'calendar-tasks', 'upcoming', 'projects'])
			void cache.invalidateQueries({ queryKey: [key] })
		for (const related of linkedTasks) {
			for (const item of related ?? [])
				if (item.id) void cache.invalidateQueries({ queryKey: ['task', item.id] })
		}
		void invalidateDrive(session)
	}
</script>

<div class="remove">
	<button class="ba-control" onclick={prepare} disabled={busy}>
		<Trash2 size={15} />{zh ? '删除任务' : 'Delete task'}
	</button>
	{#if message && !target}<p role="alert">{message}</p>{/if}
</div>
{#if target}
	<Modal
		title={zh ? '删除这项任务？' : 'Delete this task?'}
		kicker={'TASK / ' + target.id}
		{lang}
		close={cancel}
		locked={busy}
	>
		<strong>{target.title}</strong>
		<p>
			{zh
				? '所有成员都将看不到这项任务。关联的其他任务和网盘原件会保留。'
				: 'This task will disappear for all members. Linked tasks and original Drive files will remain.'}
		</p>
		{#if message}<p role="alert">{message}</p>{/if}
		{#snippet footer()}
			<button class="action" onclick={cancel} disabled={busy}>{zh ? '取消' : 'Cancel'}</button>
			<button class="action danger" disabled={busy || !!message} onclick={remove}>
				{busy ? (zh ? '正在删除…' : 'Deleting…') : zh ? '确认删除' : 'Delete task'}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	.remove {
		margin-block-start: 18px;
		border-block-start: 1px solid var(--line);
		padding-block: 14px 6px;
	}
	.remove button,
	[role='alert'] {
		color: var(--error);
	}
	.danger {
		background: var(--error);
		color: white;
		border-color: transparent;
	}
	strong {
		font-size: 1.04rem;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}
	p {
		margin: 8px 0 0;
		line-height: 1.6;
	}
</style>
