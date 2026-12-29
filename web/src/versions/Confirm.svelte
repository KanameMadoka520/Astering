<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { ChevronDown } from '@lucide/svelte'
	import Modal from '../drive/Modal.svelte'
	import { Failure } from '../core/session'
	import { validName, eligible, type Intent, type Context, type Outcome } from './model'
	import { errorText, save, remove, restore } from './service'
	import Impact from './Impact.svelte'
	import { snapshotTitle } from './labels'
	let {
		nav,
		session,
		lang,
		project,
		intent,
		finish,
	}: Context & {
		intent: Intent
		finish: (outcome?: Outcome, refresh?: boolean) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let value = $state(''),
		busy = $state(false),
		skip = $state(false),
		fault = $state(''),
		blocked = $state(false)
	let title = $derived(
		intent.mode === 'save'
			? zh
				? '保存项目版本'
				: 'Save snapshot'
			: intent.mode === 'restore'
				? zh
					? '确认恢复项目内容'
					: 'Review restore'
				: zh
					? '删除保存点'
					: 'Delete snapshot',
	)
	let valid = $derived(
		!busy &&
			!blocked &&
			(intent.mode === 'save'
				? validName(value) && (project.max_permission ?? 0) >= 1
				: intent.mode === 'delete'
					? project.max_permission === 2 && !!value && value === intent.snapshot.name
					: eligible(project, intent.snapshot, intent.plan)),
	)
	let requestId = ''
	function canLeave(document = false) {
		return (
			skip ||
			(!busy &&
				(intent.mode !== 'save' ||
					!value.trim() ||
					(!document && confirm(zh ? '放弃尚未保存的版本名称？' : 'Discard the unsaved snapshot name?'))))
		)
	}
	$effect(() => nav.guard(canLeave))
	function close() {
		if (canLeave()) finish(undefined, blocked || !!fault)
	}
	async function submit() {
		if (!valid) return
		busy = true
		fault = ''
		let result: Outcome
		try {
			const p = project.id!
			if (intent.mode === 'save') {
				requestId ||= crypto.randomUUID()
				const saved = await save(session, p, value, requestId)
				result = { mode: 'save', id: saved.id }
			} else if (intent.mode === 'delete') {
				await remove(session, { project: p, version: intent.snapshot.id }, intent.snapshot, value)
				result = { mode: 'delete' }
			} else {
				requestId ||= crypto.randomUUID()
				const receipt = await restore(
					session,
					{ project: p, version: intent.snapshot.id },
					intent.plan,
					requestId,
				)
				result = { mode: 'restore', ...receipt }
			}
			session.check()
		} catch (e) {
			blocked =
				intent.mode === 'delete' ||
				(e instanceof Failure && e.status >= 400 && e.status < 500 && e.status !== 429)
			fault = errorText(e, zh)
			return
		} finally {
			busy = false
		}
		skip = true
		finish(result)
	}
</script>

<Modal
	{title}
	{lang}
	{close}
	kicker={project.title || '#' + project.id}
	locked={busy}
	wide={intent.mode === 'restore'}
>
	{#if intent.mode === 'save'}
		<p class="notice">
			{zh
				? '保存服务器上的项目资料、任务、公告、布局和附件引用，不包括未提交的编辑和子项目。'
				: 'Captures saved project content, tasks, announcements, layouts and file references. Excludes unsaved drafts and child projects.'}
		</p>
		<form
			onsubmit={(e) => {
				e.preventDefault()
				void submit()
			}}
		>
			<label class="field">
				{zh ? '保存点名称' : 'Snapshot name'}
				<input
					bind:value
					disabled={busy || blocked}
					oninput={() => (requestId = '')}
					required
					autocomplete="off"
					placeholder={zh ? '例如，第一阶段交付前' : 'e.g. Before phase one handoff'}
				/>
			</label>
		</form>
		{#if value && !validName(value)}<span class="critical">
				{zh ? '请输入 1 至 160 个字符。' : 'Use 1 to 160 characters.'}
			</span>{/if}
	{:else if intent.mode === 'delete'}
		<p class="notice">
			{zh
				? '删除仅释放此保存点的引用，不会一并删除网盘原件或仍在使用的任务。若已移出的任务失去最后一个保存点的保护，之后可能按普通 30 天回收规则连同评论、打卡一并清理。该保存点无法找回。'
				: 'Only this snapshot’s references are released. Drive originals and active tasks remain. A removed task losing its last protected snapshot can later be purged with comments and check-ins under the normal 30-day policy. This snapshot cannot be recovered.'}
		</p>
		<label class="field">
			{zh
				? snapshotTitle(intent.snapshot, zh) !== intent.snapshot.name
					? '请输入下方保存点原名确认删除，包含英文前缀'
					: '输入完整的保存点名称确认删除'
				: 'Enter the exact snapshot name to confirm'}
			<strong class="row-name">{intent.snapshot.name}</strong>
			<input bind:value disabled={busy || blocked} autocomplete="off" required />
		</label>
	{:else}
		<details class="restore-target">
			<summary>
				<span class="digits">#{intent.snapshot.sequence}</span>
				<span class="target-name" title={snapshotTitle(intent.snapshot, zh)}>
					{snapshotTitle(intent.snapshot, zh)}
				</span>
				<ChevronDown size={16} aria-hidden="true" />
			</summary>
			<p class="row-name">{snapshotTitle(intent.snapshot, zh)}</p>
		</details>
		<Impact {zh} plan={intent.plan} />
		<p class="notice">
			{zh
				? '恢复本项目的内容、任务、视图、看板分组、公告和附件关系。系统会先自动保留当前内容，方便核对后撤回。'
				: 'Restore project content, tasks, views, columns, announcements and attachments. A snapshot of the current content will be saved first for a reviewed undo.'}
		</p>
		<p class="hint">
			{zh
				? '评论中的附件、当前成员与共享、项目完成和归档状态均会保留。子项目独立。恢复无法撤回外部操作和已发通知。请先处理其他窗口中的草稿，避免之后误覆盖。'
				: 'Comment attachments, membership, sharing and current completion and archive status are preserved. Child projects stay separate. External actions and sent messages cannot be undone. Check other drafts before saving them again.'}
		</p>
	{/if}
	{#if fault}<div class="fault" role="alert">
			<p class="critical">{fault}</p>
			{#if !blocked}<p class="hint">
					{zh
						? '本次提交可能已经完成。不修改内容直接重试，会复用同一请求编号，避免重复执行。'
						: 'The operation may have completed. Retry without changing the input to reuse the same request ID.'}
				</p>{/if}
		</div>{/if}
	{#snippet footer()}
		<button class="action frame" disabled={busy} onclick={close}>
			{blocked ? (zh ? '关闭并核对' : 'Close and review') : localize('misc.cancel', zh ? '取消' : 'Cancel')}
		</button>
		{#if !blocked}<button
				class={['action', intent.mode === 'save' ? 'solid' : 'danger']}
				disabled={!valid}
				onclick={submit}
			>
				{busy
					? zh
						? '正在处理…'
						: 'Working…'
					: intent.mode === 'save'
						? zh
							? '保存版本'
							: 'Save snapshot'
						: intent.mode === 'delete'
							? zh
								? '永久删除'
								: 'Delete permanently'
							: zh
								? '确认恢复'
								: 'Restore now'}
			</button>{/if}
	{/snippet}
</Modal>

<style>
	.restore-target {
		border-block-end: 1px solid var(--line);
	}
	summary {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 8px;
		padding-block: 8px;
		cursor: pointer;
		font-size: 0.875rem;
		font-weight: 650;
		list-style: none;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	.target-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.restore-target[open] summary :global(svg) {
		transform: rotate(180deg);
	}
	.restore-target p {
		margin: 0 0 10px;
	}
	.field,
	.fault {
		margin-top: 14px;
	}
</style>
