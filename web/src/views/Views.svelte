<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onNextPeriod } from '../tasks/periods'
	import { onMount, untrack, tick } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowUp,
		ArrowDown,
		ListFilter,
		RotateCcw,
		Plus,
		ChevronLeft,
		ChevronRight,
		X,
		Search,
		Eye,
		EyeOff,
		Columns3,
		CalendarRange,
		GitBranch,
	} from '@lucide/svelte'
	import Preview from '../quick/Preview.svelte'
	import { parseDraft, type Plan } from '../quick/parse'
	import { guestTaskTitle } from '../guest/taskTitle'
	import type { Options } from '../quick/plan'
	import { projectViewTasksList, tasksCreate } from '@sdk/sdk.gen'
	import type { Session } from '../core/session'
	import { Failure } from '../core/session'
	import {
		creationKey,
		creationTimeRemaining,
		receiptRoute,
		startCreationWindow,
		type CreationWindow,
	} from '../core/creation'
	import type { Lang, Project, ProjectView, Task } from '../board/types'
	import { type Navigation } from '../core/navigation.svelte'
	import { showPage } from '../core/pageNumber'
	import { boardSource, taskQuery } from '../core/projects'
	import { taskDeletionKey, type TaskDeletion } from '../conversations/taskDeletion'
	import { BoardModel } from '../board/model.svelte'
	import { pageTasks } from './tree'
	import { zoneFor, localDate } from '../history/dates'
	import {
		columnKeys,
		headerSort,
		defaultColumns,
		fieldKeys,
		forcedStatus,
		initial,
		parse,
		viewDisplay,
		direction,
		taskParams,
		viewPath,
		type DisplayFields,
		type Field,
		type Params,
		type Column,
		type Kind,
	} from './filters'
	import { columnLabel, fieldLabel } from './labels'
	import { remember, lastView } from './memory'
	import { dateShift, isDay, zoned } from './schedule'
	import Drawer from '../board/Drawer.svelte'
	import Detail from '../board/Detail.svelte'
	import ViewSelect from '../board/ViewSelect.svelte'
	import ProjectHeading from '../board/ProjectHeading.svelte'
	import ToolPanel from '../board/ToolPanel.svelte'
	import ScreenshotPreview from '../board/ScreenshotPreview.svelte'
	import Issue from '../shell/Issue.svelte'
	import List from './List.svelte'
	import RuleForm from './RuleForm.svelte'
	import Table from './Table.svelte'
	import Gantt from './Gantt.svelte'
	import RangeCalendar from './RangeCalendar.svelte'
	import '../board/board.css'

	let {
		session,
		lang,
		nav,
		view,
		project,
		scope,
		masked = $bindable(false),
	}: {
		session: Session
		lang: Lang
		nav: Navigation
		project: Project
		view: ProjectView
		scope?: import('../filters/access').FilterScope
		masked?: boolean
	} = $props()
	const [kind, pid, vid] = untrack(() => [view.view_kind as Kind, project.id!, view.id!] as const)
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let clock = $derived(zoned(zone))
	let time = $state(Date.now())
	let today = $derived(localDate(zone, time))
	let zh = $derived(lang === 'zh-CN')
	let privacyTrigger = $state<HTMLButtonElement>()
	const prefs = untrack(() => viewDisplay(session, pid, vid))
	let displayPrefs = $state.raw(prefs.load())
	let incomingPrefs = $state.raw<ReturnType<typeof prefs.load>>()
	let incomingBoard = $state.raw<typeof board.display>()
	let editingView = $state(false)
	let visible = $derived(displayPrefs.columns)
	let combineColumns = $derived(displayPrefs.combineColumns)
	let defaults = $derived(initial(kind, today, view, displayPrefs))
	// Opening the drawer changes ?task=. Keep the result set and scroll position stable.
	let listing = $derived.by(() => {
		const values = new URLSearchParams(nav.url.searchParams)
		values.delete('task')
		return values.toString()
	})
	let params = $derived(parse(new URLSearchParams(listing), defaults))
	let fixed = $derived(forcedStatus(view))
	let grouped = $derived(kind === 'list' && pid !== -1 && displayPrefs.grouped)
	let query = $derived(taskParams(kind, params, zone, grouped))
	let expanded = $derived(kind === 'gantt' || grouped)
	function toggleGroups() {
		if (!nav.mayLeave()) return
		displayPrefs = prefs.save({ grouped: !grouped })
		if (params.page !== 1) change({ page: 1 })
	}
	const itemQuery = createQuery(() => {
		const pinned = query
		return {
			queryKey: ['views', pid, vid, pinned],
			queryFn: async ({ signal }) => {
				const { data } = await projectViewTasksList({
					client: session.client,
					path: { project: pid, view: vid },
					query: pinned,
					signal,
				})
				session.check()
				return data
			},
			placeholderData: (previous) => previous,
		}
	})
	const inspect = createQuery(() => taskQuery(session, nav.current.task))
	const deletion = createQuery<TaskDeletion & { deletedByUser?: boolean }>(() => ({
		queryKey: taskDeletionKey(pid, nav.current.task),
		enabled: false,
	}))
	const deletedTask = $derived(
		deletion.data?.deletedByUser &&
			deletion.data.project === pid &&
			deletion.data.task === nav.current.task &&
			inspect.error instanceof Failure &&
			inspect.error.status === 404,
	)
	const source = untrack(() => boardSource(session, project, view))
	let tasks = $derived(pageTasks(itemQuery.data?.items))
	let pages = $derived(Math.max(1, itemQuery.data?.total_pages ?? 0))
	let stale = $derived(itemQuery.isPlaceholderData)
	let valid = $derived(!itemQuery.isError && !stale)
	const board = new BoardModel(() => ({
		project,
		view,
		lang,
		userId: session.user.id!,
		timezone: zone,
		apiBaseUrl: location.origin + '/api/v2',
		retryDetail: inspect.isError ? () => void inspect.refetch() : undefined,
		selection: inspect.isError && !inspect.data ? null : nav.current.task,
		detail: inspect.data,
		onselect: nav.select,
		guard: nav.guard,
		clean: nav.clean,
		canReload: nav.canReload,
		onproject: session.guest ? undefined : (id: number) => nav.go('/projects/' + id),
		onprojectfiles: session.guest ? undefined : (id: number) => nav.go('/drive?view=team&project=' + id),
		onlinked: (id: number) => (session.guest ? nav.select(id, true) : nav.go('/tasks/' + id)),
		privateMode: masked,
		onprivacy: setPrivacy,
		onview: changeView,
		// This is the ordered page shown in the task drawer. It never writes bucket relationships.
		buckets: [{ id: vid, title: view.title, tasks: valid ? tasks : [] }],
		...source.actions,
		scope,
	}))
	let t = $derived(board.t)
	let panel = $state<'columns' | 'schedule' | 'create' | 'filters'>()
	let q = $derived(params.q)
	let draft = $state('')
	let review = $state.raw<{ parsed: Plan; options: Options; draft: string }>()
	let nextDraft = $state('')
	let previousBatch = $state('')
	let repeatsBatch = $derived(!!previousBatch && draft.trim() === previousBatch)
	let entryInput = $state<HTMLInputElement | HTMLTextAreaElement>()
	let entryComposing = false,
		composingReturn = false

	let composing = false
	let pending: ReturnType<typeof setTimeout>
	let from = $state(''),
		to = $state(''),
		untimed = $state(false)
	let createFrom = $state(''),
		createTo = $state('')
	type DirectCreation = {
		body: { title: string; start_date?: string; end_date?: string }
		receipt?: CreationWindow & { key: string }
		unavailable?: 'unavailable' | 'conflict'
	}
	let uncertainCreation = $state.raw<DirectCreation>()
	let retryExpired = $state(false)
	let saving = $derived(board.pending.has('create'))
	let lockedCreation = $derived(saving || uncertainCreation !== undefined)
	$effect(() => {
		const receipt = uncertainCreation?.receipt
		retryExpired = false
		if (!receipt || panel !== 'create') return
		const remaining = creationTimeRemaining(receipt)
		retryExpired = remaining <= 0
		if (remaining > 0) {
			const timer = setTimeout(() => (retryExpired = true), remaining)
			return () => clearTimeout(timer)
		}
	})
	let windowError = $state(false)

	let body = $state<HTMLElement>()
	let reader = $state<{
		focusTask: (id: number) => Promise<void>
		orderedTasks: () => { cards: import('../board/hierarchy').Card[]; display: Map<number, number> }
	}>()
	let previous = $state<number | null>(null)
	let canWrite = $derived(board.write && pid > 0 && valid)
	let search = $state<HTMLInputElement>()
	let active = $derived(
		Boolean(
			params.q ||
			(kind !== 'gantt' && params.expression) ||
			params.status !== defaults.status ||
			params.showTasksWithoutDates ||
			(kind === 'gantt' && (params.dateFrom !== defaults.dateFrom || params.dateTo !== defaults.dateTo)),
		),
	)
	function changeView(next: ProjectView) {
		if (next.id !== vid) nav.go(lastView(session, pid, next.id!))
	}
	function linkOptions(delta: Partial<Params> = {}) {
		const search = nav.url.searchParams
		return {
			explicitUntimed: 'showTasksWithoutDates' in delta || search.has('showTasksWithoutDates'),
			includeSort: 'field' in delta || search.has('sort_by') || search.has('sort'),
		}
	}
	function change(delta: Partial<Params>) {
		clearTimeout(pending)
		nav.go(viewPath(pid, vid, kind, { ...params, page: 1, ...delta }, linkOptions(delta)), true)
	}
	function goPage(page: number) {
		clearTimeout(pending)
		showPage(nav, page)
	}
	function updateField(field: Field, flip = true) {
		const order =
			field === params.field && flip && field !== 'position'
				? params.order === 'asc'
					? 'desc'
					: 'asc'
				: direction(field)
		if (kind === 'table') displayPrefs = prefs.save({ sort: [{ field, order }] })
		if (kind === 'list' && pid > 0 && !session.guest)
			displayPrefs = prefs.save({ listOrder: { field, order } })
		change({ field, order, more: [] })
	}
	function sortTable(field: Field, append: boolean) {
		const next = headerSort(params, field, append || combineColumns)
		displayPrefs = prefs.save({ sort: [{ field: next.field, order: next.order }, ...next.more] })
		change(next)
	}
	function saveDisplay(patch: DisplayFields) {
		displayPrefs = prefs.save(patch)
	}
	function queue() {
		clearTimeout(pending)
		if (composing) return
		const href = nav.url.href
		pending = setTimeout(() => {
			if (href === nav.url.href) change({ q: q.trim() })
		}, 250)
	}
	function show(mode: typeof panel) {
		if (masked) return
		windowError = false
		if (mode === 'schedule') {
			from = params.dateFrom
			to = params.dateTo
			untimed = params.showTasksWithoutDates
		}
		if (mode === 'create') {
			if (!canWrite) return
			if (!draft) {
				const inRange = today >= params.dateFrom && today <= params.dateTo
				createFrom = inRange ? today : params.dateFrom
				createTo = dateShift(createFrom, 7)
				if (createTo > params.dateTo || !isDay(createTo)) createTo = params.dateTo
			}
			board.errors.delete('create')
		}
		panel = mode
	}
	function applyWindow() {
		if (!isDay(from) || !isDay(to) || from > to) {
			windowError = true
			return
		}
		if (untimed !== params.showTasksWithoutDates) saveDisplay({ showTasksWithoutDates: untimed })
		change({ dateFrom: from, dateTo: to, showTasksWithoutDates: untimed })
		panel = undefined
	}
	async function create(retry = false) {
		const previous = uncertainCreation
		if (!canWrite || !draft.trim() || repeatsBatch || saving || review || entryComposing || composingReturn)
			return
		if (retry ? !previous?.receipt || previous.unavailable : previous) return
		const guest = session.guest ? guestTaskTitle(draft) : undefined
		const title = guest?.title ?? draft.trim()
		let schedule = {}
		if (kind === 'gantt' && !previous) {
			const start_date = clock.utc(createFrom + 'T00:00')
			const end_date = clock.utc(createTo + 'T23:59:59')
			if (!start_date || !end_date || createFrom > createTo) {
				windowError = true
				return
			}
			schedule = { start_date, end_date }
		}
		if (!session.guest && !previous) {
			const parsed = parseDraft(draft, session.user.settings)
			if (parsed) {
				nextDraft = ''
				previousBatch = ''
				review = { parsed, options: schedule, draft }
				return
			}
		}
		const owner = session
		const attempt: DirectCreation = previous ?? { body: { title, ...schedule } }
		const saved = await board.run('create', async () => {
			const receipt = previous?.receipt
			if (receipt && creationTimeRemaining(receipt) <= 0) {
				retryExpired = true
				return
			}
			const supported = await source.actions.ontaskreceipts(retry).catch(() => undefined)
			if (owner !== session || owner.signal.aborted || board.closed || !canWrite || masked) return
			if (receipt) {
				if (creationTimeRemaining(receipt) <= 0) {
					retryExpired = true
					return
				}
				if (supported === false) uncertainCreation = { ...attempt, unavailable: 'unavailable' }
				if (supported === undefined) board.errors.set('create', 'failed')
				if (!supported) return
			} else if (supported) {
				attempt.receipt = { ...startCreationWindow(), key: creationKey() }
			}
			try {
				const { data } = await tasksCreate({
					client: owner.client,
					path: { project: pid },
					body: attempt.body,
					...(attempt.receipt ? receiptRoute('/projects/{project}/tasks', attempt.receipt.key) : {}),
				})
				owner.check()
				if (
					!Number.isSafeInteger(data?.id) ||
					data.id! <= 0 ||
					data.project_id !== pid ||
					data.title !== attempt.body.title
				)
					throw new TypeError('Unverified task receipt')
				for (const key of [['board', pid], ['history'], ['upcoming'], ['calendar-tasks']])
					void owner.cache.invalidateQueries({ queryKey: key })
				await owner.cache.invalidateQueries({ queryKey: ['views', pid] })
				return data
			} catch (error) {
				if (owner !== session || owner.signal.aborted || board.closed) throw error
				const status = (error as { status?: number } | null)?.status
				if (!status || status === 408 || status === 429 || status >= 500) uncertainCreation = attempt
				else if (previous)
					uncertainCreation = {
						...attempt,
						unavailable: status === 404 || status === 405 ? 'unavailable' : 'conflict',
					}
				throw error
			}
		})
		if (saved?.result && owner === session && !owner.signal.aborted) {
			uncertainCreation = undefined
			draft = ''
			previousBatch = ''
			panel = undefined
			board.informCreation(!tasks.some((task) => task.id === saved.result?.id), guest?.skippedLabel)
		}
	}
	function discardUncertainCreation() {
		if (saving) return
		uncertainCreation = undefined
		draft = ''
		previousBatch = ''
		board.errors.delete('create')
		close()
		void itemQuery.refetch()
	}
	function entryKey(event: KeyboardEvent) {
		if (event.key !== 'Enter') return
		if (entryComposing || event.isComposing || event.keyCode === 229) {
			composingReturn = true
			event.stopPropagation()
			setTimeout(() => (composingReturn = false), 0)
			return
		}
		if (event.currentTarget instanceof HTMLTextAreaElement && !event.shiftKey) {
			event.preventDefault()
			void create()
		}
	}
	function close() {
		if (!saving) panel = undefined
	}
	function finishReview(created: Task[]) {
		const original = review?.draft
		if (draft === original) {
			previousBatch = original?.trim() === nextDraft.trim() ? nextDraft.trim() : ''
			draft = nextDraft
			if (!draft.trim() || !canWrite) panel = undefined
		}
		nextDraft = ''
		review = undefined
		if (created.length)
			board.inform(created.some((task) => task.project_id === pid) ? 'created' : 'createdHidden')
		if (panel === 'create' && canWrite) void tick().then(() => entryInput?.focus())
	}
	// Browsers can clamp scroll offsets when redacted cells shrink or
	// the view leaves layout. Measure before the first masking update.
	let scrollBeforeMask: { node: HTMLElement; left: number; top: number } | undefined
	function setPrivacy(value: boolean) {
		if (masked === value) return
		if (value) {
			const node = body?.querySelector<HTMLElement>('[data-mask-scroll]')
			if (node) scrollBeforeMask = { node, left: node.scrollLeft, top: node.scrollTop }
		}
		masked = value
		if (!value && scrollBeforeMask) {
			const { node, left, top } = scrollBeforeMask
			scrollBeforeMask = undefined
			void tick().then(() => {
				if (!masked && body?.contains(node) && node.isConnected)
					node.scrollTo({ left, top, behavior: 'instant' })
			})
		}
	}
	async function restoreScreenshot() {
		board.setMask(false)
		await tick()
		privacyTrigger?.focus()
		// WebKit can leave the document inert for the remainder of the
		// dialog's closing update. Never take focus from a later action.
		if (document.activeElement === document.body)
			requestAnimationFrame(() => {
				if (!masked && document.activeElement === document.body && privacyTrigger?.isConnected)
					privacyTrigger.focus()
			})
	}
	function hotkeys(e: KeyboardEvent) {
		if (
			panel ||
			e.isComposing ||
			e.defaultPrevented ||
			e.metaKey ||
			e.ctrlKey ||
			document.querySelector('dialog[open]')
		)
			return
		if ((e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) return
		if (masked) {
			if (e.key === 'Escape') {
				e.preventDefault()
				board.setMask(false)
			}
			return
		}
		if (e.altKey && e.code === 'KeyN' && canWrite) {
			e.preventDefault()
			show('create')
		}
		if (e.key === '/' && !e.altKey) {
			e.preventDefault()
			search?.focus()
		}
	}
	$effect(() => {
		if (valid && itemQuery.data) remember(session, pid, vid, kind, params, linkOptions())
	})
	$effect(() => {
		if (valid && itemQuery.data && params.page > pages) change({ page: pages })
	})
	$effect(() => {
		const current = nav.current.task
		if (!current && previous && body) {
			const target = board.lastCard?.task ?? previous
			tick().then(() => {
				if (nav.current.task || !body?.isConnected) return
				if (reader) return reader.focusTask(target)
				body.querySelector<HTMLElement>('[data-open="' + target + '"]')?.focus()
			})
		}
		previous = current
	})
	$effect(() => {
		if (!canWrite && panel === 'create' && (!review || kind !== 'list')) panel = undefined
	})
	$effect(() => {
		const next = incomingPrefs
		if (
			!next ||
			draft ||
			review ||
			lockedCreation ||
			editingView ||
			board.drafts.size ||
			nav.current.task ||
			panel === 'schedule'
		)
			return
		if (!session.signal.aborted) displayPrefs = next
		incomingPrefs = undefined
	})
	$effect(() => {
		const next = incomingBoard
		if (!next || editingView || board.drafts.size || nav.current.task) return
		if (!session.signal.aborted) board.display = next
		incomingBoard = undefined
	})
	onMount(() => {
		const stop = prefs.watch((value) => (incomingPrefs = value))
		const stopBoard = board.preferences.watch((value) => (incomingBoard = value))
		const timer = setInterval(() => {
			if (!document.hidden) {
				time = Date.now()
				board.now = time
			}
		}, 60000)
		window.addEventListener('keydown', hotkeys)
		return () => {
			stop()
			stopBoard()
			clearInterval(timer)
			clearTimeout(pending)
			window.removeEventListener('keydown', hotkeys)
			board.dispose()
		}
	})
	$effect(() => onNextPeriod([tasks], () => void itemQuery.refetch()))
</script>

{#snippet sortControls()}
	<select
		aria-label={t('sort')}
		value={params.field}
		onchange={(e) => updateField(e.currentTarget.value as Field, false)}
	>
		{#each fieldKeys as field}<option value={field}>{fieldLabel(field, lang)}</option>{/each}
	</select>
	{#if params.field !== 'position'}
		<button
			class="ba-control ba-icon"
			aria-label={params.order === 'asc'
				? zh
					? '改为降序'
					: 'Sort descending'
				: zh
					? '改为升序'
					: 'Sort ascending'}
			onclick={() => updateField(params.field)}
		>
			{#if params.order === 'asc'}<ArrowUp size={16} />{:else}<ArrowDown size={16} />{/if}
		</button>
	{/if}
	<select
		aria-label={t('status')}
		disabled={!!fixed}
		title={fixed ? (zh ? '由项目视图的筛选条件固定' : 'Set by this view’s saved filter') : undefined}
		value={params.status}
		onchange={(e) => change({ status: e.currentTarget.value as Params['status'] })}
	>
		<option value="all">{t('all')}</option><option value="open">{t('incomplete')}</option><option
			value="done"
		>
			{t('complete')}
		</option>
	</select>
{/snippet}
{#snippet dates(creating: boolean)}
	<label>
		{localize('input.datepickerRange.from', zh ? '开始日期' : 'From')}
		{#if creating}<input
				type="date"
				required
				min="1970-01-01"
				max="9998-12-31"
				bind:value={createFrom}
				readonly={lockedCreation}
			/>
		{:else}<input type="date" required min="1970-01-01" max="9998-12-31" bind:value={from} />{/if}
	</label>
	<label>
		{localize('input.datepickerRange.to', zh ? '结束日期' : 'To')}
		{#if creating}<input
				type="date"
				required
				min={createFrom}
				max="9998-12-31"
				bind:value={createTo}
				readonly={lockedCreation}
			/>
		{:else}<input type="date" required min={from} max="9998-12-31" bind:value={to} />{/if}
	</label>
	<small>{zone}{creating ? ' · 00:00 – 23:59:59' : ''}</small>
	{#if windowError}<p class="ba-issue" role="alert">
			{zh ? '请检查起止日期与时区。' : 'Check the date range and time zone.'}
		</p>{/if}
{/snippet}

<section
	class="ba-board views"
	data-view={kind}
	data-voice-reference={!board.mask ? '/projects/' + pid : undefined}
	aria-label={t('view')}
>
	<div class="ba-header">
		<div class="ba-title">
			<ProjectHeading
				{project}
				{masked}
				maskedTitle={t('project')}
				accessLabel={!board.write && !scope ? t(project.is_archived ? 'archived' : 'read') : undefined}
				open={() => (board.tool = { kind: 'info' })}
			/>
		</div>
		{#if masked}
			<button class="ba-control ba-solid" onclick={restoreScreenshot}>
				<Eye size={16} />{t('unmask')}
			</button>
		{:else}
			<div class="ba-tools">
				<ViewSelect
					{project}
					{view}
					{lang}
					onselect={changeView}
					manage={session.guest || pid < 0
						? undefined
						: () => nav.go('/projects/' + pid + '/settings/views?view=' + vid)}
				/>
				<button
					class="ba-control ba-icon"
					bind:this={privacyTrigger}
					title={t('mask')}
					aria-label={t('mask')}
					onclick={() => board.setMask(true)}
				>
					<EyeOff size={17} />
				</button>
				{#if canWrite}
					<button
						class="ba-control ba-primary"
						aria-label={t('create')}
						title={t('create') + ' · Alt+N'}
						onclick={() => show('create')}
					>
						<Plus size={18} /><span>{t('create')}</span>
					</button>
				{/if}
			</div>
		{/if}
	</div>
	{#if !masked}
		<div class="ribbon">
			<label class="find">
				<Search size={16} />
				<input
					bind:this={search}
					type="search"
					aria-label={zh ? '搜索任务' : 'Search tasks'}
					placeholder={zh ? '搜索任务' : 'Search tasks'}
					maxlength="250"
					value={q}
					oninput={(e) => {
						q = e.currentTarget.value
						queue()
					}}
					oncompositionstart={() => {
						composing = true
						clearTimeout(pending)
					}}
					oncompositionend={() => {
						composing = false
						queue()
					}}
				/>
			</label>
			{#if kind === 'gantt'}
				<button
					class="ba-control range"
					aria-pressed={params.showTasksWithoutDates}
					onclick={() => show('schedule')}
					aria-label={localize('misc.dateRange', zh ? '时间范围' : 'Date range')}
				>
					<CalendarRange size={17} /><span>{params.dateFrom} – {params.dateTo}</span>
				</button>
			{:else}
				<div class="wide">{@render sortControls()}</div>
				<button
					class="ba-control ba-icon"
					aria-label={t('filter')}
					title={params.expression || t('filter')}
					aria-pressed={!!params.expression}
					onclick={() => show('filters')}
				>
					<ListFilter size={17} />
				</button>
				{#if kind === 'list'}
					<button
						class="ba-control ba-icon"
						title={grouped
							? zh
								? '切换平铺，按位置排序时可调整顺序'
								: 'Flat list allows reordering by position'
							: t('group')}
						aria-label={t('group')}
						aria-pressed={grouped}
						onclick={toggleGroups}
					>
						<GitBranch size={16} />
					</button>
				{:else}
					<button
						class="ba-control ba-icon"
						title={localize('project.table.columns', zh ? '显示列' : 'Columns')}
						aria-label={localize('project.table.columns', zh ? '显示列' : 'Columns')}
						onclick={() => show('columns')}
					>
						<Columns3 size={17} />
					</button>
				{/if}
			{/if}
			{#if active}<button
					class="ba-control ba-icon"
					title={t('clear')}
					aria-label={t('clear')}
					onclick={() => change(defaults)}
				>
					<X size={15} />
				</button>{/if}
			<button
				class="ba-control ba-icon"
				title={zh ? '刷新' : 'Refresh'}
				aria-label={zh ? '刷新' : 'Refresh'}
				disabled={itemQuery.isFetching}
				onclick={() => itemQuery.refetch()}
			>
				<RotateCcw size={15} />
			</button>
		</div>
	{/if}
	{#if inspect.isError && !inspect.data && nav.current.task && !masked}
		<div class="ba-row problem" role="alert">
			{#if deletedTask}
				<span>{zh ? '此任务已删除。' : 'This task was deleted.'}</span>
			{:else}
				<span>{t('loadFailed')}</span>
				<button class="ba-control" onclick={() => inspect.refetch()}>{t('retry')}</button>
			{/if}
			<button class="ba-control" onclick={() => nav.select(null)}>{t('close')}</button>
		</div>
	{/if}
	{#if itemQuery.isError && params.expression && kind !== 'gantt' && itemQuery.error instanceof Failure && [400, 422].includes(itemQuery.error.status)}
		<div class="stage" role="alert">
			<p>{zh ? '请检查筛选字段、运算符和日期。' : 'Check filter fields, operators and dates.'}</p>
			{#if !masked}<button class="action solid" onclick={() => show('filters')}>
					{zh ? '编辑筛选条件' : 'Edit filter expression'}
				</button>{/if}
		</div>
	{:else if itemQuery.isError}
		<Issue {lang} error={itemQuery.error} retry={() => itemQuery.refetch()} />
	{:else if !itemQuery.data}
		<div class="stage" role="status">{t('loading')}</div>
	{:else}
		<div class="body" hidden={masked && kind !== 'list'} inert={stale} bind:this={body}>
			{#if !tasks.length}
				<div class="stage">
					{#if pid === -1 && kind !== 'gantt' && !active && !masked}
						<h2>
							{kind === 'list'
								? zh
									? '没有未完成的收藏任务'
									: 'No open favorites'
								: zh
									? '还没有收藏任务'
									: 'No favorites yet'}
						</h2>
						<p class="favorite-hint">
							{zh
								? '打开任务详情，点亮星标，就能在这里找到它。'
								: 'Select the star in task details to keep a task here.'}
						</p>
						{#if kind === 'list'}
							<button class="ba-control" onclick={() => nav.go(lastView(session, pid, -3))}>
								{zh ? '查看表格，包含已完成任务' : 'Show table including completed tasks'}
							</button>
						{/if}
					{:else}
						<h2>{t('empty')}</h2>
					{/if}
					{#if kind === 'gantt'}
						<p>{params.dateFrom} – {params.dateTo} · {zone}</p>
						<button class="ba-control ba-solid" onclick={() => show('schedule')}>
							{zh ? '调整时间范围' : 'Choose dates'}
						</button>
					{/if}
					{#if active}<button class="ba-control" onclick={() => change(defaults)}>{t('clear')}</button>{/if}
				</div>
			{:else if kind === 'table'}
				<Table {board} {tasks} {visible} {params} {combineColumns} onsort={sortTable} />
			{:else if kind === 'gantt'}
				<Gantt
					bind:this={reader}
					{board}
					{tasks}
					{params}
					{clock}
					{today}
					zoomLevel={displayPrefs.ganttZoom}
					arrows={displayPrefs.ganttArrows}
					onDisplay={saveDisplay}
					onEdit={(busy) => (editingView = busy)}
					onwindow={change}
				/>
			{:else}
				<List
					bind:this={reader}
					{board}
					{tasks}
					{params}
					{grouped}
					{session}
					{pages}
					onEdit={(busy) => (editingView = busy)}
				/>
			{/if}
		</div>
		<footer>
			<span aria-live="polite">
				{#if masked}{t('masked')}
				{:else if board.notice}{t(board.notice)}
				{:else if itemQuery.isFetching}{t('loading')}
				{:else if expanded}<span class="root-count">
						{zh ? '根任务' : 'Roots'}
						{itemQuery.data.total ?? 0} · {zh ? '本页含子任务' : 'Here incl. subtasks'}
						{tasks.length} · {zone}
					</span>
				{:else}{t('total')} {itemQuery.data.total ?? 0} · {zone}{/if}
			</span>
			{#if board.undoCheckIn && !masked && board.props.selection === null}
				<button class="ba-control" onclick={() => board.revertCheckIn()}>{t('undo')}</button>
			{/if}
			{#if pages > 1}
				<button
					class="ba-control ba-icon"
					disabled={params.page <= 1}
					aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
					onclick={() => goPage(params.page - 1)}
				>
					<ChevronLeft size={16} />
				</button>
				<select
					value={params.page}
					aria-label={zh ? '页码' : 'Page'}
					onchange={(e) => goPage(Number(e.currentTarget.value))}
				>
					{#each Array.from(new Set( [1, ...Array.from({ length: Math.min(pages, 21) }, (_, i) => Math.min(Math.max(1, params.page - 10), Math.max(1, pages - 20)) + i), pages] )) as p}
						<option value={p}>{p} / {pages}</option>
					{/each}
				</select>
				<button
					class="ba-control ba-icon"
					disabled={params.page >= pages}
					aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
					onclick={() => goPage(params.page + 1)}
				>
					<ChevronRight size={16} />
				</button>
			{/if}
		</footer>
	{/if}

	{#if !masked && valid}
		{#if nav.current.task && (!inspect.isError || inspect.data)}
			{#if board.detail}<Detail {board} pageOrder={reader?.orderedTasks()} shortcuts />{:else}<Drawer
					title={t('details')}
					closeLabel={t('close')}
					dismiss={() => nav.select(null)}
				>
					{t('loading')}
				</Drawer>{/if}
		{:else if board.tool}
			{#key board.tool}<ToolPanel {board} tool={board.tool} />{/key}
		{:else if panel === 'create' && (canWrite || (kind === 'list' && review))}
			<Drawer title={t('create')} closeLabel={t('close')} dismiss={close}>
				<form
					onsubmit={(e) => {
						e.preventDefault()
						create()
					}}
				>
					<label>
						{t('title')}
						{#if kind === 'list' && !session.guest}
							<textarea
								rows={Math.min(6, Math.max(2, draft.split('\n').length))}
								required
								{@attach (element: HTMLTextAreaElement) => element.focus()}
								bind:this={entryInput}
								bind:value={draft}
								oncompositionstart={() => (entryComposing = true)}
								oncompositionend={() => (entryComposing = false)}
								onblur={() => (entryComposing = false)}
								onkeydown={entryKey}
								readonly={lockedCreation || !canWrite}></textarea>
							<small>
								{zh
									? '每行一项，缩进表示子任务。Shift + Enter 换行。'
									: 'One task per line. Indent subtasks. Shift + Enter starts a new line.'}
							</small>
						{:else}
							<input
								type="text"
								required
								{@attach (element: HTMLInputElement) => element.focus()}
								bind:this={entryInput}
								bind:value={draft}
								oncompositionstart={() => (entryComposing = true)}
								oncompositionend={() => (entryComposing = false)}
								onblur={() => (entryComposing = false)}
								onkeydown={entryKey}
								readonly={lockedCreation || !canWrite}
							/>
						{/if}
					</label>
					{#if kind === 'gantt'}{@render dates(true)}{/if}
					{#if uncertainCreation}
						<p class="ba-issue" role="alert">{t('uncertain')}</p>
						{#if uncertainCreation.unavailable || retryExpired || !uncertainCreation.receipt}
							<p class="ba-issue">
								{uncertainCreation.unavailable === 'conflict'
									? zh
										? '无法确认原任务。请返回项目核对。'
										: 'The original task could not be confirmed. Check the project.'
									: retryExpired
										? zh
											? '安全重试时限已过。请返回项目核对。'
											: 'The safe retry window has ended. Check the project.'
										: zh
											? '当前无法安全重试。请返回项目核对。'
											: 'A safe retry is unavailable. Check the project.'}
							</p>
						{:else}
							<button
								type="button"
								class="ba-control ba-solid"
								disabled={saving}
								onclick={() => void create(true)}
							>
								{saving ? t('saving') : t('creationRetry')}
							</button>
						{/if}
						{#if board.errors.has('create') && board.errors.get('create') !== 'uncertain'}
							<p class="ba-issue" role="status">{t(board.errors.get('create')!)}</p>
						{/if}
						<button type="button" class="ba-control" disabled={saving} onclick={discardUncertainCreation}>
							{t('creationDiscard')}
						</button>
					{:else}
						{#if board.errors.has('create')}<p class="ba-issue" role="alert">
								{t(board.errors.get('create')!)}
							</p>{/if}
						{#if repeatsBatch}
							<p class="ba-issue" role="status">
								{zh
									? '这与已提交的一批原文相同。请在新建前修改草稿。'
									: 'This matches the submitted batch. Edit the draft before creating it.'}
							</p>
						{/if}
						<button
							class="ba-control ba-solid"
							disabled={!canWrite || saving || !draft.trim() || repeatsBatch}
						>
							{saving ? t('saving') : t('create')}
						</button>
					{/if}
				</form>
			</Drawer>
			{#if review}
				<Preview
					{session}
					{lang}
					source={project}
					guard={nav.guard}
					allowed={() => canWrite}
					options={review.options}
					parsed={review.parsed}
					draft={review.draft}
					close={() => (review = undefined)}
					nextDraft={kind === 'list' ? { value: nextDraft, input: (text) => (nextDraft = text) } : undefined}
					finish={finishReview}
				/>
			{/if}
		{:else if panel === 'columns'}
			<Drawer
				title={localize('project.table.columns', zh ? '显示列' : 'Columns')}
				closeLabel={t('close')}
				dismiss={close}
			>
				<div class="column-list">
					{#each columnKeys as col}
						<label>
							<input
								type="checkbox"
								checked={visible.includes(col)}
								disabled={visible.length === 1 && visible[0] === col}
								onchange={(e) =>
									saveDisplay({
										columns: e.currentTarget.checked ? [...visible, col] : visible.filter((c) => c !== col),
									})}
							/>{columnLabel(col, lang)}
						</label>
					{/each}
				</div>
				<label class="check">
					<input
						type="checkbox"
						checked={combineColumns}
						onchange={(e) => (displayPrefs = prefs.save({ combineColumns: e.currentTarget.checked }))}
					/>
					{zh ? '组合列排序' : 'Combine column sorting'}
				</label>
				<button class="ba-control ba-solid" onclick={() => saveDisplay({ columns: defaultColumns })}>
					{zh ? '恢复默认' : 'Reset columns'}
				</button>
			</Drawer>
		{:else if panel === 'schedule'}
			<Drawer
				title={localize('misc.dateRange', zh ? '时间范围' : 'Date range')}
				closeLabel={t('close')}
				dismiss={close}
			>
				<form
					onsubmit={(e) => {
						e.preventDefault()
						applyWindow()
					}}
				>
					{@render dates(false)}
					<RangeCalendar
						{lang}
						{today}
						{from}
						{to}
						weekStart={session.user.settings?.week_start ?? 1}
						onfrom={(day) => {
							from = day
							if (to < day) to = day
						}}
						onto={(day) => {
							to = day
							if (from > day) from = day
						}}
					/>
					<label class="check">
						<input type="checkbox" bind:checked={untimed} />{zh
							? '也显示未安排日期的任务'
							: 'Include undated tasks'}
					</label>
					<button class="ba-control ba-solid">{t('confirm')}</button>
				</form>
			</Drawer>
		{:else if panel === 'filters'}
			<Drawer title={t('filter')} closeLabel={t('close')} dismiss={close}>
				<div class="filter-options">{@render sortControls()}</div>
				<RuleForm
					{zh}
					rule={params}
					apply={(values) => {
						change(values)
						close()
					}}
				/>
			</Drawer>
		{/if}
	{/if}
	{#if masked}
		<ScreenshotPreview {lang} {kind} dismiss={restoreScreenshot} />
	{/if}
</section>

<style>
	.views .ribbon,
	.wide,
	footer,
	.find,
	.filter-options {
		display: flex;
		align-items: center;
		min-width: 0;
		gap: 6px;
	}
	.views .ribbon,
	footer {
		padding: 6px var(--ba-edge);
		border-block-end: 1px solid var(--line);
		background: var(--surface);
	}
	.views select,
	.views form :is(textarea, input:not([type='checkbox'])) {
		min-width: 0;
		max-width: 100%;
		border: 1px solid var(--line);
		background: var(--surface);
		color: var(--ink);
		font: 500 0.875rem var(--font);
		padding: 5px 8px;
		min-height: 34px;
		border-radius: 0;
	}
	.find {
		flex: 1;
		max-width: 465px;
		height: 34px;
		background: var(--paper);
		color: var(--muted);
		padding: 4px 9px;
		border: 1px solid var(--line);
	}
	.find input {
		border: none;
		background: none;
		min-width: 0;
		width: 100%;
		color: var(--ink);
		padding: 0;
		font-size: 0.875rem;
	}
	.find input:focus-visible {
		outline: none;
	}
	.find:focus-within {
		outline: 2px solid var(--blue);
	}
	.wide,
	.range {
		margin-left: auto;
	}
	.body {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
		min-height: 0;
	}
	/* Suspend layout of the real table/chart under the modal. Keeping the
	   components mounted preserves their selection and scroll state. */
	.body[hidden] {
		display: none;
	}
	.body[inert] {
		opacity: 0.64;
	}
	.stage {
		flex: 1;
		overflow: auto;
	}
	.favorite-hint {
		max-width: min(32rem, 90%);
		line-height: 1.6;
		text-align: center;
		text-wrap: balance;
	}
	.stage p {
		margin: 0;
	}
	.problem {
		padding: 6px var(--ba-edge);
		color: var(--error);
	}
	.ba-control[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	.views button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	footer {
		border-top: 1px solid var(--line);
		min-height: 2.5rem;
		color: var(--muted);
		font: 550 0.8125rem var(--mono);
		padding-block: 3px;
	}
	footer span {
		min-width: 0;
		flex: 1;
		overflow-wrap: anywhere;
	}
	form,
	.column-list {
		display: grid;
		gap: 12px;
	}
	.column-list {
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 4px;
		margin-bottom: 12px;
	}
	.column-list label,
	.check {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 42px;
	}
	form label:not(.check) {
		display: grid;
		min-width: 0;
		gap: 6px;
	}
	.filter-options {
		flex-wrap: wrap;
		margin-bottom: 12px;
	}
	@container board (max-width:720px) {
		.wide,
		.range span {
			display: none;
		}
		.views .ribbon {
			padding: 4px 8px;
			gap: 1px;
		}
		.find {
			max-width: none;
			padding-inline: 5px;
		}
		.find input,
		.views select,
		.views form :is(textarea, input:not([type='checkbox'])) {
			font-size: 1rem;
		}
		.find,
		.views select,
		.views form :is(textarea, input:not([type='checkbox'])) {
			min-height: 44px;
		}
		footer {
			padding-inline: 8px;
			gap: 2px;
		}
	}
</style>
