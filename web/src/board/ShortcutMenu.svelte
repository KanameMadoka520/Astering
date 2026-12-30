<script lang="ts">
	import { Keyboard } from '@lucide/svelte'
	import { onMount, tick, untrack } from 'svelte'
	import Modal from '../drive/Modal.svelte'
	import { command, buttonFor, copyTask, type Property } from './shortcut'
	import type { Card } from './hierarchy'
	import type { BoardModel } from './model.svelte'
	import { boardPreferences } from './preferences'

	let {
		board,
		task,
		writable,
		editing,
		openProperty,
		revealBody,
		returnToProject,
	}: {
		board: BoardModel
		task: Card
		writable: boolean
		editing: boolean
		openProperty: (field: Property) => void
		revealBody: () => boolean
		returnToProject?: () => void
	} = $props()
	const mac = /Mac|iP(ad|hone|od)/.test(navigator.platform)
	let trigger: HTMLButtonElement
	let visible = $state(false)
	let zh = $derived(board.props.lang === 'zh-CN')
	// Calendar and Upcoming use the owning project's board data. Their opt-in has its own scope.
	const scheduled = untrack(() =>
		returnToProject
			? boardPreferences(board.props.session, board.key + ':schedule', `${board.props.project.id}:0`, true)
			: undefined,
	)
	let scheduleEnabled = $state(scheduled?.load().shortcuts ?? false)
	$effect(() => scheduled?.watch((value) => (scheduleEnabled = value.shortcuts)))
	let enabled = $derived(scheduled ? scheduleEnabled : board.display.shortcuts)
	let label = $derived(zh ? '任务快捷键' : 'Task shortcuts')
	let boardScope = $derived(!scheduled && board.props.view.view_kind === 'kanban')
	let scope = $derived(
		scheduled
			? zh
				? '本项目的日历和近期任务'
				: 'this project’s tasks in Calendar and Upcoming'
			: zh
				? '当前项目视图'
				: 'this project view',
	)
	let feedback = $state('')
	let dots = 0,
		last = 0
	const read = [
		['?', '快捷键说明', 'Shortcut help'],
		['U', '返回所属项目', 'Return to project'],
		[
			'. · .. · ...',
			'连续按 1–3 次复制编号、加标题、再加链接',
			'Press 1–3 times for ID, ID and title, then link',
		],
		[mac ? '⌘ .' : 'Ctrl .', '复制任务链接', 'Copy task link'],
	]
	const edit = [
		['T', '完成或重新打开，日常任务切换打卡', 'Complete, reopen or toggle a daily check-in'],
		['S', '切换收藏', 'Toggle favorite'],
		['E', '编辑任务描述', 'Edit description'],
		[mac ? '⌘ S' : 'Ctrl S', '在描述编辑器中保存', 'Save in the description editor'],
		['A', '指派成员', 'Assign people'],
		['L', '添加标签', 'Add a label'],
		['P', '优先级', 'Priority'],
		['C', '颜色', 'Color'],
		['D', '截止日期', 'Due date'],
		[mac ? 'Shift R' : 'Alt R', '设置提醒', 'Reminders'],
		['F', '选择附件', 'Choose attachment'],
		['R', '添加关联', 'Add a relation'],
		['M', '移动到其他项目', 'Move to project'],
		[mac ? '⌫' : 'Del', '打开删除确认', 'Open deletion confirmation'],
	]
	function close() {
		visible = false
		void tick().then(() => trigger?.focus({ preventScroll: true }))
	}
	function toggle(shortcuts: boolean) {
		if (scheduled) scheduleEnabled = scheduled.save({ shortcuts }).shortcuts
		else board.change({ shortcuts })
	}
	function keypress(e: KeyboardEvent, dialog: HTMLDialogElement) {
		if (
			!e.isTrusted ||
			visible ||
			board.mask ||
			board.closed ||
			board.props.session?.signal.aborted ||
			document.hidden ||
			!document.hasFocus() ||
			!dialog.open ||
			e.target !== document.activeElement ||
			e.getModifierState('AltGraph')
		)
			return
		// Explicit focus boundary. Don't override screen-reader navigation,
		// editors, action menus, the companion or a second native dialog.
		const target = e.target
		if (
			!(target instanceof HTMLButtonElement) ||
			(target !== trigger &&
				target !== dialog.querySelector(':scope > .inside > header > button[data-detail-close]') &&
				!Array.from(dialog.querySelectorAll(':scope > .inside > .content > .navigation > button')).includes(
					target,
				))
		)
			return
		if (
			target.closest('dialog') !== dialog ||
			document.querySelectorAll('dialog[open]').length !== 1 ||
			window.getSelection()?.isCollapsed === false
		)
			return
		const action = command(e, mac)
		if (!action || (!enabled && action !== 'help')) return
		if (action !== 'copy') dots = 0
		if (action === 'help') {
			e.preventDefault()
			visible = true
			return
		}
		if (!writable && !['project', 'copy', 'url'].includes(action)) return
		e.preventDefault()
		feedback = ''
		if (
			board.props.detail?.id !== task.id ||
			board.props.selection !== task.id ||
			board.pending.size ||
			editing ||
			board.props.clean?.() === false
		) {
			feedback = zh ? '请等任务加载完成并保存当前修改。' : 'Wait for the task to load and save any edits.'
			return
		}
		if (action === 'copy' || action === 'url') {
			const now = performance.now()
			dots = action === 'url' ? 0 : now - last <= 300 ? (dots % 3) + 1 : 1
			last = now
			const text = copyTask(task, dots, location.origin)
			void (async () => {
				try {
					await navigator.clipboard.writeText(text)
					feedback = board.t('copied')
				} catch {
					feedback = board.t('copyError')
				}
			})()
			return
		}
		if (action === 'project') {
			if (returnToProject) returnToProject()
			else if (task.project_id && task.project_id !== board.props.project.id && board.props.onproject)
				board.props.onproject(task.project_id)
			else board.closeDetail()
			return
		}
		if (action === 'color' || action === 'priority' || action === 'reminder' || action === 'due') {
			openProperty(action)
			return
		}
		let button = buttonFor(dialog, action)
		if (!button && revealBody()) button = buttonFor(dialog, action)
		if (!button) {
			feedback = zh ? '当前任务暂不可执行此操作。' : 'Unavailable for this task right now.'
			return
		}
		button.scrollIntoView({ block: 'nearest', behavior: 'instant' })
		if (action === 'describe') button.focus({ preventScroll: true })
		button.click()
	}
	onMount(() => {
		const dialog = trigger.closest('dialog')
		if (!dialog) return
		const listen = (e: KeyboardEvent) => keypress(e, dialog)
		const clearCopy = () => {
			dots = 0
			last = 0
		}
		dialog.addEventListener('keydown', listen)
		window.addEventListener('blur', clearCopy)
		return () => {
			dialog.removeEventListener('keydown', listen)
			window.removeEventListener('blur', clearCopy)
		}
	})
</script>

<button
	bind:this={trigger}
	class="ba-control"
	aria-keyshortcuts="?"
	aria-label={label}
	aria-haspopup="dialog"
	aria-expanded={visible}
	title={label + ' (?)'}
	onclick={() => (visible = true)}
>
	<Keyboard size={16} />
	{#if enabled}<span class="on">{zh ? '快捷键' : 'Keys'}</span>{/if}
</button>
{#if feedback}<span class="feedback" role="status">{feedback}</span>{/if}
{#if visible}
	<Modal title={label} kicker="KEYBOARD · 01" lang={board.props.lang} {close}>
		<label class="enable">
			<input type="checkbox" checked={enabled} onchange={(event) => toggle(event.currentTarget.checked)} />
			{boardScope
				? zh
					? '在此看板启用单键操作'
					: 'Enable single-key actions on this board'
				: zh
					? `为${scope}启用单键操作`
					: `Enable single-key actions for ${scope}`}
		</label>
		<p>
			{zh
				? `仅在任务详情的关闭、上一项、下一项或快捷键按钮获得焦点时生效。输入文字和打开其他窗口时暂停。仅对此账号、本设备和${boardScope ? '本看板' : scope}保存。`
				: `These work when Close, Previous, Next or Task shortcuts has focus in task details. Paused while typing or in another dialog. Saved on this device for this account and ${boardScope ? 'this board' : scope}.`}
		</p>
		{#if writable}
			<p>
				{zh
					? 'T 和 S 会立即保存。删除和移动仍需确认。功能可用性以任务和当前权限为准。'
					: 'T and S save immediately. Deletion and moves still ask for confirmation. Task settings and permissions apply.'}
			</p>
		{/if}
		<dl>
			{#each writable ? [...read, ...edit] : read as row}
				<dt><kbd>{row[0]}</kbd></dt>
				<dd>{row[zh ? 1 : 2]}</dd>
			{/each}
		</dl>
		{#snippet footer()}<button class="action solid" onclick={close}>
				{zh ? '返回任务' : 'Back to task'}
			</button>{/snippet}
	</Modal>
{/if}

<style>
	.on {
		font-size: 0.77rem;
		line-height: 1.35;
	}
	.feedback {
		color: var(--muted);
		font-size: 0.8rem;
		overflow-wrap: anywhere;
	}
	.enable {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		font-weight: 650;
	}
	input {
		accent-color: var(--blue);
		inline-size: 1.05rem;
		block-size: 1.05rem;
		flex: none;
	}
	p,
	dd {
		font-size: 0.86rem;
		line-height: 1.5;
	}
	p {
		color: var(--muted);
		margin: 0 0 0.6rem;
	}
	dl {
		display: grid;
		grid-template-columns: minmax(4rem, 30%) 1fr;
		margin: 0;
	}
	dt,
	dd {
		margin: 0;
		padding: 7px 4px;
		display: flex;
		align-items: center;
		border-top: 1px solid var(--line);
	}
	kbd {
		font:
			650 0.78rem/1.4 ui-monospace,
			monospace;
		padding: 1px 5px;
		border: 1px solid var(--line);
		border-bottom-width: 2px;
		background: var(--paper);
	}
</style>
