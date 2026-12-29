<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import ReadOnlyDraft from './ReadOnlyDraft.svelte'
	import { shortcut } from '../board/shortcut'
	import { tick, untrack, onDestroy } from 'svelte'
	import { Pencil, Check, Save, ListChecks, FileText, ChevronDown, ChevronRight } from '@lucide/svelte'
	import TaskBody from './TaskBody.svelte'
	import { taskDraft } from './drafts'
	import { toggleItem } from './checklist'
	import { bodyReader, usesTaskMarkup } from './media'
	import { editPosition } from './editPosition'
	import { instance } from '../core/instance'
	import type { Session } from '../core/session'
	import type { BoardModel } from '../board/model.svelte'
	import type { Card } from '../board/hierarchy'
	let {
		session,
		task,
		board,
		writable,
	}: { session: Session; task: Card; board: BoardModel; writable: boolean } = $props()
	let lang = $derived(board.props.lang),
		zh = $derived(lang === 'zh-CN')
	const features = instance()
	let remote = $derived(task.description ?? '')
	let ready = $derived(board.props.detail?.id === task.id && writable && !board.mask)
	let canEdit = $derived(ready && !board.props.paused)
	const prepare = bodyReader({ summarize: true })
	// The editor guard and the full-text reader share the same inert preparation.
	let prepared = $derived(
		remote &&
			/<img|<input|<label|<video|<audio|<iframe|<figure|<object|<svg|<details|<summary|<picture|<mention-user|data-checked|data-type|data-id|\bstyle\s*=/i.test(
				remote,
			)
			? prepare(remote, task)
			: undefined,
	)
	let protectedText = $derived(prepared?.protectedBody ?? false)
	let readerBody = $derived(usesTaskMarkup(remote) ? prepared : undefined)
	let active = $state(false),
		base = $state(''),
		body = $state(''),
		initial = $state('')
	let dirty = $derived(active && body !== base),
		saved = $state(false),
		cleanShortcut = $state(false),
		memory = $state(false),
		saving = $state(false)
	const cleanMessage = $derived(zh ? '任务描述没有未保存的更改。' : 'No unsaved description changes.')
	let online = $derived(session.site.online)
	let held = $state(false)
	let offlineDraft = $derived(active && ready && !online && !session.guest)
	let issue = $state<'conflict' | 'failed' | 'pending' | 'review' | ''>('')
	let editId = $state(0),
		confirm = $state(false),
		composing = $state(false)
	let key = $derived('task:' + task.id),
		pending = $derived(board.pending.has(key))
	let box = $state<HTMLElement>()
	const id = $props.id()
	const local = untrack(() => taskDraft(session, task.id))
	let recover = $state(untrack(() => local?.text ?? null))
	let timer: ReturnType<typeof setTimeout> | undefined
	let closeToggle = $state(false)
	let alive = true
	onDestroy(() => {
		alive = false
		clearTimeout(timer)
	})
	$effect(() => {
		if (!dirty && !saving) return
		return board.props.guard?.(
			(unloading) =>
				!unloading &&
				!saving &&
				window.confirm(
					memory || session.guest
						? zh
							? '离开将丢失尚未保存的描述，确定离开吗？'
							: 'Leave without saving this description?'
						: zh
							? '当前修改尚未保存到服务器。保留本机草稿并离开？'
							: 'Changes have not been saved to the server. Keep a draft here and leave?',
				),
		)
	})
	$effect(() => {
		if (!active || saving) return
		if (!canEdit) {
			clearTimeout(timer)
			// The board may process the offline event before this component.
			// A temporary lock on this live editor isn't a recovered draft.
			if (offlineDraft || (ready && board.props.paused && (held || !online))) return
			if (dirty) {
				if (!ready) initial = body
				if (!issue) issue = 'review'
			}
			return
		}
		if (remote === base || issue === 'conflict') return
		issue = 'conflict'
		clearTimeout(timer)
	})
	let autoFocus = $state(false)
	let position = $state.raw<ReturnType<typeof editPosition>>()
	function doubleClick(node: HTMLElement) {
		const edit = (event: MouseEvent) => {
			if (active || !canEdit || pending || protectedText || recover !== null || (summary.total && grouped))
				return
			const target = editPosition(event)
			if (!target) return
			autoFocus = false
			open()
			position = target
		}
		node.addEventListener('dblclick', edit)
		return () => node.removeEventListener('dblclick', edit)
	}
	function open(draft?: string, review = false) {
		if (!canEdit || pending || protectedText) return
		position = undefined
		base = remote
		body = initial = draft ?? remote
		closeToggle = false
		active = true
		editId++
		recover = null
		issue = review ? 'review' : ''
		saved = false
		cleanShortcut = false
		confirm = false
		memory = false
	}
	function revert() {
		if (saving) return
		clearTimeout(timer)
		held = false
		local?.write(null)
		recover = null
		active = false
		confirm = false
		issue = ''
		saved = false
		cleanShortcut = false
	}
	function askDiscard() {
		clearTimeout(timer)
		confirm = true
		void tick().then(() => box?.querySelector<HTMLButtonElement>('[data-keep-description]')?.focus())
	}
	function keepEditing() {
		confirm = false
		plan()
		box?.querySelector<HTMLElement>('[contenteditable=true]')?.focus()
	}
	function visibility() {
		if (
			document.hidden &&
			dirty &&
			online &&
			!held &&
			!issue &&
			!confirm &&
			!composing &&
			!saving &&
			!pending
		)
			void save()
	}
	$effect(() =>
		session.site.listen((reachable) => {
			if (!reachable) disconnect()
		}),
	)
	function disconnect() {
		clearTimeout(timer)
		if (dirty) held = true
	}
	function composition(node: HTMLElement) {
		const shortcut = (e: KeyboardEvent) => {
			if (!ready || e.isComposing || composing || e.keyCode === 229) return
			if (active && e.key === 'Escape') {
				e.preventDefault()
				e.stopPropagation()
				if (saving) return
				if (confirm) keepEditing()
				else if (dirty) askDiscard()
				else {
					revert()
					void tick().then(() => box?.querySelector<HTMLButtonElement>('[data-edit-description]')?.focus())
				}
				return
			}
			if (
				e.defaultPrevented ||
				(!e.ctrlKey && !e.metaKey) ||
				e.altKey ||
				e.shiftKey ||
				e.repeat ||
				e.key.toLowerCase() !== 's'
			)
				return
			const target = e.target
			if (
				!(target instanceof HTMLElement) ||
				target !== document.activeElement ||
				target.matches('input, textarea, select') ||
				(!active && (!canEdit || !target.matches('[data-edit-description]')))
			)
				return
			e.preventDefault()
			if (issue || confirm || saving || !canEdit) return
			if (dirty) void save()
			else if (!pending) {
				cleanShortcut = true
				saved = false
			}
		}
		node.addEventListener('keydown', shortcut)
		const on = () => {
				composing = true
				clearTimeout(timer)
			},
			off = () => {
				composing = false
				plan()
			}
		node.addEventListener('compositionstart', on)
		node.addEventListener('compositionend', off)
		return () => {
			node.removeEventListener('keydown', shortcut)
			node.removeEventListener('compositionstart', on)
			node.removeEventListener('compositionend', off)
		}
	}
	function plan() {
		clearTimeout(timer)
		if (online && !held && canEdit && !composing && !issue && !confirm && body !== base)
			timer = setTimeout(() => void save(), 5000)
	}
	function change(value: string) {
		if (!active) return
		// Network recovery alone never submits text written offline. An edit
		// made after reconnecting starts a fresh autosave window.
		if (value !== body) held = !online
		body = value
		saved = false
		cleanShortcut = false
		memory = !session.guest && !local?.write(value !== base || saving ? value : null)
		plan()
	}
	export function prepareNavigation() {
		if (saving || composing) return false
		// A paused or unconfirmed draft still uses the normal leave guard.
		if (!dirty || !canEdit || !online || held || issue || pending || confirm || session.guest) return true
		return save().then(async () => {
			await tick()
			return alive && !dirty && !saving && !issue && !session.signal.aborted
		})
	}
	async function save(close = false) {
		if (!active || saving || !canEdit || composing || !alive || !online) return
		clearTimeout(timer)
		held = false
		if (issue === 'conflict' || remote !== base) {
			issue = 'conflict'
			return
		}
		if (pending) {
			issue = 'pending'
			return
		}
		if (base === body) {
			if (close) revert()
			return
		}
		const value = body
		saving = true
		issue = ''
		board.pending.add(key)
		try {
			const receipt = await board.props.onupdate({ ...task, description: base }, { description: value })
			if (session.signal.aborted || receipt.id !== task.id || receipt.description === undefined)
				throw Error('Missing receipt')
			const current = receipt.description ?? ''
			base = current
			if (value === body) {
				body = current
				local?.acknowledge(value)
				saved = true
				memory = false
				if (close) {
					active = false
					confirm = false
				}
			} else plan()
		} catch (e) {
			if (alive) {
				issue = (e as { patchConflict?: boolean })?.patchConflict ? 'conflict' : 'failed'
				// Read back the newest version before offering a comparison. Never
				// replay a write automatically after a timeout or ambiguous receipt.
				const status = (e as { status?: number })?.status
				// The mutation path already re-reads on denied writes.
				if (status !== 403 && status !== 404)
					await session.cache.invalidateQueries({ queryKey: ['task', task.id] }, { cancelRefetch: false })
				await tick()
				if (!composing) box?.querySelector('.compare')?.scrollIntoView({ block: 'nearest' })
			}
		} finally {
			board.pending.delete(key)
			saving = false
		}
	}
	async function resolve() {
		if (
			!online ||
			!canEdit ||
			!window.confirm(
				zh
					? '按当前服务器版本重新核对并提交你的草稿？如有新变动，提交会停止。'
					: 'Submit your draft against the version shown? A new conflict will stop the save.',
			)
		)
			return
		base = remote
		issue = ''
		await save()
	}
	async function toggle(index: number, value: boolean) {
		if (!online || pending || active || !canEdit || protectedText || recover !== null) return
		const next = toggleItem(remote, index, value)
		if (next === undefined) return
		open()
		closeToggle = true
		initial = next
		change(next)
		await save(true)
		await tick()
		const row =
			box?.querySelector<HTMLInputElement>('[data-step="' + index + '"]') ??
			box?.querySelectorAll<HTMLInputElement>('li[data-type=taskItem]>input')[index]
		if (alive && row && document.activeElement?.matches('body,dialog')) row.focus({ preventScroll: true })
	}
	let summary = $derived(prepared?.summary ?? { groups: [], done: 0, total: 0 })
	let asStages = $state<boolean>()
	let grouped = $derived(asStages ?? summary.total >= 12)
	let unfolded = $state.raw<number[]>([])
	let userToggled = $state(false)
	let rescue = $derived(
		!board.mask && board.props.detail?.id === task.id && !ready ? (active && dirty ? body : recover) : null,
	)
	const canCheck = $derived(online && canEdit && !protectedText && !pending && recover === null)
	function expand(i: number) {
		if (!userToggled)
			unfolded = [
				Math.max(
					0,
					summary.groups.findIndex((g) => g.items.some((t) => !t.checked)),
				),
			]
		userToggled = true
		unfolded = unfolded.includes(i) ? unfolded.filter((n) => n !== i) : [...unfolded, i]
	}
	let nextGroup = $derived(
		Math.max(
			0,
			summary.groups.findIndex((g) => g.items.some((t) => !t.checked)),
		),
	)
</script>

<svelte:document onvisibilitychange={visibility} />

{#if remote || ready || active || rescue !== null}
	<section
		class="description"
		data-local-description={active && ready && !session.guest ? '' : undefined}
		bind:this={box}
		aria-label={board.t('body')}
		{@attach doubleClick}
		{@attach composition}
	>
		<div class="commands">
			<strong>{board.t('body')}</strong>
			{#if !active && summary.total}
				<span class="digits">{summary.done} / {summary.total}</span>
				<progress
					max={summary.total}
					value={summary.done}
					aria-label={zh ? '清单完成进度' : 'Checklist progress'}
				></progress>
				<button class="ba-control" onclick={() => (asStages = !grouped)}>
					{#if grouped}<FileText size={15} />{zh ? '查看原文' : 'Full text'}{:else}<ListChecks size={15} />{zh
							? '按阶段查看'
							: 'Phases'}{/if}
				</button>
			{/if}
			{#if !active && canEdit && !protectedText && recover === null}
				<button
					class="ba-control"
					data-edit-description
					disabled={pending}
					{@attach shortcut('describe')}
					onclick={(e) => {
						autoFocus = e.detail === 0
						open()
					}}
				>
					<Pencil size={14} />{localize('menu.edit', zh ? '编辑描述' : 'Edit description')}
				</button>
			{/if}
		</div>
		{#if !active}<span class="description-notice" role="status">
				{cleanShortcut ? cleanMessage : ''}
			</span>{/if}
		{#if rescue !== null}
			<ReadOnlyDraft
				{zh}
				html={rescue}
				disabled={saving}
				discard={() => {
					if (window.confirm(zh ? '丢弃本机保存的描述草稿？' : 'Discard your local description draft?'))
						revert()
				}}
			/>
			<TaskBody {lang} {session} {task} html={remote} prepared={readerBody} />
		{:else if active && !(saving && closeToggle)}
			{#if issue === 'conflict' || issue === 'review' || issue === 'failed' || !ready}
				<div class="compare">
					<p role="alert">
						{!ready
							? zh
								? '当前无法编辑，请先复制你的草稿。'
								: 'Editing is unavailable. Copy your draft first.'
							: issue === 'review'
								? zh
									? '这是本机草稿，请与服务器版本核对后再保存。'
									: 'Review this local draft against the saved description.'
								: issue === 'conflict'
									? zh
										? '其他人已修改描述。自动保存已暂停，请核对后再提交。'
										: 'The description changed. Autosave paused. Compare both versions.'
									: zh
										? '未能确认保存，自动保存已暂停。请核对后重试。'
										: 'Save unconfirmed. Autosave paused. Check before retrying.'}
					</p>
					<strong>{zh ? '服务器版本' : 'Saved version'}</strong>
					<TaskBody {lang} {session} {task} html={remote} prepared={readerBody} />
					<strong>{zh ? '你的草稿' : 'Your draft'}</strong>
				</div>
			{:else if issue === 'pending'}<p role="status">
					{zh ? '任务正在更新，请稍后点击保存。' : 'A task update is pending. Save again when it finishes.'}
				</p>{/if}
			{#key editId}
				{#await openView('tasks/AttachmentEditor', () => import('./AttachmentEditor.svelte'))}
					<span role="status">{board.t('loading')}</span>
				{:then editor}
					<div>
						<editor.default
							{autoFocus}
							{position}
							{task}
							{session}
							{lang}
							{initial}
							{change}
							label={localize('task.attributes.description', zh ? '任务描述' : 'Task description')}
							disabled={!canEdit && !offlineDraft}
							allowUpload={online && canEdit && features?.data?.task_attachments_enabled !== false}
						/>
					</div>
				{:catch}
					<p role="alert">{zh ? '编辑器未能加载。' : 'Could not load the editor.'}</p>
					<button class="ba-control" onclick={() => editId++}>
						{localize('loadingError.tryAgain', zh ? '重试' : 'Retry')}
					</button>
				{/await}
			{/key}
			{#if memory}<p role="alert">
					{zh
						? '本机草稿无法更新。可能已在另一窗口继续编辑，请先保存到服务器。'
						: 'Could not update this device’s draft. Another tab may be editing. Save to the server before leaving.'}
				</p>{/if}
			<div class="commands">
				<span role="status">
					{saving
						? localize('misc.saving', zh ? '正在保存…' : 'Saving…')
						: saved
							? localize('misc.saved', zh ? '已保存' : 'Saved')
							: cleanShortcut
								? cleanMessage
								: confirm
									? zh
										? '放弃尚未保存的描述？'
										: 'Discard unsaved description changes?'
									: dirty && !online
										? zh
											? '离线编辑中，联网后请保存'
											: 'Editing offline. Save when reconnected.'
										: dirty && held && !issue
											? zh
												? '网络已恢复，请保存或继续编辑'
												: 'Back online. Save or continue editing.'
											: dirty && !issue && canEdit
												? zh
													? '停笔 5 秒后自动保存'
													: 'Saves after 5 seconds'
												: dirty
													? zh
														? '未保存'
														: 'Unsaved'
													: ''}
				</span>
				{#if confirm}
					<button class="ba-control" data-keep-description onclick={keepEditing}>
						{zh ? '继续编辑' : 'Keep editing'}
					</button>
					<button class="ba-control" disabled={saving} onclick={revert}>
						{zh ? '确认放弃草稿' : 'Discard draft'}
					</button>
				{:else}
					<button class="ba-control" disabled={saving} onclick={() => (dirty ? askDiscard() : revert())}>
						{dirty ? (zh ? '放弃' : 'Discard') : zh ? '完成' : 'Done'}
					</button>
					{#if dirty}
						{#if issue === 'conflict'}
							<button class="ba-control ba-solid" disabled={!online || pending || !canEdit} onclick={resolve}>
								<Check size={15} />{zh ? '核对后使用草稿' : 'Use reviewed draft'}
							</button>
						{:else}
							<button
								class="ba-control ba-solid"
								disabled={!online || pending || !canEdit || composing}
								onclick={() => save()}
							>
								<Save size={15} />{localize('misc.save', zh ? '保存描述' : 'Save description')}
							</button>
						{/if}
					{/if}
				{/if}
			</div>
		{:else}
			{#if saving}<span role="status">{zh ? '正在更新清单…' : 'Updating checklist…'}</span>{/if}
			{#if ready && protectedText}
				<p>
					{zh
						? '为保护特殊格式和嵌入内容，描述只读。'
						: 'This description is read-only to preserve embedded media and special formatting.'}
				</p>
			{:else if ready && recover !== null}
				<div class="commands">
					<span>{zh ? '本机保留了一份草稿' : 'A draft is available on this device'}</span>
					<button class="ba-control" onclick={() => open(recover!, true)}>
						{zh ? '查看草稿' : 'Review draft'}
					</button>
					<button
						class="ba-control"
						onclick={() => {
							if (window.confirm(zh ? '永久丢弃本机草稿？' : 'Discard the local draft permanently?')) revert()
						}}
					>
						{zh ? '丢弃' : 'Discard'}
					</button>
				</div>
			{/if}
			{#if summary.total && grouped}
				{#each summary.groups as group, i (i)}
					{const done = $derived(group.items.filter((row) => row.checked).length)}
					{const expanded = $derived(userToggled ? unfolded.includes(i) : i === nextGroup)}
					<button class="group" aria-expanded={expanded} onclick={() => expand(i)}>
						{#if expanded}<ChevronDown size={16} />{:else}<ChevronRight size={16} />{/if}
						<strong>{group.head || (zh ? '未分组' : 'Ungrouped')}</strong><span class="digits">
							{done} / {group.items.length}
						</span>
					</button>
					{#if expanded}
						{#each group.items as row (row.index)}
							<div class="step" style:margin-inline-start={Math.min(3, row.level) + 'rem'}>
								<input
									type="checkbox"
									data-step={row.index}
									id={id + '-' + row.index}
									aria-label={(zh ? '清单项 ' : 'Checklist item ') +
										(row.index + 1) +
										' · ' +
										row.text.slice(0, 100)}
									checked={row.checked}
									disabled={!canCheck}
									onchange={(e) => {
										e.currentTarget.checked = row.checked
										void toggle(row.index, !row.checked)
									}}
								/>
								{#if row.html}
									<TaskBody {lang} {session} {task} html={row.html} />
								{:else}<label for={id + '-' + row.index}>
										{row.text || (zh ? '未命名清单项' : 'Untitled item')}
									</label>{/if}
							</div>
						{/each}
					{/if}
				{/each}
			{:else if remote}
				<TaskBody
					{task}
					html={remote}
					prepared={readerBody}
					{lang}
					{session}
					change={canCheck ? toggle : undefined}
				/>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.description {
		min-width: 0;
		margin-block: 1.2rem;
	}
	.commands,
	.group,
	.step {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.commands {
		flex-wrap: wrap;
		margin-block: 0.6rem;
		font-size: 0.86rem;
	}
	.commands > strong,
	.commands > span:first-child {
		margin-inline-end: auto;
	}
	.description-notice {
		font-size: 0.86rem;
		color: var(--muted);
	}
	progress {
		width: 3.75rem;
		height: 0.3rem;
		accent-color: var(--blue);
	}
	.group {
		border: none;
		border-block-start: 1px solid var(--line);
		background: var(--paper);
		width: 100%;
		padding: 0.55rem 0.6rem;
		color: inherit;
		text-align: start;
		font: inherit;
		cursor: pointer;
	}
	.group strong {
		flex: 1;
	}
	.group .digits {
		font-size: 0.82rem;
	}
	.step {
		padding: 0.32rem 0.6rem;
		border-block-end: 1px dotted var(--line);
		line-height: 1.55;
		cursor: pointer;
	}
	.step input {
		width: 1.18rem;
		height: 1.18rem;
		flex: none;
		margin: 0;
		accent-color: var(--blue);
	}
	.step label {
		flex: 1;
		cursor: pointer;
	}
	.step :global(.task-body p) {
		margin: 0;
	}
	.step input:checked + label,
	.step input:checked + :global(.task-body) {
		color: var(--muted);
		text-decoration: line-through;
	}
	.compare {
		padding: 0.7rem;
		border-inline-start: 3px solid var(--accent);
		background: var(--paper);
		margin-block: 0.6rem;
	}
	.compare p {
		margin-block: 0 0.6rem;
	}
	@media (pointer: coarse) {
		.step,
		.group {
			min-height: 44px;
		}
	}
</style>
