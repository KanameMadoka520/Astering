<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { onMount, untrack, tick } from 'svelte'
	import { SvelteSet } from 'svelte/reactivity'
	import { createQuery } from '@tanstack/svelte-query'
	import { tasksList } from '@sdk/sdk.gen'
	import {
		ArrowRight,
		ArrowUpRight,
		SlidersHorizontal,
		CalendarClock,
		X,
		Undo2,
		Map as MapIcon,
		MapPin,
		ChevronLeft,
		ChevronRight,
		Plus,
		Check,
		MessageSquare,
		Clock3,
		Flag,
		Repeat,
	} from '@lucide/svelte'
	import { projectURL, boardView, type Navigation } from '../core/navigation.svelte'
	import { boardSource, projectIndex } from '../core/projects'
	import type { Lang, Project, Task } from '../board/types'
	import { frontend } from '../settings/preferred'
	import { zoneFor } from '../history/dates'
	import { dueTime } from '../board/cards'
	import type { Session } from '../core/session'
	import { displayPreference } from '../core/displayPreference'
	import Issue from '../shell/Issue.svelte'
	import Gauge from '../instruments/Gauge.svelte'
	import type { Monitor } from '../instruments/monitor.svelte'
	import Library from './Library.svelte'
	import Terrain from '../terrain/Terrain.svelte'
	import type { Site, Quality } from '../terrain/types'
	import { stationCode, stations } from '../terrain/stops'
	import {
		agenda,
		calendar,
		rememberAgendaDetail,
		rememberLink,
		returnPoint,
		scopeDenied,
		selection,
		views,
		type AgendaView,
	} from './dashboard'

	let {
		session,
		lang,
		nav,
		projects,
		meter,
		welcome,
		guide,
		hideWelcome,
	}: {
		welcome?: boolean
		guide?: () => void
		hideWelcome?: () => void
		meter?: Monitor
		session: Session
		lang: Lang
		nav: Navigation
		projects: Project[]
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let now = $state(Date.now())
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let clock = $derived(calendar(lang, zone, session.user.settings))
	let today = $derived(clock.civil(now))
	let number = $derived(new Intl.NumberFormat(lang))

	const key = untrack(() => 'terrain.' + session.user.id + '.')
	const agendaKey = untrack(() => 'person.' + session.user.id + '.agenda')
	const sites = ['coast', 'snow', 'red'] as const
	const levels = ['preview', 'auto', 'fine', 'standard', 'eco', 'static'] as const
	const sitePref = untrack(() =>
		displayPreference(session, 'workspace.terrain', sites, 'coast', key + 'site'),
	)
	const qualityPref = untrack(() =>
		displayPreference(session, 'workspace.quality', levels, 'preview', key + 'quality'),
	)
	const regularPref = untrack(() =>
		displayPreference(session, 'workspace.map', ['folded', 'open'] as const, 'open', key + 'map'),
	)
	const compactPref = untrack(() =>
		displayPreference(session, 'workspace.map-mobile', ['folded', 'open'] as const, 'folded'),
	)
	const agendaPref = untrack(() =>
		displayPreference(session, 'workspace.agenda', views, 'current', agendaKey),
	)
	let scene = $state<Site>(sitePref.load())
	let quality = $state<Quality | 'preview'>(qualityPref.load())
	let mapDisplay = $state(regularPref.load())
	let mobileMapDisplay = $state(compactPref.load())
	$effect(() => sitePref.watch((value) => (scene = value)))
	$effect(() => qualityPref.watch((value) => (quality = value)))
	$effect(() => regularPref.watch((value) => (mapDisplay = value)))
	$effect(() => compactPref.watch((value) => (mobileMapDisplay = value)))
	const shortViewport = window.matchMedia('(max-width: 430px) and (max-height: 700px)')
	const mapId = $props.id()
	let compact = $state(shortViewport.matches)
	let compactOpen = $derived(mobileMapDisplay === 'open')
	let regularOpen = $derived(mapDisplay === 'open')
	let mapOpen = $derived(compact ? compactOpen : regularOpen)
	let mapButton = $state<HTMLButtonElement>()
	let mapPanel = $state<HTMLDivElement>()
	function toggleMap() {
		const next = mapOpen ? 'folded' : 'open'
		if (compact) mobileMapDisplay = compactPref.save(next)
		else mapDisplay = regularPref.save(next)
	}
	let siteLabels = $derived(
		zh ? ['海岸高架', '雪线观测', '赤沙阵列'] : ['Coastal viaduct', 'Snow observatory', 'Sand array'],
	)
	let levelLabels = $derived(
		zh
			? ['按需开启三维', '自动', '精细', '标准', '节能', '静态']
			: ['3D on demand', 'Auto', 'Fine', 'Standard', 'Eco', 'Static'],
	)
	let options = $state<HTMLDialogElement>()
	const withdrawn = new SvelteSet<number>()
	let settingsTitle = $derived(zh ? '地图设置' : 'Map settings')
	let mapTitle = $derived(
		mapOpen ? (zh ? '收起项目地图' : 'Hide project map') : zh ? '展开项目地图' : 'Show project map',
	)
	let allTasks = $derived(localize('workspace.capture.showAll', zh ? '全部待办' : 'All open tasks'))
	let homeTitle = $derived(localize('navigation.overview', zh ? '工作台' : 'Workspace'))
	let labels = $derived([
		localize('projectList.statusAll', zh ? '全部' : 'All'),
		localize('input.datepicker.today', zh ? '今天' : 'Today'),
		localize('workspace.groups.overdue', zh ? '已逾期' : 'Overdue'),
	])
	let preference = $state(agendaPref.load())
	$effect(() => agendaPref.watch((value) => (preference = value)))
	let current = $derived(selection(nav.url.searchParams, preference))
	let originalChoices = $derived(stations(projects, current.project))
	let focused = $derived(originalChoices.find((p) => p.id === current.project))
	// The shell passes active, real projects. Observe its existing catalog
	// without starting another fetch to resolve a saved filter.
	const catalog = createQuery(() => ({ ...projectIndex(session), enabled: false }))
	let filter = $derived.by(() => {
		if (
			current.view !== 'current' ||
			current.project ||
			current.labels.length ||
			nav.url.searchParams.get('scope') === 'all'
		)
			return
		const id = frontend(session.user.settings).filter_id_used_on_overview
		if (typeof id === 'number' && Number.isSafeInteger(id) && id < 0) return id
	})
	let saved = $derived(filter ? catalog.data?.find((p) => p.id === filter) : undefined)
	let invalid = $derived(current.invalid || (!!current.project && !focused) || (!!filter && !saved))
	let query = $derived(agenda(session, focused ?? saved, { ...current, invalid }, zone, today))
	const request = createQuery(() => query)
	let previousPage = $state.raw<typeof query.queryKey>()
	let denied = $derived(scopeDenied(request.error))
	let scope = $derived(current.project ?? filter)
	let rechecking = $state.raw<{ scope: number; pending: boolean }>()
	let hiddenScope = $derived(!!scope && ((!!rechecking && rechecking.scope === scope) || denied))
	let shownProjects = $derived(
		withdrawn.size || (hiddenScope && current.project)
			? projects.filter(
					({ id }) => id === undefined || (!withdrawn.has(id) && !(hiddenScope && id === scope)),
				)
			: projects,
	)
	let choices = $derived(
		shownProjects === projects ? originalChoices : stations(shownProjects, current.project),
	)
	let destination = $derived(
		current.project
			? choices.find((p) => p.id === current.project)
			: (choices.find((p) => p.id === first?.project_id) ?? choices[0]),
	)
	let ordinal = $derived(choices.findIndex((p) => p === destination) + 1)
	let visible = $derived(mapOpen && choices.length > 0)
	let stationCheck = $derived(rechecking?.scope === current.project ? rechecking : undefined)
	let stationStatus = $derived(
		stationCheck?.pending
			? zh
				? '正在核对所选项目…'
				: 'Checking selected project…'
			: stationCheck && !denied && !invalid && !withdrawn.has(stationCheck.scope)
				? zh
					? '未能确认所选项目。请重试或另选站点。'
					: 'Could not verify the selected project. Retry or select another station.'
				: zh
					? '选择一个可用站点再打开项目。'
					: 'Select a station to open its project.',
	)
	let index = $derived(new Map(shownProjects.map((p) => [p.id, p])))
	// Placeholder data disappears on a failed page load. Only fall back to a
	// still-valid cached page in the same scope, never after loss of access.
	let fallback = $derived.by(() => {
		if (!request.isError || request.data || invalid || denied || !previousPage) return
		if (previousPage[3] !== query.queryKey[3]) return
		const cached = session.cache.getQueryState(previousPage)
		if (cached?.status === 'success' && !cached.isInvalidated) return cached.data
	})
	let data = $derived(invalid || denied || hiddenScope ? undefined : (request.data ?? fallback))
	let tasks = $derived(
		withdrawn.size
			? (data?.items ?? []).filter(({ project_id }) => project_id === undefined || !withdrawn.has(project_id))
			: (data?.items ?? []),
	)
	let first = $derived(tasks[0])
	let groups = $derived(tasks.map((task) => clock.group(dueTime(task), today)))
	let page = $derived(data?.page ?? current.page)
	let pages = $derived(Math.max(1, data?.total_pages ?? 1))
	let start = $derived((page - 1) * (data?.per_page ?? 8) + 1)
	let online = $derived(session.site.online)
	let editable = $derived(!session.guest && shownProjects.some((p) => (p.max_permission ?? 0) > 0))
	let locked = $derived(!online || request.isFetching || request.isError || request.isPlaceholderData)
	let composing = $state(false)
	let captured = $state.raw<Task[]>([])
	let capturedLink = $state<HTMLAnchorElement>()
	let receipts = $derived(
		invalid || denied || hiddenScope ? [] : captured.filter((task) => index.has(task.project_id)),
	)
	let receipt = $derived(receipts[0])
	let filtered = $derived(
		current.view !== 'current' || !!current.project || !!saved || current.labels.length > 0,
	)
	let outside = $derived(
		!!data && !locked && receipts.some((task) => !tasks.some(({ id }) => id === task.id)),
	)
	let checkForImport = $derived(!session.guest && !filtered && !invalid && !locked && data?.total === 0)
	const importCheck = createQuery(() => ({
		queryKey: ['upcoming', 'home-import'],
		enabled: checkForImport,
		queryFn: async ({ signal }) => {
			const { data } = await tasksList({ client: session.client, signal, query: { per_page: 1 } })
			signal.throwIfAborted()
			session.check()
			return data.items?.length === 0
		},
	}))
	let showImport = $derived(
		checkForImport && importCheck.isSuccess && !importCheck.isFetching && importCheck.data,
	)
	let pending = $state<number>()
	let warning = $state('')
	let desk = $state<HTMLElement>()
	let place = $state.raw(untrack(() => returnPoint(session)))
	let heading = $state<HTMLElement>()
	let rows = $state<HTMLElement>()
	let create = $state<HTMLButtonElement>()
	let firstDue = $derived(first ? dueTime(first) : Infinity)
	let empty = $derived(
		current.view === 'today'
			? zh
				? '今天没有到期的待办任务'
				: 'No open tasks due today'
			: current.view === 'overdue'
				? zh
					? '没有已逾期的待办任务'
					: 'No overdue tasks'
				: focused
					? zh
						? '项目下没有待办任务'
						: 'No open tasks in this project'
					: saved || current.labels.length
						? zh
							? '没有符合筛选条件的待办任务'
							: 'No matching open tasks'
						: zh
							? '暂时没有待办任务'
							: 'No open tasks',
	)
	let offline = $derived(zh ? '离线，仅显示上次读取的结果。' : 'Offline. Showing the last results.')
	let availability = $derived(
		current.invalid
			? zh
				? '筛选链接无效。'
				: 'Invalid filter link.'
			: filter && !saved
				? zh
					? '工作台筛选已不可用。'
					: 'The dashboard filter is unavailable.'
				: invalid || (current.project && denied)
					? zh
						? '这个项目已不在地图上。'
						: 'This project is no longer on the map.'
					: denied
						? zh
							? '无法访问这些任务。'
							: 'These tasks are not accessible.'
						: zh
							? '未能读取任务。'
							: 'Could not load tasks.',
	)

	function change(fields: Record<string, string | number | undefined>) {
		const url = new URL(nav.url)
		for (const [name, value] of Object.entries(fields)) {
			if (value === undefined) url.searchParams.delete(name)
			else url.searchParams.set(name, String(value))
		}
		warning = ''
		previousPage = undefined
		nav.go(url.href, true)
	}
	function choose(project: Project) {
		change({ station: project.id, page: undefined })
	}
	function setView(next: AgendaView) {
		preference = agendaPref.save(next)
		change({ view: next, scope: undefined, page: undefined })
	}
	async function showCaptured() {
		preference = agendaPref.save('current')
		change({ view: 'current', scope: 'all', station: undefined, labels: undefined, page: undefined })
		await tick()
		capturedLink?.focus()
	}
	function reset() {
		change({ station: undefined, labels: undefined, page: undefined })
		heading?.focus({ preventScroll: true })
	}
	function turn(to: number) {
		if (to < 1 || to > pages || locked) return
		const from = query.queryKey
		change({ page: to === 1 ? undefined : to })
		previousPage = from
	}
	function open(project: Project) {
		nav.go(projectURL(project, session.user.settings))
	}
	function link(event: MouseEvent, url: string, task?: number) {
		if (event.shiftKey || event.metaKey || event.altKey || event.ctrlKey || event.button !== 0) return
		event.preventDefault()
		const point =
			event.currentTarget instanceof HTMLAnchorElement
				? rememberLink(session, event.currentTarget)
				: undefined
		nav.go(url)
		if (point && task) rememberAgendaDetail(session, point, task, nav)
	}
	function detail(task: Task) {
		const project = index.get(task.project_id)
		return project ? projectURL(project, session.user.settings) + '?task=' + task.id : '/tasks/' + task.id
	}
	function canFinish(task: Task) {
		const project = index.get(task.project_id)
		return (
			!session.guest &&
			!task.routine?.enabled &&
			!!project?.views?.length &&
			(project.max_permission ?? 0) > 0
		)
	}
	async function finish(task: Task) {
		const project = index.get(task.project_id)
		const view = boardView(project) ?? project?.views?.[0]
		if (!project || !view || !task.id || pending || locked || warning || !canFinish(task)) return
		const page = nav.url
		pending = task.id
		warning = ''
		const owner = session
		try {
			const updated = await boardSource(owner, project, view).actions.onupdate(task, { done: true })
			if (owner === session && !owner.signal.aborted) owner.feedback.confirm(task.id, updated)
		} catch (error) {
			if (owner !== session || owner.signal.aborted || nav.url !== page) return
			if (scopeDenied(error)) {
				session.cache.removeQueries({ queryKey: ['upcoming', 'home'], type: 'inactive' })
				void session.cache.invalidateQueries({ queryKey: ['projects'] })
				void request.refetch()
			}
			warning = zh ? '未能确认完成，请重新读取后核对。' : 'Could not confirm completion. Refresh to check.'
		} finally {
			pending = undefined
		}
	}
	async function retry() {
		if (request.isFetching) return
		const page = nav.url
		const check = rechecking
		const target = document.activeElement
		const here = target && rows?.contains(target)
		const result = await request.refetch()
		if (session.signal.aborted || nav.url !== page) return
		if (result.isSuccess) {
			warning = ''
			if (check?.scope === scope && rechecking === check) rechecking = undefined
		}
		await tick()
		if (here && !target.isConnected && document.activeElement === document.body)
			heading?.focus({ preventScroll: true })
	}
	// Preserve keyboard position when a successful completion removes a row.
	$effect.pre(() => {
		const next = tasks
		const button = document.activeElement
		if (!rows || !button?.matches('.finish') || !rows.contains(button)) return
		const previous = Array.from(rows.querySelectorAll('.finish'))
		const i = previous.indexOf(button)
		if (next.some((task) => String(task.id) === button.getAttribute('data-task'))) return
		void tick().then(() => {
			if (!rows || button.isConnected || document.activeElement !== document.body) return
			const remaining = rows.querySelectorAll<HTMLButtonElement>('.finish')
			;(remaining[Math.min(i, remaining.length - 1)] ?? heading)?.focus()
		})
	})
	function rangeKey(event: KeyboardEvent, index: number) {
		if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || !rows) return
		const shift = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
		if (!shift) return
		event.preventDefault()
		const buttons = rows.querySelectorAll<HTMLButtonElement>('.range')
		buttons[(index + shift + views.length) % views.length]?.focus()
	}
	function navigate(event: KeyboardEvent) {
		if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || !rows) return
		const links = Array.from(rows.querySelectorAll<HTMLAnchorElement>('.next'))
		const i = links.findIndex((link) => link === event.target)
		if (i < 0) return
		const n = event.key === 'ArrowDown' ? i + 1 : event.key === 'ArrowUp' ? i - 1 : undefined
		if (n === undefined || !links[n]) return
		event.preventDefault()
		links[n].focus()
	}
	async function closeComposer() {
		composing = false
		await tick()
		if (document.activeElement === document.body && !session.signal.aborted) create?.focus()
	}
	$effect(() => {
		if (!denied || invalid) return
		// An access failure can also invalidate a previously cached page
		// or a different range. Ask the shell for a fresh project catalog.
		session.cache.removeQueries({ queryKey: ['upcoming', 'home'], type: 'inactive' })
		if (current.project || filter) void session.cache.invalidateQueries({ queryKey: ['projects'] })
	})
	$effect(() => {
		if (!current.project || request.isFetching || request.isPlaceholderData) return
		if (denied) withdrawn.add(current.project)
		else if (request.isSuccess) withdrawn.delete(current.project)
	})
	$effect(() => {
		const point = place
		if (!point || !data || request.isPlaceholderData || !desk) return
		place = undefined
		const links = desk.querySelectorAll<HTMLAnchorElement>(
			point.inList ? '.agenda .next' : '.date a,.agenda .action',
		)
		const link = Array.from(links).find((item) => item.href === point.href)
		if (session.signal.aborted || document.activeElement !== document.body) return
		if (!link) return heading?.focus()
		desk.scrollTop += link.getBoundingClientRect().top - point.top
		link.focus({ preventScroll: true })
	})
	$effect(() => {
		if (data && !request.isPlaceholderData && !request.isFetching && !request.isError && current.page > pages)
			change({ page: pages === 1 ? undefined : pages })
	})
	onMount(() => {
		const resize = () => {
			const next = shortViewport.matches
			if (!(next ? compactOpen : regularOpen) && mapPanel?.contains(document.activeElement))
				mapButton?.focus()
			compact = next
		}
		shortViewport.addEventListener('change', resize)
		resize()
		const updateToday = () => {
			if (!document.hidden) now = Date.now()
		}
		const resume = async () => {
			if (document.hidden || !online || session.signal.aborted) return
			updateToday()
			await tick()
			const target = scope
			if (!target || invalid || (rechecking?.scope === target && rechecking.pending)) return
			const check = { scope: target, pending: true }
			rechecking = check
			const key = query.queryKey
			if (request.isFetching) await session.cache.cancelQueries({ queryKey: key, exact: true })
			if (session.signal.aborted || query.queryKey !== key) {
				if (rechecking === check) rechecking = undefined
				return
			}
			const result = await request.refetch()
			if (!session.signal.aborted && rechecking === check)
				rechecking = result.isSuccess ? undefined : { scope: target, pending: false }
		}
		const timer = setInterval(updateToday, 30000)
		document.addEventListener('visibilitychange', resume)
		const stop = session.site.listen((connected) => {
			if (connected) void resume()
		})
		return () => {
			clearInterval(timer)
			shortViewport.removeEventListener('change', resize)
			document.removeEventListener('visibilitychange', resume)
			stop()
		}
	})
</script>

<div class={['desk', { compact }]} bind:this={desk}>
	<section class={['primary-block', { folded: !visible }]} aria-label={homeTitle}>
		<div class="date">
			<div class="toolbar">
				<h1>{homeTitle}</h1>
				{#if meter && !session.guest}<Gauge {meter} {lang} mode="home" />{/if}
				{#if choices.length}
					<button
						class="icon-key"
						aria-controls={mapId}
						aria-expanded={visible}
						aria-label={mapTitle}
						title={mapTitle}
						onclick={toggleMap}
						bind:this={mapButton}
					>
						<MapIcon size={18} />
					</button>
				{/if}
				<div class="cap">
					<button
						class="icon-key"
						aria-label={settingsTitle}
						title={settingsTitle}
						onclick={() => options?.showModal()}
					>
						<SlidersHorizontal size={18} />
					</button>
				</div>
			</div>
			<time class="today" datetime={today}>
				<strong>{today.slice(-2)}</strong>
				<span class="calendar">
					<b class="wide">{clock.weekday(now)}</b>
					<span class="wide">{clock.yearMonth(now)}</span>
					<b class="short">{clock.shortDay(now)}</b>
					<span class="short">{clock.shortMonth(now)}</span>
					<small class="digits"><CalendarClock size={13} /> {zone}</small>
				</span>
			</time>
			<div class="summary" aria-live="polite">
				<div class="caption">
					<span>{page === 1 ? (zh ? '下一项' : 'Next up') : zh ? '本页首项' : 'First on this page'}</span>
					{#if first}
						<small class={{ late: firstDue < now }}>
							{firstDue < now ? (zh ? '逾期 · ' : 'Overdue · ') : ''}{clock.due(firstDue, now, today)}
						</small>
					{/if}
				</div>
				{#if first}
					{const url = $derived(detail(first))}
					<a href={url} title={first.title} onclick={(e) => link(e, url)}>
						<span>{first.title}</span><ArrowUpRight size={17} />
					</a>
					<small class={['origin', { other: destination?.id !== first.project_id }]}>
						{index.get(first.project_id)?.title || first.identifier}
					</small>
				{:else if invalid || request.isError}
					<strong>{availability}</strong>
				{:else if data}
					<strong>{empty}</strong>
				{:else}
					<strong>{zh ? '正在读取任务…' : 'Loading tasks…'}</strong>
				{/if}
			</div>
			{#if destination}
				{const url = $derived(projectURL(destination, session.user.settings))}
				<a
					class="action primary"
					title={(zh ? '打开项目 · ' : 'Open project · ') + destination.title}
					href={url}
					onclick={(e) => link(e, url)}
				>
					<b aria-hidden="true"><MapPin size={16} />{String(ordinal).padStart(2, '0')}</b>
					<span class="station-title">{destination.title}</span>
					<span class="station-code">{stationCode(destination)}</span>
					<small>{zh ? '打开项目' : 'Open project'}</small><ArrowRight size={20} />
				</a>
			{:else if current.project && choices.length}
				<p class="station-status" role="status">{stationStatus}</p>
			{:else if !session.guest}
				<a class="action primary" href="/projects/new" onclick={(e) => link(e, '/projects/new')}>
					<Plus size={19} /><span>
						{localize('project.create.header', zh ? '新建项目' : 'New project')}
					</span><ArrowRight size={20} />
				</a>
			{/if}
			{#if welcome && guide && !session.guest}
				<div class="welcome">
					<button class="learn" onclick={guide}>
						{zh ? '第一次用？查看使用指南' : 'New here? Take a tour'}
						<ArrowUpRight size={15} />
					</button>
					<button
						class="icon-key"
						aria-label={zh ? '收起指南提示' : 'Dismiss tour tip'}
						onclick={hideWelcome}
					>
						<X size={15} />
					</button>
				</div>
			{/if}
		</div>
		<div id={mapId} class="map" bind:this={mapPanel} hidden={!visible}>
			{#if visible}
				<Terrain
					{lang}
					projects={shownProjects}
					{scene}
					preview={quality === 'preview'}
					quality={quality === 'preview' ? 'auto' : quality}
					selectedId={destination?.id ?? null}
					onselect={choose}
					onopen={open}
					onmore={() => nav.go('/projects')}
				/>
			{/if}
		</div>
	</section>
	<div class="indexes">
		<section class="agenda" bind:this={rows}>
			<header>
				<h2 bind:this={heading} tabindex="-1">
					{localize('workspace.views.current', zh ? '待办任务' : 'Open tasks')}
					{#if data?.total !== undefined}<span class="digits count">{number.format(data.total)}</span>{/if}
				</h2>
				<div class="actions">
					{#if editable}
						<button
							class="icon-key add"
							aria-label={localize('quickActions.cmds.newTask', zh ? '快速添加任务' : 'Quick add task')}
							title={localize('quickActions.cmds.newTask', zh ? '快速添加任务' : 'Quick add task')}
							onclick={() => (composing = true)}
							bind:this={create}
						>
							<Plus size={19} />
						</button>
					{/if}
					{#each views as view, i}
						<button
							class="range"
							aria-pressed={current.view === view}
							onkeydown={(e) => rangeKey(e, i)}
							onclick={() => setView(view)}
						>
							{labels[i]}
						</button>
					{/each}
				</div>
				{#if current.project || saved || current.labels.length || invalid}
					<div class="scope">
						{#if !hiddenScope && (focused || saved)}<b>{focused?.title ?? saved?.title}</b>{/if}
						{#if current.labels.length}<span>
								{localize('label.title', zh ? '标签' : 'Labels')} · {current.labels
									.map((id) => '#' + id)
									.join(', ')}
							</span>{/if}
						{#if !filter}
							<button class="action" onclick={reset}><Undo2 size={16} />{allTasks}</button>
						{:else}
							<a
								class="action"
								href="/user/settings/general"
								onclick={(e) => link(e, '/user/settings/general')}
							>
								{zh ? '工作台筛选' : 'Dashboard filter'}<ArrowUpRight size={15} />
							</a>
						{/if}
					</div>
				{/if}
			</header>
			{#if receipt}
				<div class="confirmation">
					<div role="status">
						{zh
							? `已添加 ${number.format(receipts.length)} 项任务`
							: receipts.length === 1
								? 'Added 1 task'
								: `Added ${number.format(receipts.length)} tasks`}
						{#if outside && filtered}
							<span>
								{zh ? '新增任务未全部显示在当前结果中。' : 'New tasks are outside the current results.'}
							</span>
						{/if}
					</div>
					<a
						class="action"
						href={detail(receipt)}
						onclick={(event) => link(event, detail(receipt), receipt.id)}
						bind:this={capturedLink}
					>
						{receipt.title}<ArrowUpRight size={15} />
					</a>
					{#if outside && filtered}
						<button class="action" onclick={showCaptured}>{zh ? '显示全部' : 'Show all'}</button>
					{/if}
				</div>
			{/if}
			{#if warning}<div role="alert" class="issue">
					{warning}<button class="action" onclick={retry}>{zh ? '重新读取' : 'Refresh'}</button>
				</div>{/if}
			{#if invalid || (current.project && denied)}
				<p role="status" class="stage">{availability}</p>
			{:else if request.isError && !data}
				<Issue {lang} error={request.error} {retry} />
			{:else if data}
				{#if request.isError || request.isFetching || !online}
					<div class="notice" role="status">
						{!online
							? offline
							: fallback
								? zh
									? '翻页失败，仍显示上一页。'
									: 'Page failed to load. Previous results shown.'
								: request.isError
									? zh
										? '更新失败，显示上次读取的结果。'
										: 'Refresh failed. Showing the last results.'
									: request.isPlaceholderData
										? zh
											? '正在翻页，仍显示上一页。'
											: 'Loading another page. Previous results shown.'
										: zh
											? '正在更新待办任务…'
											: 'Refreshing open tasks…'}
						{#if online && request.isError}<button class="action" onclick={retry}>
								{localize('sharing.retry', zh ? '重试' : 'Retry')}
							</button>{/if}
					</div>
				{/if}
				{#each tasks as task, i (task.id)}
					{const project = $derived(index.get(task.project_id))}
					{const due = $derived(dueTime(task))}
					{const url = $derived(detail(task))}
					{#if groups[i] !== groups[i - 1] && current.view === 'current'}
						<h3 class={{ late: groups[i]?.overdue }}>{groups[i]?.label}</h3>
					{/if}
					<div class="item">
						{#if canFinish(task)}
							<button
								class="icon-key finish"
								data-task={task.id}
								aria-busy={pending === task.id}
								aria-label={(zh ? '标记完成 · ' : 'Mark done · ') + task.title}
								aria-disabled={locked || !!pending || !!warning}
								onclick={() => finish(task)}
							>
								{#if pending === task.id}<Clock3 size={16} />{:else}<Check size={16} />{/if}
							</button>
						{/if}
						<a
							class="next"
							data-agenda-id={task.id}
							href={url}
							onclick={(e) => link(e, url, task.id)}
							onkeydown={navigate}
						>
							<span class={['when', { late: due < now }]}>
								{#if due < now && !groups[i]?.overdue}<b>{zh ? '已过截止时间' : 'Past due'}</b>{/if}
								{clock.due(due, now, today)}
							</span>
							<span class="subject">
								<strong dir="auto" title={task.title}>{task.title}</strong>
								<small>
									{#if task.is_unread}<b>{localize('notification.unread', zh ? '未读' : 'Unread')}</b>{/if}
									<span>{project?.title || task.identifier}</span>
									{#if task.priority}<span><Flag size={12} />{task.priority}</span>{/if}
									{#if task.repeat_after || task.repeat_mode}<Repeat size={14} />{/if}
									{#if task.comment_count}<span><MessageSquare size={13} />{task.comment_count}</span>{/if}
								</small>
							</span>
							<ArrowUpRight size={16} />
						</a>
					</div>
				{:else}
					<div class="stage" role="status">
						<p>{empty}</p>
						{#if current.view === 'today'}
							<a class="action" href="/tasks/by/upcoming" onclick={(e) => link(e, '/tasks/by/upcoming')}>
								{localize('workspace.seeUpcoming', zh ? '查看近期任务' : 'See upcoming tasks')}<ArrowUpRight
									size={15}
								/>
							</a>
						{:else}
							<a class="action" href="/calendar" onclick={(e) => link(e, '/calendar')}>
								{zh ? '查看日历' : 'Open calendar'}<ArrowUpRight size={15} />
							</a>
						{/if}
						{#if showImport}
							<a
								class="action"
								href="/user/settings/migrate"
								onclick={(e) => link(e, '/user/settings/migrate')}
							>
								{localize('home.project.import', zh ? '导入项目' : 'Import projects')}<ArrowUpRight
									size={15}
								/>
							</a>
						{/if}
					</div>
				{/each}
				{#if pages > 1}
					<footer>
						<span class="digits" aria-live="polite">
							{number.format(start)}–{number.format(start + tasks.length - 1)} / {number.format(data.total!)}
						</span>
						<button
							class="icon-key"
							aria-disabled={locked || page <= 1}
							aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
							onclick={() => turn(page - 1)}
						>
							<ChevronLeft size={18} />
						</button>
						<button
							class="icon-key"
							aria-disabled={locked || page >= pages}
							aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
							onclick={() => turn(page + 1)}
						>
							<ChevronRight size={18} />
						</button>
					</footer>
				{/if}
			{:else}
				<div class="stage" role="status">{zh ? '正在读取待办任务…' : 'Loading tasks…'}</div>
			{/if}
		</section>
		<Library compact {session} projects={shownProjects} {lang} {nav} />
	</div>
</div>

{#if composing}
	{#await openView('search/Palette', () => import('../search/Palette.svelte'))}
		<button class="action" onclick={closeComposer}>{zh ? '正在打开，点击取消' : 'Opening · Cancel'}</button>
	{:then module}
		<module.default
			{session}
			{lang}
			{nav}
			projects={shownProjects}
			start
			close={closeComposer}
			oncreated={(tasks) => (captured = tasks)}
			help={() => {
				void closeComposer()
				guide?.()
			}}
		/>
	{:catch}
		<button class="action" onclick={closeComposer}>
			{zh ? '加载失败，点击关闭' : 'Could not load. Close'}
		</button>
	{/await}
{/if}

<dialog bind:this={options} aria-label={settingsTitle}>
	<header>
		<h2>{settingsTitle}</h2>
		<button
			class="icon-key"
			aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
			onclick={() => options?.close()}
		>
			<X size={20} />
		</button>
	</header>
	<label>
		{zh ? '场景' : 'Scene'}
		<select value={scene} onchange={(e) => (scene = sitePref.save(e.currentTarget.value as Site))}>
			{#each sites as value, i}<option {value}>{siteLabels[i]}</option>{/each}
		</select>
	</label>
	<label>
		{zh ? '画质' : 'Quality'}
		<select
			value={quality}
			onchange={(e) => (quality = qualityPref.save(e.currentTarget.value as Quality | 'preview'))}
		>
			{#each levels as value, i}<option {value}>{levelLabels[i]}</option>{/each}
		</select>
	</label>
	<p>
		{zh
			? '按需模式下，点地图上的 3D 即可开启三维。自动模式根据设备、网络和减少动态效果设置选择画质。静态模式保留选点和项目列表。'
			: 'Choose 3D on the map in on-demand mode. Auto adjusts for your device, network and reduced motion. Static keeps project selection and list access.'}
	</p>
	<p>
		{zh
			? '地图最多显示三个未归档项目。选择站点可查看项目待办。收藏或更新时间变化后，已选项目仍会留在地图上。'
			: 'Select a station to see its open tasks. The map shows up to three active projects and keeps your selection when favourites or recent updates change.'}
	</p>
	<button class="action solid" onclick={() => options?.close()}>
		{localize('task.attributes.done', zh ? '完成' : 'Done')}
	</button>
</dialog>

<style>
	.desk {
		container: desk / inline-size;
		overflow: auto;
		flex: 1;
		padding: clamp(12px, 1.8vw, 42px);
	}
	.desk > * {
		max-width: 1900px;
		margin-inline: auto;
	}
	.primary-block {
		min-height: clamp(340px, 40dvh, 480px);
		display: grid;
		grid-template-columns: minmax(310px, 34%) minmax(0, 1fr);
		background: var(--surface);
		border: 1px solid var(--line);
	}
	.date {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 12px;
		padding: clamp(16px, 1.85cqw, 32px);
		background:
			radial-gradient(circle, var(--line) 0.6px, transparent 0.9px) top right / 9px 9px,
			var(--surface);
		position: relative;
		min-width: 0;
		isolation: isolate;
	}
	.date::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		background: linear-gradient(105deg, var(--surface) 30%, transparent 98%);
	}
	.map {
		position: relative;
		background: var(--dim);
		min-height: 270px;
	}
	.toolbar,
	header,
	.actions,
	footer,
	.welcome,
	.scope,
	.notice {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.toolbar {
		position: relative;
		border-top: 4px solid var(--ink);
		padding-top: 6px;
		gap: 2px;
	}
	.toolbar::before {
		content: '';
		position: absolute;
		top: -4px;
		right: 0;
		width: 70px;
		height: 4px;
		border-left: 12px solid var(--surface);
		background: repeating-linear-gradient(-60deg, var(--surface) 0 2px, var(--ink) 2px 4px);
	}
	.toolbar > .icon-key[aria-expanded='false'] {
		background: var(--dim);
	}
	h1,
	h2 {
		margin: 0;
		overflow-wrap: anywhere;
		letter-spacing: -0.035em;
	}
	h1 {
		font-size: clamp(1.42rem, 2cqw, 2rem);
	}
	h2 {
		font-size: 1.28rem;
	}
	.today {
		display: flex;
		flex-wrap: wrap;
		gap: 6px clamp(12px, 1.55cqw, 24px);
		align-items: center;
	}
	.today strong {
		font: 840 clamp(5rem, 9.5cqw, 10.1rem)/0.82 var(--display);
		margin: 0.06em 0 -0.02em -0.045em;
		letter-spacing: -0.046em;
	}
	.calendar {
		flex: 1 1 6rem;
		min-width: 0;
		display: grid;
		gap: 3px;
		overflow-wrap: anywhere;
		font-weight: 650;
		font-size: 0.94rem;
	}
	.calendar .short {
		display: none;
	}
	.calendar b {
		font-size: 1.24rem;
	}
	.calendar .digits {
		margin-top: 5px;
		display: flex;
		gap: 6px;
		align-items: center;
		color: var(--muted);
		line-height: 1.5;
	}
	.calendar :global(svg) {
		flex: none;
	}
	.summary {
		position: relative;
		min-width: 0;
		display: grid;
		align-content: center;
		gap: 4px;
		min-height: 4.65rem;
		background: var(--surface);
		overflow-wrap: anywhere;
	}
	.caption {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px 12px;
		font-weight: 650;
		color: var(--muted);
		font-size: 0.81rem;
	}
	.caption span {
		display: inline-flex;
		align-items: center;
		gap: 7px;
	}
	.caption span::before {
		content: '';
		width: 19px;
		height: 9px;
		background: repeating-linear-gradient(-62deg, var(--hot) 0 2px, var(--accent) 2px 5px);
		transform: skew(-22deg);
		margin: 0 2px;
	}
	.caption small,
	.origin {
		color: var(--muted);
		font-size: 0.8rem;
		font-variant-numeric: tabular-nums;
	}
	.origin,
	.primary .station-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.summary a {
		display: flex;
		align-items: center;
		text-decoration: none;
	}
	.summary a span,
	.summary strong {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		font-size: clamp(1.05rem, 1.54cqw, 1.7rem);
		font-weight: 740;
		line-height: 1.3;
	}
	.summary a::after {
		content: '';
		position: absolute;
		inset: 0;
	}
	.summary a :global(svg) {
		flex: none;
		margin-inline-start: 7px;
	}
	.summary a:hover,
	.learn:hover,
	.next:hover strong {
		text-decoration: underline;
	}
	.primary {
		position: relative;
		font-weight: 750;
		text-decoration: none;
		gap: 12px;
		padding: 9px 17px;
		min-width: 0;
		isolation: isolate;
	}
	.primary b {
		display: flex;
		align-items: center;
		gap: 5px;
		font: 650 0.87rem var(--mono);
		border-inline-end: 1px solid currentColor;
		padding-inline-end: 12px;
	}
	.primary span:not(.station-code) {
		margin-inline-end: auto;
		min-width: 0;
	}
	.primary .station-code {
		font: 690 0.75rem var(--mono);
		max-width: 40%;
		flex: 0 0 auto;
		overflow-wrap: anywhere;
	}
	.station-status {
		grid-column: 1 / -1;
		margin: 0;
		padding-block: 8px;
		font-size: 0.875rem;
		color: var(--muted);
	}
	.primary small {
		flex: none;
		font-size: 0.785rem;
	}
	.primary::after {
		content: '';
		position: absolute;
		z-index: -1;
		inset: 0 0 0 auto;
		width: 54px;
		background: repeating-linear-gradient(-58deg, #1718192b 0 1px, transparent 1px 3px);
		clip-path: polygon(55% 0, 100% 0, 100% 100%, 0 100%);
	}
	.welcome {
		background: var(--dim);
		border-inline-start: 4px solid var(--line);
		margin-top: -6px;
	}
	.learn {
		flex: 1;
		display: flex;
		gap: 6px;
		align-items: center;
		font-weight: 600;
		font-size: 0.81rem;
		text-align: start;
		min-height: 36px;
		padding: 4px 8px;
	}
	.primary-block.folded {
		display: block;
		min-height: 0;
	}
	.indexes {
		display: grid;
		grid-template-columns: minmax(0, 1.26fr) minmax(0, 1fr);
		gap: clamp(22px, 3cqw, 54px);
		margin-top: 23px;
	}
	.agenda {
		container: agenda / inline-size;
	}
	header {
		justify-content: space-between;
		border-bottom: 2px solid var(--ink);
		padding-bottom: 8px;
		margin-bottom: 4px;
		min-height: 44px;
	}
	.count {
		display: inline-block;
		vertical-align: middle;
		font-size: 0.78rem;
		letter-spacing: 0;
		padding: 3px 8px;
		border-left: 1px solid var(--line);
		margin-left: 8px;
		color: var(--muted);
	}
	.range {
		min-height: 36px;
		min-width: 44px;
		font-size: 0.875rem;
		font-weight: 660;
		padding-inline: 10px;
	}
	.range:hover {
		background: var(--dim);
	}
	.range[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	.add {
		border: 1px solid var(--line);
	}
	.scope,
	.notice {
		font-size: 0.875rem;
		overflow-wrap: anywhere;
		padding: 6px;
		background: var(--surface);
	}
	.scope {
		flex-basis: 100%;
	}
	.scope .action,
	.notice .action {
		margin-inline-start: auto;
	}
	.notice {
		color: var(--warn);
	}
	.confirmation {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 6px 12px;
		padding: 10px 0;
		border-block-end: 1px solid var(--line);
		font-size: 0.875rem;
		overflow-wrap: anywhere;
	}
	.confirmation span {
		display: block;
	}
	h3 {
		display: flex;
		align-items: center;
		margin: 10px 0 0;
		gap: 8px;
		color: var(--blue);
		font-size: 0.81rem;
	}
	h3::before {
		content: '';
		width: 6px;
		height: 6px;
		background: currentColor;
		transform: rotate(45deg);
		margin: 0 2px;
	}
	h3.late {
		color: var(--error);
	}
	.item {
		display: flex;
		align-items: center;
		border-bottom: 1px solid var(--line);
	}
	.item:hover,
	.item:focus-within {
		background: var(--surface);
	}
	.finish :global(svg) {
		border: 1px solid currentColor;
	}
	.finish:not(:hover, :focus-visible, [aria-busy='true']) :global(svg path),
	.finish[aria-disabled='true']:not([aria-busy='true']) :global(svg path) {
		opacity: 0;
	}
	[aria-disabled='true'] {
		color: var(--muted);
		cursor: default;
	}
	.next {
		flex: 1;
		min-width: 0;
		display: grid;
		align-items: center;
		grid-template-columns: minmax(6rem, 25%) minmax(0, 1fr) auto;
		gap: 12px;
		padding: 9px 6px;
		text-decoration: none;
		font-size: 0.94rem;
		overflow-wrap: anywhere;
	}
	.when,
	.subject small {
		font-size: 0.8rem;
		color: var(--muted);
		line-height: 1.4;
	}
	.when {
		font-weight: 580;
		font-variant-numeric: tabular-nums;
	}
	.when b {
		display: block;
		font-size: 0.75rem;
	}
	.caption .late,
	.when.late {
		color: var(--error);
	}
	.subject strong {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		overflow: hidden;
		text-wrap: balance;
	}
	.subject small {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 10px;
		margin-top: 3px;
	}
	.subject small b {
		color: var(--blue);
	}
	.subject small :global(svg) {
		margin-right: 3px;
	}
	footer {
		justify-content: end;
		gap: 8px;
		padding: 6px 0;
	}
	footer .digits {
		margin-right: auto;
		overflow-wrap: anywhere;
	}

	dialog {
		width: min(27rem, 94vw);
		max-height: 90dvh;
		padding: 18px 24px;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 5px solid var(--ink);
	}
	dialog::backdrop {
		background: #121c25a1;
	}
	dialog label {
		display: grid;
		grid-template-columns: fit-content(45%) minmax(0, 1fr);
		align-items: center;
		gap: 14px;
		margin: 12px 0;
	}
	dialog select {
		min-height: 44px;
		background: var(--surface);
		padding: 4px 10px;
		border: 1px solid var(--muted);
	}
	dialog p {
		color: var(--muted);
		font-size: 0.875rem;
		line-height: 1.55;
	}
	dialog .solid {
		min-height: 44px;
		width: 100%;
	}

	@container desk (min-width: 860px) {
		.folded .date {
			display: grid;
			grid-template-columns: minmax(0, 0.9fr) minmax(0, 1fr) minmax(0, 0.9fr);
			align-items: center;
			column-gap: 30px;
		}
		.folded .toolbar {
			grid-column: 1/-1;
		}
		.folded .welcome {
			grid-column: 1/-1;
		}
		.folded .today strong {
			font-size: clamp(4rem, 6cqw, 7rem);
		}
	}
	@container desk (max-width: 850px) {
		.indexes {
			grid-template-columns: minmax(0, 1fr);
		}
		.primary-block {
			grid-template-columns: minmax(274px, 42%) minmax(0, 1fr);
		}
	}
	@container desk (max-width: 635px) {
		.primary-block {
			display: flex;
			flex-direction: column;
			min-height: 0;
		}
		.date {
			padding: 10px 12px;
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			align-items: center;
			gap: 8px 4px;
		}
		.today {
			grid-area: 1/1;
			gap: 4px 10px;
		}
		.today strong {
			font-size: clamp(2.4rem, 13cqw, 3.8rem);
		}
		.calendar {
			flex-basis: 3.8rem;
			font-size: 0.755rem;
			gap: 0;
		}
		.calendar b {
			font-size: 0.91rem;
		}
		.calendar .digits {
			display: none;
		}
		.toolbar {
			grid-area: 1/2;
			border: none;
			padding: 0;
			gap: 0;
		}
		.toolbar::before {
			content: none;
		}
		.toolbar .icon-key,
		.welcome .icon-key,
		.learn {
			min-height: 44px;
			min-width: 44px;
		}
		.welcome,
		.summary,
		.primary {
			grid-column: 1/-1;
		}
		.welcome {
			margin-top: 0;
		}
		h1 {
			font-size: 1.24rem;
		}
		.summary {
			min-height: 3.3rem;
			gap: 2px;
		}
		.summary a span,
		.summary strong {
			font-size: 1rem;
		}
		.origin:not(.other) {
			display: none;
		}
		.primary {
			min-height: 44px;
			padding: 8px 12px;
		}
		.map {
			height: clamp(190px, 27dvh, 260px);
			min-height: 0;
		}
		.indexes {
			margin-top: 14px;
		}
	}
	@container desk (max-width: 475px) {
		h1 {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}
	.compact .date {
		row-gap: 6px;
	}
	.compact .welcome {
		flex-wrap: nowrap;
		gap: 2px;
	}
	.compact .welcome .icon-key,
	.compact .learn :global(svg) {
		flex: none;
	}
	.compact .indexes {
		margin-top: 10px;
	}
	@container desk (max-width: 70rem) {
		.primary {
			gap: 8px;
		}
		.primary b {
			padding-inline-end: 8px;
		}
	}
	@container desk (max-width: 90rem) {
		.primary small {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}
	@container desk (max-width: 20rem) {
		.calendar .wide {
			display: none;
		}
		.calendar .short {
			display: block;
		}
		.primary {
			flex-wrap: wrap;
		}
		.primary span:not(.station-code) {
			flex: 1;
			min-width: 0;
		}
	}
	@container agenda (max-width: 490px) {
		header {
			gap: 4px;
			padding-bottom: 4px;
		}
		h2 {
			font-size: 1.08rem;
		}
		.count {
			font-size: 0.69rem;
			margin-left: 4px;
			padding-inline: 5px;
		}
		.actions {
			gap: 1px;
		}
		.range {
			font-size: 0.81rem;
			padding-inline: 6px;
		}
		.next {
			gap: 7px;
			padding-inline: 3px;
			grid-template-columns: minmax(0, 29%) minmax(0, 1fr) auto;
		}
		.when {
			font-size: 0.77rem;
		}
	}
	@container agenda (max-width: 20rem) {
		.next {
			grid-template-columns: minmax(0, 1fr) auto;
		}
		.when {
			grid-column: 1/-1;
		}
		.when b {
			display: inline;
			margin-inline-end: 6px;
			white-space: nowrap;
		}
	}
	@media (pointer: coarse) {
		.range,
		.learn {
			min-height: 44px;
		}
	}
	@media (max-height: 450px) {
		@container desk (540px <= width <= 850px) {
			.primary-block {
				display: block;
				min-height: 0;
			}
			.date {
				display: grid;
				grid-template-columns: minmax(0, 0.72fr) minmax(0, 1.28fr);
				align-items: center;
				gap: 8px 16px;
				padding: 8px 12px;
			}
			.toolbar,
			.primary,
			.welcome {
				grid-column: 1/-1;
			}
			.toolbar {
				grid-row: 1;
				padding-top: 2px;
			}
			h1 {
				font-size: 1.24rem;
			}
			.today {
				grid-area: 2/1;
				flex-wrap: nowrap;
				gap: 4px 10px;
			}
			.today strong {
				font-size: clamp(1.7rem, 11dvh, 3.2rem);
			}
			.calendar {
				gap: 0;
			}
			.calendar b {
				font-size: 1em;
			}
			.calendar .wide {
				display: none;
			}
			.calendar .short {
				display: block;
			}
			.summary {
				grid-area: 2/2;
				min-height: 0;
			}
			.map {
				min-height: 0;
				height: clamp(170px, 55dvh, 220px);
			}
		}
	}
	@media (forced-colors: active) {
		.range[aria-pressed='true'] {
			text-decoration: underline;
			text-decoration-thickness: 3px;
		}
	}
	@media print {
		.desk {
			overflow: visible;
			padding: 0;
		}
		.map,
		.toolbar button,
		.welcome,
		.actions,
		.finish {
			display: none;
		}
		.primary-block {
			display: block;
			min-height: 0;
		}
		h3 {
			display: flex;
			align-items: center;
			margin: 10px 0 0;
			gap: 8px;
			color: var(--blue);
			font-size: 0.81rem;
		}
		h3::before {
			content: '';
			width: 6px;
			height: 6px;
			background: currentColor;
			transform: rotate(45deg);
			margin: 0 2px;
		}
		h3.late {
			color: var(--error);
		}
		.item {
			break-inside: avoid;
		}
	}
</style>
