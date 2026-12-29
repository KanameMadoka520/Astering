<script lang="ts" module>
	import { detailAsset, inspectChunk, type ChunkIssue } from './chunkRecovery'
	import { openView } from '../core/viewLoader'
	// Only the immutable component is shared. Each task gets a fresh keyed
	// instance. A second visit should never flash a loading state or wait on
	// another asynchronous import after a successful module load.
	let loaded: typeof import('./DetailFields.svelte') | undefined
	let asset: string | undefined
	let pending: Promise<typeof import('./DetailFields.svelte')> | undefined
	// An explicit card activation can start the static module before route
	// updates, focus and layout. The drawer consumes the same result or error.
	export function beginFields(manual = false) {
		if (loaded || pending) return
		const links = document.head.getElementsByTagName('link')
		const start = links.length
		const attempt = openView('board/DetailFields', () => import('./DetailFields.svelte'), manual).then(
			(component) => (loaded = component),
		)
		pending = attempt
		asset ??= detailAsset(links, start)
		void attempt.catch(() => {
			// Share an in-flight read across drawer openings, never a permanent
			// rejection. The current drawer keeps its error until explicit retry.
			if (pending === attempt) pending = undefined
		})
	}
	function fields(retry: number) {
		beginFields(retry > 0)
		return loaded ?? pending!
	}
</script>

<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import Subscribe from '../notifications/Subscribe.svelte'
	import { tracking } from '../time/gate'
	import { shortcut, type Property } from './shortcut'
	import ShortcutMenu from './ShortcutMenu.svelte'
	import { Star, Timer, Settings2, CalendarDays } from '@lucide/svelte'
	import {
		Check,
		ChevronLeft,
		ChevronRight,
		Copy,
		GitBranch,
		Pencil,
		RotateCcw,
		Target,
	} from '@lucide/svelte'
	import { flushSync, onDestroy, onMount, tick, untrack } from 'svelte'
	import { completed, dueTime, safeColor } from './cards'
	import { trail, type Card } from './hierarchy'
	import type { BoardModel } from './model.svelte'
	import type DetailFields from './DetailFields.svelte'
	import Drawer from './Drawer.svelte'
	import DetailColumn from './DetailColumn.svelte'
	import TitleEdit from './TitleEdit.svelte'
	import Cover from './Cover.svelte'
	import { dateLabel } from '../tasks/due'
	import { epoch, lastAllDayDate, type DateKey } from '../views/schedule'
	import { followLink } from '../views/links'

	let {
		board,
		pageOrder,
		shortcuts = false,
		returnToProject,
	}: {
		shortcuts?: boolean
		returnToProject?: () => void
		board: BoardModel
		pageOrder?: { cards: Card[]; display: Map<number, number> }
	} = $props()
	const tracker = tracking()
	// Keep the interactive heading, status and primary actions in the board
	// chunk. Only load the editor, documents and discussion on a task visit.
	let online = $derived(board.props.session?.site.online ?? true)
	let unsaved = $state(false)
	const lifetime = new AbortController()
	onDestroy(() => lifetime.abort())
	function leaving() {
		const session = board.props.session
		session?.navigation.begin(session.signal)
	}
	let recovering = $state(false)
	let detailFields = $state<ReturnType<typeof DetailFields>>()
	let closing = $state(false)
	let switching = $state<number>()
	async function dismissButton() {
		if (closing || switching !== undefined) return
		const fields = detailFields
		if (!fields) return board.closeDetail()
		const { session, selection } = board.props
		const address = location.href
		closing = true
		try {
			if (
				(await fields.prepareDescriptionNavigation()) &&
				!lifetime.signal.aborted &&
				!session?.signal.aborted &&
				board.props.session === session &&
				board.props.selection === selection &&
				detailFields === fields &&
				location.href === address
			)
				board.closeDetail()
		} finally {
			closing = false
		}
	}
	// Keep the first mobile paint small. Only already loaded code
	// can handle a shortcut synchronously. Keep edits and deep links eager.
	let bodyReady = $state(
		untrack(
			() =>
				!loaded ||
				!shortcuts ||
				!!returnToProject ||
				board.props.view.view_kind !== 'kanban' ||
				!matchMedia('(max-width: 600px)').matches ||
				!!location.hash ||
				board.drafts.size > 0,
		),
	)
	onMount(() => {
		if (bodyReady) return
		let idle: number | undefined
		const finish = () => {
			bodyReady = true
		}
		let frame = requestAnimationFrame(() => {
			if (bodyReady) return
			if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function')
				idle = requestIdleCallback(finish, { timeout: 48 })
			else frame = requestAnimationFrame(finish)
		})
		return () => {
			cancelAnimationFrame(frame)
			if (idle !== undefined) cancelIdleCallback(idle)
		}
	})
	function revealBody() {
		if (bodyReady) return false
		flushSync(() => (bodyReady = true))
		return true
	}

	let fieldAttempt = $state(0)
	let issue = $state<ChunkIssue>()
	let zh = $derived(board.props.lang === 'zh-CN')
	let failure = $derived(
		!online || issue === 'offline'
			? zh
				? '连接中断，请在网络恢复后重试。'
				: 'Connection interrupted. Retry when online.'
			: issue === 'expired'
				? zh
					? '登录已失效或资源不可访问，请保存修改后重新登录。'
					: 'The session expired or access was denied. Save your changes and sign in again.'
				: issue === 'missing'
					? zh
						? '此版本的资源已移除。保存好修改后，可以刷新获取新版。'
						: 'This resource is missing. Save changes and reload to get the new build.'
					: issue === 'invalid'
						? zh
							? '服务器返回了网页或其他格式，无法加载任务组件。'
							: 'The server sent a web page or another unsupported response.'
						: '',
	)
	// WebKit can retain a failed module response after a normal page reload.
	// Revalidate the exact hashed, same-origin preload without private cookies
	// only after explicit user action. A newer deployment may remove the
	// previous hash, so always allow the subsequent guarded document reload.
	async function reload(force = false) {
		const { session, canReload: clean, selection } = board.props
		if (recovering || !online || !clean || session?.signal.aborted) return
		unsaved = !clean()
		if (unsaved) return
		const url = location.href
		if (force) {
			location.reload()
			return
		}
		let result: ChunkIssue
		const controller = new AbortController()
		const abort = () => controller.abort()
		lifetime.signal.addEventListener('abort', abort)
		session?.signal.addEventListener('abort', abort)
		const timer = setTimeout(abort, 2400)
		recovering = true
		try {
			if (asset) {
				const response = await fetch(asset, {
					cache: 'reload',
					credentials: 'omit',
					referrerPolicy: 'no-referrer',
					redirect: 'error',
					signal: controller.signal,
				})
				result = await inspectChunk(response)
			}
		} catch {
			result = 'offline'
		} finally {
			clearTimeout(timer)
			lifetime.signal.removeEventListener('abort', abort)
			session?.signal.removeEventListener('abort', abort)
			recovering = false
		}
		if (
			lifetime.signal.aborted ||
			session?.signal.aborted ||
			board.closed ||
			board.props.session !== session ||
			board.props.selection !== selection ||
			location.href !== url ||
			!online
		)
			return
		unsaved = !clean()
		issue = result
		if (!result && !unsaved) location.reload()
	}
	let t = $derived(board.t)
	let task = $derived(board.detail)
	let done = $derived(task && completed(task))
	let due = $derived(task && dueTime(task))
	const scheduleEdges = ['start_date', 'end_date'] as const
	let editingFields = $state<number>()
	let propertyAttempt = $state(0)
	let dateAttempt = $state(0)
	let pickingDate = $state<number>()
	let confirmDate = $state(false)
	let dateTrigger = $state<HTMLButtonElement>()
	let dateField = $state<DateKey>('due_date')
	let dateReturn: HTMLButtonElement | undefined
	async function closeDate() {
		pickingDate = undefined
		const trigger = dateReturn
		dateReturn = undefined
		await tick()
		if (trigger?.isConnected) trigger.focus({ preventScroll: true })
	}
	let startAt = $state<Property>()
	let propertyReturn: HTMLButtonElement | undefined
	async function closeProperty() {
		editingFields = undefined
		const trigger = propertyReturn
		propertyReturn = undefined
		await tick()
		if (trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true })
	}
	function openProperty(field?: Property, trigger?: HTMLButtonElement) {
		if (!task || !writable || pending) return
		if (field === 'due') {
			openDate('due_date', true, dateTrigger)
			return
		}
		if (field === 'reminder' && (!canPickDate || board.props.paused)) return
		propertyReturn =
			trigger ?? (document.activeElement instanceof HTMLButtonElement ? document.activeElement : undefined)
		startAt = field
		editingFields = task.id
	}
	function openDate(field: DateKey, confirmSelection: boolean, trigger?: HTMLButtonElement) {
		if (!task || !canPickDate || pending) return
		dateField = field
		dateReturn = trigger
		confirmDate = confirmSelection
		pickingDate = task.id
	}
	function favorite(current: Card) {
		if (!board.editableDetail(current) || current.id !== task?.id || board.props.session?.guest || pending)
			return
		void board.run(key, () => board.props.onupdate(current, { is_favorite: !current.is_favorite }), 'saved')
	}
	let editing = $state<number | null>(null)
	let writable = $derived(task && board.editableDetail(task))
	let canPickDate = $derived(
		writable &&
			!board.mask &&
			!!board.props.session &&
			!board.props.session.guest &&
			board.props.detail?.id === task?.id,
	)
	let key = $derived('task:' + task?.id)
	let pending = $derived(board.pending.has(key))
	let display = $derived(task && pageOrder?.display.has(task.id) ? pageOrder.display : board.index.display)
	let parent = $derived(task && display.get(task.id))
	let path = $derived(task ? trail(board.index, task.id, display) : '')
	let lane = $derived(
		board.columns.find(
			(col) => col.lane.id === board.lastCard?.lane && col.cards.some((card) => card.id === task?.id),
		) ?? board.columns.find((col) => col.cards.some((card) => card.id === task?.id)),
	)
	let ordered = $derived(pageOrder?.cards ?? lane?.cards)
	let pos = $derived(ordered?.findIndex((card) => card.id === task?.id) ?? -1)
	let previous = $derived(pos > 0 ? ordered?.[pos - 1] : undefined)
	let next = $derived(pos >= 0 ? ordered?.[pos + 1] : undefined)

	let editButton = $state<HTMLButtonElement>()
	let error = $derived(board.errors.get(key))
	let copyStatus = $state('')
	function select(card?: Card) {
		if (!card || !board.index.loaded.has(card.id)) return
		const fromLane = lane?.lane.id
		board.props.onselect(card.id, true)
		if (board.props.selection !== card.id) return
		board.rememberCard(card.id, fromLane)
		copyStatus = ''
		editing = null
		editingFields = undefined
		propertyReturn = undefined
		pickingDate = undefined
	}
	async function selectAdjacent(card?: Card) {
		if (!card || closing || switching !== undefined) return
		const fields = detailFields
		const { selection, session } = board.props
		const address = location.href
		const ready = fields?.prepareDescriptionNavigation() ?? true
		if (typeof ready === 'boolean') {
			if (ready) select(card)
			return
		}
		switching = card.id
		try {
			if (
				(await ready) &&
				!lifetime.signal.aborted &&
				!session?.signal.aborted &&
				!board.props.paused &&
				board.props.session === session &&
				board.props.selection === selection &&
				detailFields === fields &&
				location.href === address
			)
				select(card)
		} finally {
			switching = undefined
		}
	}
	async function finish() {
		editing = null
		await tick()
		editButton?.focus({ preventScroll: true })
	}
	async function copy(card: Card) {
		try {
			await navigator.clipboard.writeText(card.title ?? '')
			if (task?.id === card.id) copyStatus = t('copied')
		} catch {
			if (task?.id === card.id) copyStatus = t('copyError')
		}
	}
</script>

<svelte:window onbeforeunload={leaving} />

{#snippet locate(current: Card)}
	<button
		class="ba-control"
		title={t('locate')}
		aria-label={t('locate')}
		onclick={() => {
			board.rememberCard(current.id, lane?.lane.id)
			board.closeDetail()
		}}
	>
		<Target size={16} />
	</button>
{/snippet}

<Drawer
	title={t('details')}
	closeLabel={t('close')}
	dismiss={() => board.closeDetail()}
	{dismissButton}
	closing={closing || switching !== undefined}
	detail
	endJump={bodyReady && task && !board.mask
		? {
				label: zh ? '跳到任务详情底部' : 'Jump to end of task details',
				destination: zh ? '任务详情底部' : 'End of task details',
			}
		: undefined}
>
	{#if task}
		{const current = $derived(task)}
		<div class="ba-row navigation" data-voice-reference={!board.mask ? '/tasks/' + current.id : undefined}>
			<span class="address">
				<span class="id" style:--mark={safeColor(task.hex_color)}>
					{task.identifier || '#' + (task.index || task.id)}
				</span>
				<span class="where">{lane?.lane.title}</span>
			</span>
			{#if lane && ordered && pos >= 0}
				<button
					class="ba-control"
					aria-disabled={!previous || closing || switching !== undefined}
					aria-busy={(switching !== undefined && switching === previous?.id) || undefined}
					title={t('previousTask')}
					aria-label={t('previousTask')}
					onclick={() => selectAdjacent(previous)}
				>
					<ChevronLeft class="flow-icon" size={18} />
				</button>
				<button
					class="ba-control"
					aria-disabled={!next || closing || switching !== undefined}
					aria-busy={(switching !== undefined && switching === next?.id) || undefined}
					title={t('nextTask')}
					aria-label={t('nextTask')}
					onclick={() => selectAdjacent(next)}
				>
					<ChevronRight class="flow-icon" size={18} />
				</button>
			{/if}
			{#if board.index.loaded.has(current.id)}
				<span class="mobile-locate">{@render locate(current)}</span>
			{/if}
		</div>
		{#key task.id}
			{#if board.owned}
				{const source = $derived(board.props.scope?.sources.get(current.project_id!))}
				<p class="path">
					{board.props.lang === 'zh-CN' ? '所属项目' : 'Source project'} ·
					{#if source?.id && source.id > 0 && source.title && board.props.onproject}
						<a
							href={'/projects/' + source.id}
							onclick={(event) => followLink(event, () => board.props.onproject?.(source.id!))}
						>
							{source.title}
						</a>
					{:else}{source?.title || '—'}{/if}
					{#if !writable}
						· {t(source?.is_archived ? 'archived' : 'read')}{/if}
				</p>
			{:else if !board.mask && (board.props.project.id ?? 0) > 0 && current.project_id && current.project_id !== board.props.project.id && board.props.session && !board.props.session.guest && board.props.onlinked}
				<button class="ba-control path" onclick={() => board.props.onlinked?.(current.id)}>
					<GitBranch size={16} />{board.props.lang === 'zh-CN'
						? '前往所属项目中的任务'
						: 'Open task in its project'} · #{current.project_id}
				</button>
			{/if}
			{#if path && parent !== undefined}
				{#if board.index.loaded.has(parent)}
					<button
						class="ba-control path"
						aria-disabled={closing || switching !== undefined}
						onclick={() => selectAdjacent(board.index.loaded.get(parent!)?.task)}
					>
						<GitBranch size={16} />
						{path}
					</button>
				{:else}
					<p class="path">{path}</p>
				{/if}
			{/if}
			{#if (writable && editing === task.id) || ((writable || board.props.detail?.id === task.id) && board.drafts.has(task.id))}
				<TitleEdit {board} {task} onfinish={finish} suspended={!writable} />
			{:else}
				<h3>{task.title}</h3>
			{/if}
			<div class="ba-row tools">
				{const personalSession = $derived(
					board.props.session &&
						!board.props.session.guest &&
						current.id > 0 &&
						board.props.detail?.id === current.id
						? board.props.session
						: undefined,
				)}
				{#if writable}
					{#if !task.routine?.enabled || (board.props.oncheckin && !task.routine.paused)}
						<button
							{@attach shortcut('toggle')}
							class="ba-control ba-solid"
							aria-disabled={pending}
							onclick={() => board.toggle(current)}
						>
							{#if done}<RotateCcw size={15} />{:else}<Check size={15} />{/if}
							{task.routine?.enabled ? t(done ? 'uncheck' : 'checkin') : t(done ? 'reopen' : 'done')}
						</button>
					{/if}
					{#if board.undoCheckIn?.task === current.id}
						<button class="ba-control" onclick={() => board.revertCheckIn()}>{t('undo')}</button>
					{/if}
					{#if board.props.session}
						<button
							class="ba-control"
							aria-label={localize('project.list.editTask', zh ? '编辑任务' : 'Edit task')}
							disabled={pending}
							onclick={(event) => openProperty(undefined, event.currentTarget)}
						>
							<Settings2 size={15} />
							<span class="desktop-caption">
								{localize('project.list.editTask', zh ? '编辑任务' : 'Edit task')}
							</span>
							<span class="mobile-caption">{localize('menu.edit', zh ? '编辑' : 'Edit')}</span>
						</button>
						{#if canPickDate}
							<button
								class="ba-control"
								disabled={pending}
								aria-haspopup="dialog"
								aria-label={localize('task.attributes.dueDate', zh ? '截止日期' : 'Due date')}
								bind:this={dateTrigger}
								onclick={(event) => openDate('due_date', false, event.currentTarget)}
							>
								<CalendarDays size={15} />
								<span class="desktop-caption">
									{localize('task.attributes.dueDate', zh ? '截止日期' : 'Due date')}
								</span>
								<span class="mobile-caption">{localize('task.attributes.dueDate', zh ? '截止' : 'Due')}</span>
							</button>
							{#if pickingDate === current.id}
								{#key dateAttempt}
									{#await openView('tasks/DueDate', () => import('../tasks/DueDate.svelte'), dateAttempt > 0)}
										<span role="status">{t('loading')}</span>
									{:then picker}
										<picker.default
											{board}
											task={current}
											close={closeDate}
											confirmSelection={confirmDate}
											field={dateField}
										/>
									{:catch}
										<span role="alert">
											{zh ? '无法加载日期选择器。' : 'Could not load the date picker.'}
										</span>
										<button
											class="ba-control"
											data-retry-date
											disabled={!online}
											onclick={() => dateAttempt++}
										>
											{t('retry')}
										</button>
										<button class="ba-control" onclick={closeDate}>{t('close')}</button>
									{/await}
								{/key}
							{/if}
						{/if}
						{#if editingFields === current.id}
							{#key propertyAttempt}
								{#await openView('tasks/Properties', () => import('../tasks/Properties.svelte'), propertyAttempt > 0)}
									<span role="status">{t('loading')}</span>
								{:then panel}
									<panel.default {board} {startAt} task={current} close={closeProperty} />
								{:catch}
									<span role="alert">{zh ? '无法加载任务设置。' : 'Could not load task settings.'}</span>
									<button
										class="ba-control"
										data-retry-property
										disabled={!online}
										onclick={() => propertyAttempt++}
									>
										{t('retry')}
									</button>
									<button class="ba-control" onclick={closeProperty}>{t('close')}</button>
								{/await}
							{/key}
						{/if}
					{/if}
					{#if editing !== task.id && !board.drafts.has(task.id)}
						<button
							class="ba-control tool-icon"
							title={t('rename')}
							bind:this={editButton}
							onclick={() => (editing = current.id)}
						>
							<Pencil size={15} />
							<span class="tool-label">{t('rename')}</span>
						</button>
					{/if}
				{/if}
				{#if personalSession && tracker?.enabled()}
					<button
						class="ba-control tool-icon"
						title={zh ? '工时' : 'Time'}
						onclick={() => tracker?.open(current.id!)}
					>
						<Timer size={15} /><span class="tool-label">
							{zh ? '工时' : 'Time'}
						</span>{#if current.time_entries_count}
							· {current.time_entries_count}{/if}
					</button>
				{/if}
				<div class="detail-utilities">
					{#if personalSession}
						<Subscribe
							kind="task"
							id={current.id}
							session={personalSession}
							lang={board.props.lang}
							subscription={current.subscription}
							collapseAtNarrow
						/>
					{/if}
					{#if board.props.session && !board.props.session.guest && !board.mask}
						{#if writable}
							<button
								class="ba-control"
								{@attach shortcut('favorite')}
								aria-pressed={!!current.is_favorite}
								aria-label={localize('task.detail.actions.favorite', zh ? '收藏任务' : 'Favorite task')}
								title={localize('task.detail.actions.favorite', zh ? '收藏任务' : 'Favorite task')}
								disabled={pending}
								onclick={() => favorite(current)}
							>
								<Star size={15} fill={current.is_favorite ? 'currentColor' : 'none'} />
							</button>
						{/if}
						{#if shortcuts}
							<ShortcutMenu
								{board}
								task={current}
								writable={!!writable}
								editing={editing === current.id ||
									editingFields === current.id ||
									board.drafts.has(current.id)}
								{openProperty}
								{revealBody}
								{returnToProject}
							/>
						{/if}
					{/if}
					<button class="ba-control" title={t('copy')} aria-label={t('copy')} onclick={() => copy(current)}>
						<Copy size={15} />
					</button>
					{#if board.index.loaded.has(task.id)}
						<span class="desktop-locate">{@render locate(current)}</span>
					{/if}
				</div>
				<span role="status">{pending ? t('saving') : copyStatus}</span>
			</div>
			{#if board.props.retryDetail}
				<div role="alert" class="ba-row ba-issue">
					{zh
						? '无法刷新任务。暂时显示上次读取的内容，已暂停编辑。'
						: 'Unable to refresh this task. Showing the last loaded version with editing paused.'}
					<button class="ba-control" onclick={board.props.retryDetail}>{t('retry')}</button>
				</div>
			{:else if !writable && board.props.detail?.id === current.id && !board.owned}
				<p role="status" class="read-level">{t(board.props.project.is_archived ? 'archived' : 'read')}</p>
			{/if}
			{#if error}<p class="ba-issue" role="alert">{t(error)}</p>{/if}
			{#if bodyReady}
				{#if lane && writable && board.manual && board.props.view.view_kind === 'kanban'}
					<DetailColumn {board} task={current} lane={lane.lane} />
				{/if}
				{#if task.cover_image_attachment_id && board.props.getcover}
					<Cover {task} {board} fetchCover={board.props.getcover} />
				{/if}
				<dl class="facts">
					<div class="fact">
						<dt>{t('status')}</dt>
						<dd data-task-status>{t(task.done ? 'complete' : 'incomplete')}</dd>
					</div>
					{#each scheduleEdges as field}
						{const label = $derived(dateLabel(field, zh))}
						{const civil = $derived(
							task.all_day &&
								(field === 'start_date' ? task.all_day_start : lastAllDayDate(task.all_day_end)),
						)}
						{const stamp = $derived(task.all_day ? undefined : epoch(task[field]))}
						{#snippet dateValue()}
							{#if civil}<time datetime={civil}>{civil}</time>
							{:else if stamp !== undefined}<time datetime={task[field]}>
									{board.date.format(stamp)}
								</time>{/if}
						{/snippet}
						{#if civil || stamp !== undefined || canPickDate}
							<div class={['fact', { unset: !civil && stamp === undefined }]}>
								<dt>{label}</dt>
								<dd>
									{#if canPickDate}
										<button
											class="ba-control date"
											aria-label={label}
											aria-haspopup="dialog"
											disabled={pending}
											onclick={(event) => openDate(field, true, event.currentTarget)}
										>
											{#if civil || stamp !== undefined}
												{@render dateValue()}
											{:else}
												<span class="desktop-caption">{zh ? '设置日期' : 'Set date'}</span>
												<span class="mobile-caption">
													{field === 'start_date'
														? localize('task.attributes.startDate', zh ? '开始' : 'Start')
														: localize('task.attributes.endDate', zh ? '结束' : 'End')}
												</span>
											{/if}
										</button>
									{:else}{@render dateValue()}{/if}
								</dd>
							</div>
						{/if}
					{/each}
					{#if due !== undefined && Number.isFinite(due)}
						<div class="fact">
							<dt>{t('due')}</dt>
							<dd><time datetime={task.due_date}>{board.date.format(due)}</time></dd>
						</div>
					{/if}
					{#if canPickDate || task.reminders?.length}
						<div class={['fact', { unset: !task.reminders?.length }]}>
							<dt>{t('reminders')}</dt>
							<dd>
								{#if canPickDate}
									<button
										class="ba-control date"
										aria-label={localize('task.detail.actions.reminders', zh ? '设置提醒' : 'Set reminders')}
										aria-haspopup="dialog"
										disabled={pending || board.props.paused}
										onclick={(event) => openProperty('reminder', event.currentTarget)}
									>
										<span class="desktop-caption">
											{localize('task.detail.actions.reminders', zh ? '设置提醒' : 'Set reminders')}
										</span>
										<span class="mobile-caption">
											{localize('task.attributes.reminders', zh ? '提醒' : 'Alert')}
										</span>
									</button>
								{/if}
								{#if task.reminders?.length}{task.reminders.length}{/if}
							</dd>
						</div>
					{/if}
					{#if task.priority}
						<div class="fact">
							<dt>{t('priority')}</dt>
							<dd>{task.priority}</dd>
						</div>
					{/if}
					{#if task.percent_done}
						<div class="fact">
							<dt>{t('progress')}</dt>
							<dd>{Math.round(task.percent_done * 100)}%</dd>
						</div>
					{/if}
					{#if (!board.props.session || board.props.session.guest) && task.assignees?.length}
						<div class="fact">
							<dt>{t('assignees')}</dt>
							<dd>{task.assignees.map((person) => person.name || person.username).join(' · ')}</dd>
						</div>
					{/if}
					{#if !board.props.session && task.labels?.length}
						<div class="fact">
							<dt>{t('labels')}</dt>
							<dd>{task.labels.map((tag) => tag.title).join(' · ')}</dd>
						</div>
					{/if}
				</dl>
				{#key fieldAttempt}
					{#await fields(fieldAttempt)}
						<p role="status">{t('loading')}</p>
					{:then panel}
						<panel.default
							bind:this={detailFields}
							{board}
							{current}
							{select}
							writable={!!writable}
							editing={editing === current.id || editingFields === current.id}
						/>
					{:catch}
						<p role="alert">
							{board.props.lang === 'zh-CN'
								? '无法加载任务正文、附件和讨论。可以单独重试，其他修改会保留。'
								: 'Could not load description, attachments or discussion. Retry without leaving this page.'}
						</p>
						<button
							class="ba-control"
							data-retry-fields
							onclick={() => {
								issue = undefined
								unsaved = false
								fieldAttempt++
							}}
							disabled={!online || recovering}
						>
							{zh ? '重试加载详情' : 'Retry task details'}
						</button>
						{#if board.props.canReload}
							<button class="ba-control" onclick={() => reload()} disabled={!online || recovering}>
								{recovering ? t('loading') : board.props.lang === 'zh-CN' ? '刷新页面' : 'Reload page'}
							</button>
							{#if failure}
								<p role="status">{failure}</p>
								{#if online && issue === 'missing'}
									<button class="ba-control" onclick={() => reload(true)} disabled={recovering}>
										{zh ? '获取新版页面' : 'Reload latest version'}
									</button>
								{/if}
							{/if}
							{#if unsaved}<p role="status">
									{board.props.lang === 'zh-CN'
										? '请先保存修改或结束录音。'
										: 'Save changes or finish recording first.'}
								</p>{/if}
						{/if}
					{/await}
				{/key}
				{#if board.props.detail?.id === current.id && !board.mask && board.props.session && !board.props.session.guest}
					{const stamps = $derived(
						[
							{
								kind: 'created',
								label: localize('task.attributes.created', zh ? '创建时间' : 'Created'),
								date: current.created,
							},
							{
								kind: 'updated',
								label: localize('task.attributes.updated', zh ? '更新时间' : 'Updated'),
								date: current.updated !== current.created ? current.updated : undefined,
							},
							{
								kind: 'completed',
								label: localize('task.attributes.doneAt', zh ? '完成时间' : 'Completed'),
								date: current.done ? current.done_at : undefined,
							},
						].flatMap(({ kind, label, date }) => {
							const at = date && !date.startsWith('0001-01-01') ? Date.parse(date) : NaN
							return Number.isFinite(at) ? [{ kind, label, date, at }] : []
						}),
					)}
					{#if stamps.length}
						<dl class="timestamps" data-task-timestamps aria-label={zh ? '任务时间' : 'Task timestamps'}>
							{#each stamps as { kind, label, date, at } (kind)}
								<dt>{label}</dt>
								<dd>
									<time data-task-time={kind} datetime={date} title={board.date.exact(at)}>
										{board.date.timestamp(at, board.now)}
									</time>
									{#if kind === 'created' && (current.created_by?.name || current.created_by?.username)}
										<span class="author">{current.created_by.name || current.created_by.username}</span>
									{/if}
								</dd>
							{/each}
						</dl>
					{/if}
				{/if}
			{:else}
				<div class="detail-preview" aria-hidden="true"></div>
			{/if}
		{/key}
	{:else}
		<p class="ba-issue" role="alert">{t('gone')}</p>
	{/if}
</Drawer>

<style>
	.detail-preview {
		margin-top: 1rem;
		background:
			linear-gradient(var(--line), var(--line)) top left / 100% 1px no-repeat,
			linear-gradient(var(--line), var(--line)) left 1.4rem / 44% 0.6rem no-repeat,
			linear-gradient(var(--line), var(--line)) left 2.8rem / 70% 0.6rem no-repeat;
		block-size: 4.5rem;
	}
	.navigation {
		margin-bottom: 12px;
	}
	.address {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		flex: 1;
		min-width: 0;
		gap: 4px 0.45rem;
	}
	.id {
		max-width: 100%;
		font: 700 0.9rem var(--ba-mono);
		border-inline-start: 4px solid var(--mark, var(--accent));
		padding-inline-start: 0.5rem;
	}
	.where {
		flex: 1 1 4em;
		min-width: 0;
		color: var(--muted);
		font-size: 0.875rem;
	}
	h3 {
		font-size: clamp(1.25rem, 3vw, 1.65rem);
		line-height: 1.35;
		margin: 0.75rem 0 1rem;
		text-wrap: pretty;
	}
	.path {
		color: var(--muted);
		text-align: start;
		font-size: 0.875rem;
	}
	.path a {
		color: var(--blue);
		text-decoration: underline;
	}
	.tools {
		margin-bottom: 1.25rem;
	}
	.detail-utilities {
		display: contents;
	}
	.desktop-locate {
		display: contents;
	}
	.mobile-locate {
		display: none;
	}
	.tools span[role] {
		font-size: 0.8125rem;
	}
	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.75rem 1.5rem;
		font-size: 0.9375rem;
		margin-block: 1.5rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
	.fact {
		display: contents;
	}
	.mobile-caption {
		display: none;
	}
	.date:has(time) {
		text-align: start;
		white-space: normal;
	}
	.timestamps {
		border-top: 1px solid var(--line);
		font-size: 0.875rem;
		grid-template-columns: auto minmax(0, 1fr);
		gap: 0.4rem 1rem;
		padding-top: 0.75rem;
	}
	.timestamps dd {
		overflow-wrap: anywhere;
	}
	.author {
		margin-inline-start: 0.5rem;
		color: var(--muted);
	}
	.tools span[role]:empty {
		display: none;
	}
	@media (max-width: 600px) {
		.navigation {
			margin-bottom: 4px;
		}
		.path {
			margin-block: 0;
			padding-inline: 5px;
		}
		h3 {
			margin: 4px 0 8px;
			line-height: 1.2;
		}
		.tools {
			gap: 4px;
			margin-bottom: 6px;
		}
		.tools .ba-control {
			max-inline-size: 100%;
			padding-inline: 5px;
			white-space: normal;
		}
		.tools .ba-control :global(svg) {
			flex: none;
		}
		.tools .tool-icon {
			position: relative;
		}
		.tool-label,
		.unset dt {
			position: absolute;
			inline-size: 1px;
			block-size: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: nowrap;
		}
		.detail-utilities :global(.follow.compact.narrow) {
			min-block-size: 44px;
			min-inline-size: 44px;
			padding-inline: 7px;
		}
		.facts {
			display: flex;
			flex-wrap: wrap;
			gap: 4px;
			margin: 8px 0;
		}
		.fact {
			display: grid;
			align-content: center;
			flex: 1 1 auto;
			min-inline-size: 0;
			max-inline-size: 100%;
			padding: 4px;
			background: var(--paper);
			border-inline-start: 2px solid var(--line);
		}
		.fact:has(time) {
			flex-basis: 9em;
		}
		.fact dt {
			font-size: 0.82em;
		}
		.fact dd {
			min-inline-size: 0;
		}
		.fact .date {
			inline-size: 100%;
			white-space: normal;
			padding: 3px 4px;
		}
		.unset {
			position: relative;
			flex: 1 1 44px;
			min-inline-size: 46px;
			padding: 0;
			background: transparent;
			border: 1px dashed var(--line);
		}
		.desktop-caption,
		.desktop-locate {
			display: none;
		}
		.mobile-caption {
			display: inline;
		}
		.mobile-locate {
			display: contents;
		}
	}
	@media (max-width: 360px) {
		.tools {
			position: relative;
		}
	}
</style>
