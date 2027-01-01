<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import aronaPortrait from '../conversations/portrait'
	import LanguageChoice from '../i18n/LanguageChoice.svelte'
	import { openView } from '../core/viewLoader'
	import { hasChatDrafts } from '../core/chatGuard'
	import { pages, isPage } from './pages'
	import PageOpening from './PageOpening.svelte'
	import PageSilhouette, { silhouetteFor } from './PageSilhouette.svelte'
	import Activity from '../instruments/Activity.svelte'
	import AddHome from '../instruments/AddHome.svelte'
	import Confirmation from '../notifications/Confirmation.svelte'
	import PendingRead from './PendingRead.svelte'
	import { projectsRead } from '@sdk/sdk.gen'
	import { scheduled } from '../management/access'
	import { formatDate } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import type { CatalogBoard } from '../core/projectPages'
	import { viewIdentity } from '../core/viewIdentity'
	import { viewWasRemovedByRestore } from '../versions/refresh'
	import ProjectView from '../workspace/Project.svelte'
	import SignOutAll from './SignOutAll.svelte'
	import { loadProgress, progressKey, saveProgress } from '../search/progress'
	import { onMount, untrack, flushSync, tick } from 'svelte'
	import { MediaQuery } from 'svelte/reactivity'
	import RailProjects from './RailProjects.svelte'
	import FilterRail from '../filters/FilterRail.svelte'
	import RailSize from './RailSize.svelte'
	import { getNativeAndroidClientInfo, openNativeAndroidClientSettings } from '../native/bridge'
	import { provideTracking } from '../time/gate'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		Tags,
		CircleHelp,
		Search,
		UsersRound,
		Info,
		Globe2,
		UserRoundCog,
		Smartphone,
		HardDrive,
		CalendarDays,
		Workflow,
		Orbit,
		NotebookPen,
		Sprout,
		SlidersHorizontal,
		Clock3,
		ArrowRightLeft,
		History,
		ChevronDown,
		FolderKanban,
		ListFilter,
		Star,
		LayoutDashboard,
		Languages,
		LogOut,
		Menu,
		PanelLeft,
		X,
		WifiOff,
		Globe,
	} from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import { retryableBoardRead } from '../board/recovery'
	import CooldownMessage from '../access/CooldownMessage.svelte'
	import { Cooldown } from '../core/cooldown.svelte'
	import type { Session } from '../core/session'
	import { projectIndex, taskQuery } from '../core/projects'
	import { defaultsFor, defaultView, rememberProject } from '../settings/preferred'
	import { locationOf, recordVisit, type Station } from '../search/stations'
	import { projectViewPreference, projectViewCloudKey, rememberProjectView } from '../views/memory'
	import { cloudValue, saveCloud, watchCloud, syncStatus, refreshCloud } from '../core/cloudPreferences'
	import AccountAvatar from '../settings/AccountAvatar.svelte'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import { readPreference, type Theme } from './prefs'
	import { navigationKeys, navigationPrefix } from './navigationKeys'
	import { localTaskDrafts, clearTaskDrafts } from '../tasks/drafts'
	import { countDeviceDrafts, clearDeviceDrafts } from '../compass/storage'
	import Issue from './Issue.svelte'
	import ModuleIssue from './ModuleIssue.svelte'
	import Brand from './Brand.svelte'
	import Bell from '../notifications/Bell.svelte'
	import Gauge from '../instruments/Gauge.svelte'
	import { monitor } from '../instruments/monitor.svelte'
	import Release from '../instruments/Release.svelte'
	import ProjectMenu from './ProjectMenu.svelte'
	import Place from '../backdrops/Place.svelte'
	import Control from '../speech/Control.svelte'
	import { VoiceTrail } from '../speech/trail'
	import NavigationIsland from './NavigationIsland.svelte'
	import { provideIsland } from './island.svelte'
	import Companion from '../conversations/Companion.svelte'
	let {
		opening = $bindable(),
		credentials,
		session,
		lang,
		language,
		nav,
		exit,
		appearance,
		theme,
	}: {
		opening?: CatalogBoard
		credentials: Cooldown
		session: Session
		lang: Lang
		language: import('../i18n/locales').ChangeLanguage
		nav: Navigation
		exit: (reason?: 'partial') => void
		theme: Theme
		appearance: (v: Theme) => void
	} = $props()
	const tracker = untrack(() => provideTracking(session, nav))
	const projects = createQuery(() => ({ ...projectIndex(session), retryOnMount: false }))
	// Opening a drawer keeps the current page and catalog subscriptions intact.
	const { name: section, project: routeProject, view: routeView, task: routeTask } = $derived(nav.current)
	const route = $derived({ name: section, project: routeProject, view: routeView })
	const projectAction = $derived(nav.current.name === 'projectAction' ? nav.current.action : null)
	const directTask = $derived(section === 'task' ? routeTask : null)
	// The catalog may still be loading when the task resolves or fails.
	const direct = createQuery(() => ({
		...taskQuery(session, directTask),
		notifyOnChangeProps: ['data', 'error', 'isPending', 'isFetching', 'isError'],
	}))
	let records = $derived((projects.data ?? []).filter((p) => (p.id ?? 0) > 0))
	let shared = $derived(!session.guest && records.some((p) => p.owner?.id !== session.user.id))
	// No realtime support is required for a foreground access check. The
	// normal reconnect path already verifies the board before resuming edits.
	$effect(() => {
		if (!shared) return
		const active = new AbortController()
		const options = { signal: active.signal }
		function reconcile() {
			if (document.hidden || !session.site.online || session.signal.aborted) return
			void projects.refetch({ cancelRefetch: false })
		}
		window.addEventListener('focus', reconcile, options)
		window.addEventListener('online', reconcile, options)
		document.addEventListener('visibilitychange', reconcile, options)
		return () => active.abort()
	})
	let active = $derived(records.filter((p) => !p.is_archived))
	let favorites = $derived(route.name === 'project' && route.project === -1 && !session.guest)
	let catalogFavorite = $derived(projects.data?.find((p) => p.id === -1))
	// An empty collection is absent from the legacy project index. Its
	// direct URL must still work when the last favorite is removed.
	const fallback = createQuery(() => ({
		queryKey: ['favorite-project'],
		enabled: favorites && !projects.isPending && !projects.isError && !catalogFavorite,
		queryFn: async ({ signal }) => {
			const { data } = await projectsRead({ client: session.client, path: { id: -1 }, signal })
			session.check()
			return data
		},
	}))
	let favorite = $derived(catalogFavorite ?? fallback.data)
	let project = $derived(
		favorites && favorite?.id === -1
			? {
					...favorite,
					views: favorite.views?.map((row) => ({
						...row,
						title:
							lang === 'zh-CN' ? (row.id === -1 ? '列表' : row.id === -2 ? '甘特图' : '表格') : row.title,
					})),
					title: lang === 'zh-CN' ? '收藏任务' : 'Favorite tasks',
					description:
						lang === 'zh-CN'
							? '这里汇集了你在各个项目中收藏的任务。'
							: 'Tasks you starred across your projects.',
					max_permission: 0 as const,
				}
			: records.find((p) => p.id === route.project),
	)
	let favoriteScope = $derived(
		favorites && session.user.id && !projects.isPending && !projects.isError
			? { project: -1, user: session.user.id, sources: new Map(records.map((p) => [p.id!, p])) }
			: undefined,
	)
	let preferredViewEpoch = $state(0)
	onMount(() => watchCloud(session, projectViewCloudKey, () => preferredViewEpoch++))
	function rememberedView() {
		void preferredViewEpoch
		return projectViewPreference(session, project)
	}
	let view = $derived(
		route.view
			? project?.views?.find((v) => v.id === route.view)
			: ((route.name === 'project' ? rememberedView() : undefined) ??
					defaultView(project, session.user.settings)),
	)
	// A canonical URL or a background refresh is not a new view selection.
	// Keep the current screen in place when another device switches view.
	let visited: URL | undefined
	let implicit: URL | undefined
	$effect(() => {
		if (
			route.name !== 'project' ||
			!project?.id ||
			project.id < 1 ||
			!view?.id ||
			masked ||
			session.guest ||
			session.signal.aborted ||
			projects.isPending ||
			projects.isError
		)
			return
		const url = nav.url
		if (visited === url) return
		visited = url
		if (route.view === null) {
			const { search, hash } = url
			nav.go('/projects/' + project.id + '/' + view.id + search + hash, true)
			implicit = nav.url
		} else if (routeTask === null && url !== implicit) {
			rememberProjectView(session, project, view.id)
		}
	})
	// Use a single keyed observer from the first confirmed page through
	// the full catalog. Discard its hint on success or error, so a later
	// permission change can never revive the original project snapshot.
	let target = $derived(
		route.name !== 'project'
			? undefined
			: project && view
				? { project, view }
				: projects.isPending &&
					  opening &&
					  route.project === opening.project.id &&
					  route.view === opening.view.id
					? opening
					: undefined,
	)
	$effect(() => {
		if (!projects.isPending && opening) opening = undefined
	})
	let recoveringView = $state(false)
	$effect(() => {
		const { name, project: id, view: removed } = route
		if (name !== 'project' || !id || !removed || !viewWasRemovedByRestore(session, id, removed)) return
		let current = true
		recoveringView = true
		const refreshed = untrack(() => projects.refetch({ cancelRefetch: false }))
		void refreshed.then((result) => {
			if (!current || session.signal.aborted) return
			const project = result.isSuccess ? result.data.find((item) => item.id === id) : undefined
			if (
				project &&
				!project.views?.some((choice) => choice.id === removed) &&
				defaultView(project, session.user.settings)
			)
				nav.go(projectURL(project, session.user.settings), true)
			recoveringView = false
		})
		return () => {
			current = false
			recoveringView = false
		}
	})
	let zh = $derived(lang === 'zh-CN')
	let online = $derived(session.site.online)
	const cloud = untrack(() => syncStatus(session))
	let expanded = $state(untrack(() => {
		const value = cloudValue(session, 'rail.expanded')
		return typeof value === 'boolean' ? value : readPreference('rail', ['open', 'closed'], 'closed') === 'open'
	}))
	onMount(() => watchCloud(session, 'rail.expanded', (value) => {
		if (typeof value === 'boolean') expanded = value
	}))
	let masked = $state(false)
	let notificationsOpen = $state(false)
	let handledInboxRequests = 0
	$effect(() => {
		const requested = session.deviceInboxRequests
		if (masked) notificationsOpen = false
		if (requested <= handledInboxRequests) return
		handledInboxRequests = requested
		if (!masked && !session.guest && !session.signal.aborted) notificationsOpen = true
	})
	let railWidth = $state(245)
	let deletionDeadline = $derived(
		!masked && !session.guest && scheduled(session.user.deletion_scheduled_at)
			? formatDate(session.user.deletion_scheduled_at, lang, zoneFor(session.user.settings?.timezone), true)
			: '',
	)
	let scheduledDeletion = $derived(Boolean(deletionDeadline))
	let deletionHint = $derived(
		zh
			? `账号待注销，计划于 ${deletionDeadline} 执行。查看或撤销申请。`
			: `Account deletion pending. Scheduled for ${deletionDeadline}. Review or cancel.`,
	)
	const meter = untrack(() => monitor(session, () => !masked && online))
	$effect(() => {
		if (masked) meter.close()
	})
	let dockHost = $state<HTMLDivElement>()
	let voiceControl = $state<ReturnType<typeof Control>>()
	const trail = new VoiceTrail()
	let menu = $state<HTMLDialogElement>(),
		account = $state<HTMLDialogElement>()
	let desktopMenuButton = $state<HTMLButtonElement>()
	// Reuse only the phone's static links after the first visit. The project
	// tree, private filters and ticking badges still live only in an open rail.
	// Never keep a duplicate phone rail when switching to the desktop layout.
	const mobile = new MediaQuery('max-width: 840px')
	const silhouette = $derived(!session.guest && !mobile.current && !masked ? silhouetteFor(route.name) : undefined)
	const phone = new MediaQuery('max-width: 767px')
	let showLinks = $state(false)
	let usedPhoneMenu = $state(false)
	let showOptions = $state(false)
	let conversationMenuPath: string | undefined
	function openMenu() {
		routeGate?.cancel()
		if (!menu?.isConnected || menu.open) return
		conversationMenuPath = route.name === 'ai' ? nav.url.href : undefined
		flushSync(() => {
			usedPhoneMenu = true
			showLinks = true
		})
		menu.showModal()
	}
	$effect(() => {
		const drawer = menu
		if (mobile.current || !drawer?.open) return
		const focused = drawer.contains(document.activeElement)
		drawer.close()
		if (focused && !document.querySelector('dialog[open]')) desktopMenuButton?.focus({ preventScroll: true })
	})
	$effect(() => {
		const path = nav.url.href
		untrack(() => {
			if (conversationMenuPath && path !== conversationMenuPath) menu?.close()
		})
	})
	let deviceSupported = $state(false),
		deviceFailed = $state(false)
	onMount(() => {
		if (session.deviceSid)
			void getNativeAndroidClientInfo().then((info) => {
				if (!session.signal.aborted) deviceSupported = !!info?.capabilities.clientSettings
			})
	})
	async function openDevice() {
		deviceFailed = false
		try {
			await openNativeAndroidClientSettings()
			account?.close()
		} catch {
			deviceFailed = true
		}
	}
	let clearTask = $state(false),
		taskCount = $state(0)
	let draftCount = $state(0),
		clearDrafts = $state(false)
	function showAccount() {
		routeGate?.cancel()
		draftCount = countDeviceDrafts(session.user.id!)
		taskCount = localTaskDrafts(session.user.id)
		clearTask = false
		clearDrafts = false
		flushSync(() => (showOptions = true))
		account?.showModal()
	}
	let busy = $state(false),
		problem = $state(false)
	let home = $derived(route.name === 'home')
	let name = $derived(masked ? '•••' : session.user.name || session.user.username || '')
	let themes = $derived([
		['auto', localize('user.settings.appearance.colorScheme.system', zh ? '跟随系统' : 'System')],
		[
			'light',
			localize('user.settings.appearance.colorScheme.light', zh ? '月之亮面' : 'Light Side of the Moon'),
		],
		[
			'dark',
			localize('user.settings.appearance.colorScheme.dark', zh ? '月之暗面' : 'Dark Side of the Moon'),
		],
		['stars', localize('user.settings.appearance.colorScheme.starlight', zh ? '星辰' : 'Starlight')],
	] as const)
	let labels = $derived({
		home: localize('navigation.overview', zh ? '工作台' : 'Workspace'),
		history: zh ? '项目时间线' : 'Project timeline',
		upcoming: localize('navigation.upcoming', zh ? '近期' : 'Upcoming'),
		settings: localize('navigation.settings', zh ? '个人设置' : 'Account settings'),
		showcase: zh ? '公开主页' : 'Public profile',
		storage: zh ? '存储空间' : 'Storage',
		aiSettings: zh ? '模型与共享' : 'Models & sharing',
		compass: zh ? '星图' : 'Compass',
		notes: zh ? '笔记' : 'Notes',
		wellness: zh ? '休养生息' : 'Wellness',
		filters: localize('filters.title', zh ? '我的筛选' : 'Filters'),
		automations: zh ? '自动化' : 'Automations',
		calendar: zh ? '日历' : 'Calendar',
		drive: zh ? '我的网盘' : 'Drive',
		tags: localize('quickActions.labels', zh ? '标签' : 'Labels'),
		teams: localize('quickActions.teams', zh ? '团队' : 'Teams'),

		library: localize('quickActions.projects', zh ? '项目' : 'Projects'),
		account: zh ? '账户与显示' : 'Account and display',
		close: localize('misc.close', zh ? '关闭' : 'Close'),
	})

	// A newly shared task may already be readable while the signed-in project
	// index is still fresh in the cache. Reconcile only that mismatch, once
	// per navigation. Never infer a grant from the task or a cached failure.
	let checkedCatalog = $state.raw<URL>()
	let taskProject = $derived(
		route.name === 'task' && !direct.isError && direct.data?.id === routeTask
			? direct.data?.project_id
			: undefined,
	)
	let taskDestination = $derived(taskProject ? records.find((p) => p.id === taskProject) : undefined)
	let needsCatalog = $derived(
		!!taskProject && taskProject > 0 && !taskDestination && !session.guest && checkedCatalog !== nav.url,
	)
	$effect(() => {
		if (!taskProject || !projects.data || direct.isFetching || projects.isError || session.signal.aborted)
			return
		if (taskDestination) {
			const target = /^#(?:comment|file)-[1-9]\d*$/.test(nav.url.hash) ? nav.url.hash : ''
			nav.go(projectURL(taskDestination, session.user.settings) + '?task=' + routeTask + target, true)
		} else if (needsCatalog && !projects.isFetching) {
			checkedCatalog = nav.url
			untrack(() => void projects.refetch({ cancelRefetch: false }))
		}
	})
	$effect(() => {
		if (route.name !== 'project' && (route.name !== 'filters' || !route.project)) masked = false
		else if (project && view && !masked && !session.guest) rememberProject(session.user, project)
		document.title = masked
			? 'Astering'
			: (project?.title ||
					(route.name === 'missing' && (zh ? '找不到这个页面' : 'Page not found')) ||
					(route.name === 'filters' && labels.filters) ||
					(route.name === 'teams' && labels.teams) ||
					(route.name === 'labels' && labels.tags) ||
					(route.name === 'upcoming' && labels.upcoming) ||
					(route.name === 'aiSettings' && labels.aiSettings) ||
					(route.name === 'management' && (zh ? '管理与安全' : 'Management')) ||
					(route.name === 'about' && localize('about.title', zh ? '关于' : 'About')) ||
					(route.name === 'settings' && labels.settings) ||
					(route.name === 'showcase' && labels.showcase) ||
					(route.name === 'notifications' &&
						localize('notification.title', zh ? '通知中心' : 'Notifications')) ||
					(route.name === 'feeds' && (zh ? '通知订阅' : 'Notification feed')) ||
					(route.name === 'push' && (zh ? '手机推送' : 'Mobile push')) ||
					(route.name === 'bots' && (zh ? '机器人账户' : 'Bot accounts')) ||
					(route.name === 'webhooks' && (zh ? '个人 Webhook' : 'Personal webhooks')) ||
					(route.name === 'projectHooks' && (zh ? '项目 Webhook' : 'Project webhooks')) ||
					(route.name === 'mcpKeys' && (zh ? 'MCP 接入' : 'MCP access')) ||
					(route.name === 'export' && (zh ? '导出个人数据' : 'Export personal data')) ||
					(route.name === 'exportDownload' && (zh ? '下载数据包' : 'Download archive')) ||
					(route.name === 'migrate' && (zh ? '导入数据' : 'Import data')) ||
					(route.name === 'apiKeys' && (zh ? 'API 令牌' : 'API tokens')) ||
					(route.name === 'caldav' && 'CalDAV') ||
					(route.name === 'storage' && labels.storage) ||
					(route.name === 'notes' && labels.notes) ||
					(route.name === 'wellness' && labels.wellness) ||
					(route.name === 'compass' && labels.compass) ||
					(route.name === 'automations' && labels.automations) ||
					(route.name === 'timeTracking' && (zh ? '工时追踪' : 'Time tracking')) ||
					(route.name === 'calendar' && labels.calendar) ||
					(route.name === 'drive' && labels.drive) ||
					(route.name === 'ai'
						? zh
							? '阿罗娜'
							: 'Arona'
						: route.name === 'history'
							? labels.history
							: home
								? labels.home
								: labels.library)) + ' · Astering'
	})

	let routeGate = $state<ReturnType<typeof PageOpening>>()
	const island = provideIsland({
		get nav() { return nav },
		get zh() { return zh },
		get account() { return session.signal },
		get enabled() { return !masked && !session.guest },
		trail,
		beforeMove: () => routeGate?.cancel(),
		arrived: focusPage,
	})
	$effect(() => {
		const owner = session
		if (!owner.guest && hasChatDrafts(owner)) return nav.guardReload(() => !hasChatDrafts(owner))
	})
	let main: HTMLElement
	function focusPage() {
		void tick().then(() => {
			// A slow module may land after the user has moved to another control.
			if (!main?.isConnected || document.querySelector('dialog[open]')) return
			const active = document.activeElement
			if (
				!active ||
				active === document.body ||
				active.matches(
					'[data-open-navigation], [data-navigation-state] *, [data-navigation-island] *, .side *',
				)
			)
				main.focus({ preventScroll: true })
		})
	}
	function go(e: MouseEvent, url: string) {
		if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey || e.button !== 0 || e.defaultPrevented) return
		e.preventDefault()
		const arrived = menu?.open ? focusPage : undefined
		menu?.close()
		if (routeGate && isPage(url) && !session.guest && !masked) {
			const link = e.currentTarget as HTMLAnchorElement
			const label = url === '/' ? labels.home : link.title || link.textContent?.trim() || 'Astering'
			routeGate.open(url, label, arrived)
		} else {
			routeGate?.cancel()
			const from = nav.url
			nav.go(url)
			if (nav.url !== from) arrived?.()
		}
	}
	const logout = new Cooldown()
	async function leave(remember: boolean, all = false) {
		if (busy) return
		if ((remember || all) && !credentials.ready()) return
		if (!remember && !logout.ready()) return
		if (!nav.mayLeave()) return
		busy = true
		problem = false
		try {
			let partial = false
			if (remember) await session.remember()
			else {
				if (all) {
					const result = await session.logoutBrowser()
					partial = result.partial
					if (partial) credentials.capture(result.error)
				} else await session.logout()
				if (clearDrafts) clearDeviceDrafts(session.user.id!)
				if (clearTask && !clearTaskDrafts(session.user.id))
					window.alert(
						zh
							? '浏览器未允许清理本机任务草稿，请检查站点存储。'
							: 'The browser could not clear task drafts. Check site storage.',
					)
			}
			exit(partial ? 'partial' : undefined)
		} catch (e) {
			problem = !(remember ? credentials : logout).capture(e)
		} finally {
			busy = false
		}
	}
	type Popup = 'search' | 'guide' | 'dial'
	let popup = $state<Popup>()
	let visits = $state.raw<Station[]>([])
	let dial = $state<HTMLDialogElement>()
	$effect(() => {
		const enabled = !session.guest && defaultsFor(session.user.settings).recent
		const here = masked ? undefined : locationOf(route.name)
		visits = recordVisit(
			untrack(() => visits),
			here,
			enabled,
		)
	})
	function showDial(node: HTMLDialogElement) {
		node.showModal()
		return () => node.close()
	}
	function enterStation(path: string, label: string) {
		const owner = session
		const origin = nav.url
		menu?.close()
		closePopup()
		void tick().then(() => {
			if (owner.signal.aborted || nav.url !== origin || masked || popup) return
			if (routeGate && isPage(path)) {
				routeGate.open(path, label, focusPage)
			} else {
				nav.go(path)
				if (nav.url !== origin) focusPage()
			}
		})
	}
	const guideKey = untrack(() => progressKey(location.origin + '/api/v2', session.user.id!))
	let welcome = $state(untrack(() => !session.guest && !loadProgress(guideKey, session).welcomed))
	onMount(() => watchCloud(session, 'guide.progress', () => {
		if (loadProgress(guideKey, session).welcomed) welcome = false
	}))
	function hideWelcome() {
		welcome = false
		saveProgress(guideKey, loadProgress(guideKey, session).completed, session)
	}
	let opener: HTMLElement | undefined
	function closePopup() {
		const last = opener
		const wasGuide = popup === 'guide'
		const wasDial = popup === 'dial'
		if (wasDial) dial?.close()
		opener = undefined
		popup = undefined
		void tick().then(() => {
			if (popup) return
			if (menu?.open && last?.isConnected && menu.contains(last)) {
				last.focus({ preventScroll: true })
				return
			}
			if (document.querySelector('dialog[open]')) return
			if (last?.isConnected && last.getClientRects().length && !last.closest('dialog:not([open])')) {
				if (document.activeElement === document.body || wasGuide || wasDial)
					last.focus({ preventScroll: true })
				return
			}
			// The welcome prompt can disappear. A cached phone shortcut stays
			// connected inside a closed drawer but cannot receive focus there.
			if (wasGuide || wasDial || last) {
				const trigger = wasGuide ? 'guide' : wasDial ? 'dial' : 'search'
				const choices = document.querySelectorAll<HTMLElement>(
					'[data-global-' + trigger + '], [data-open-navigation]',
				)
				const fallback = Array.from(choices).find((el) => el.getClientRects().length)
				fallback?.focus({ preventScroll: true })
			}
		})
	}
	function launch(which: Popup, source?: EventTarget | null) {
		routeGate?.cancel()
		if (masked || session.guest) return
		if (!popup) {
			const control = source ?? document.activeElement
			opener = control instanceof HTMLElement && control !== document.body ? control : undefined
		}
		if (popup === 'dial') dial?.close()
		const nestedSearch =
			which === 'search' &&
			route.name === 'ai' &&
			menu?.open &&
			source instanceof HTMLElement &&
			menu.contains(source)
		if (!nestedSearch) menu?.close()
		account?.close()
		if (which === 'guide') hideWelcome()
		popup = which
	}
	let navigationKey: { url: URL; until: number; dialog?: HTMLDialogElement } | undefined
	function clearNavigationKey() {
		navigationKey = undefined
	}
	function canUseShortcut(event: KeyboardEvent) {
		if (
			masked ||
			session.guest ||
			session.signal.aborted ||
			popup ||
			event.defaultPrevented ||
			event.repeat ||
			event.isComposing ||
			event.keyCode === 229 ||
			event.altKey
		)
			return false
		const active = event.target
		return !(
			active instanceof HTMLElement &&
			(active.isContentEditable || active.closest('textarea,input,select,[role=textbox],[role=combobox]'))
		)
	}
	function navigateByKey(event: KeyboardEvent) {
		if (event.repeat) return
		const starts = event.code === navigationPrefix
		const pending = navigationKey
		clearNavigationKey()
		if (
			(!starts && !pending) ||
			!event.isTrusted ||
			!canUseShortcut(event) ||
			event.ctrlKey ||
			event.metaKey ||
			event.shiftKey
		)
			return
		const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]')
		const dialog = dialogs[0]
		// A task drawer is also a navigable page. Nested confirmations and other dialogs own their keys.
		if (
			dialog &&
			(dialogs.length !== 1 ||
				!dialog.classList.contains('detail') ||
				!(event.target instanceof Node && dialog.contains(event.target)))
		)
			return
		if (starts) {
			event.preventDefault()
			navigationKey = { url: nav.url, until: event.timeStamp + 1500, dialog }
			return
		}
		if (
			pending?.url !== nav.url ||
			pending.dialog !== dialog ||
			event.timeStamp > pending.until ||
			!Object.hasOwn(navigationKeys, event.code)
		)
			return
		event.preventDefault()
		// Capture a recognized second stroke before it can activate an individual task shortcut.
		event.stopPropagation()
		const destination = navigationKeys[event.code as keyof typeof navigationKeys]
		routeGate?.cancel()
		const from = nav.url
		nav.go(destination.path)
		if (nav.url !== from) focusPage()
	}
	function keydown(event: KeyboardEvent) {
		if (!canUseShortcut(event) || document.querySelector('dialog[open]')) return
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
			event.preventDefault()
			launch('search')
		} else if (
			!mobile.current &&
			!event.shiftKey &&
			(event.ctrlKey || event.metaKey) &&
			event.key.toLowerCase() === 'e'
		) {
			event.preventDefault()
			toggle()
		} else if (event.key === '?' && !event.metaKey && !event.ctrlKey) {
			event.preventDefault()
			launch('guide')
		}
	}
	function toggle() {
		expanded = !expanded
		saveCloud(session, 'rail.expanded', expanded)
	}
</script>

{#if $cloud.pending && ($cloud.phase === 'error' || $cloud.phase === 'offline') && !masked}
	<div class="sync-retry" role="status">
		{#if $cloud.phase === 'offline'}
			{localize('preferenceSync.pendingHere', zh ? '偏好暂存于当前页面，联网后同步。' : 'Preferences are pending in this tab until you reconnect.')}
		{:else}
			{localize('preferenceSync.uncertain', zh ? '偏好同步未确认' : 'Preferences not confirmed')}
			<button class="action" onclick={() => refreshCloud(session, true)}>
				{localize('preferenceSync.retry', zh ? '重试同步' : 'Retry sync')}
			</button>
		{/if}
	</div>
{/if}

<svelte:window
	onkeydowncapture={navigateByKey}
	onkeydown={keydown}
	onblur={clearNavigationKey}
	onpointerdown={clearNavigationKey}
	onfocusin={clearNavigationKey}
	oncompositionstart={clearNavigationKey}
/>
{#snippet notificationBell()}
	<Bell {lang} {session} {online} open={notificationsOpen} onOpen={() => (notificationsOpen = true)} />
{/snippet}
{#snippet globalTools()}
	{#if !session.guest && !masked}
		<button
			class="action find"
			data-global-search
			aria-label={zh ? '搜索与快速操作' : 'Search and actions'}
			aria-keyshortcuts="Control+k Meta+k"
			onclick={(e) => launch('search', e.currentTarget)}
		>
			<Search size={16} />{localize('navigation.search', zh ? '搜索' : 'Search')}<kbd>Ctrl K</kbd>
		</button>
		<button
			class="icon-key"
			data-global-dial
			aria-haspopup="dialog"
			aria-label={zh ? '工作区转盘' : 'Workspace dial'}
			title={zh ? '工作区转盘' : 'Workspace dial'}
			onclick={(e) => launch('dial', e.currentTarget)}
		>
			<svg
				width="20"
				height="20"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.8"
				aria-hidden="true"
			>
				<circle cx="12" cy="12" r="9.5" />
				<path d="M12 2.5v3M2.5 12h3M12 18.5v3M18.5 12h3" />
				<path fill="currentColor" d="m15.7 8.3-2.6 4.8-4.8 2.6 2.6-4.8Z" />
			</svg>
		</button>
		<button
			class="icon-key"
			data-global-guide
			title={zh ? '使用指南' : 'Guides'}
			aria-label={zh ? '使用指南' : 'Guides'}
			onclick={(e) => launch('guide', e.currentTarget)}
		>
			<CircleHelp size={18} />
		</button>
	{/if}
{/snippet}
{#snippet links(full: boolean, activeRail: boolean)}
	<a
		class={{ current: home }}
		aria-current={home ? 'page' : undefined}
		href="/"
		onclick={(e) => go(e, '/')}
		title={labels.home}
	>
		<LayoutDashboard size={20} />{full || zh ? labels.home : 'Home'}
	</a>
	<a
		class={{
			current:
				!favorites &&
				[
					'projects',
					'project',
					'task',
					'versions',
					'share',
					'layouts',
					'background',
					'projectHooks',
				].includes(route.name),
		}}
		aria-current={route.name === 'projects' ? 'page' : undefined}
		href="/projects"
		onclick={(e) => go(e, '/projects')}
		title={labels.library}
	>
		<FolderKanban size={20} />{labels.library}
	</a>
	{#if !session.guest}
		<a
			class={{ current: favorites }}
			aria-current={favorites ? 'page' : undefined}
			href="/projects/-1"
			onclick={(e) => go(e, '/projects/-1')}
			title={zh ? '收藏任务' : 'Favorite tasks'}
		>
			<Star size={20} fill={favorites ? 'currentColor' : 'none'} />{zh ? '收藏任务' : 'Starred'}
		</a>
	{/if}
	<a
		class={{ current: route.name === 'filters' }}
		aria-current={route.name === 'filters' ? 'page' : undefined}
		href="/filters"
		onclick={(e) => go(e, '/filters')}
		title={labels.filters}
	>
		<ListFilter size={20} />{labels.filters}
	</a>
	<a
		class={{ current: route.name === 'upcoming' }}
		href="/tasks/by/upcoming"
		aria-current={route.name === 'upcoming' ? 'page' : undefined}
		onclick={(e) => go(e, '/tasks/by/upcoming')}
		title={labels.upcoming}
	>
		<Clock3 size={20} />{labels.upcoming}
	</a>
	<a
		class={{ current: route.name === 'calendar' }}
		href="/calendar"
		aria-current={route.name === 'calendar' ? 'page' : undefined}
		onclick={(e) => go(e, '/calendar')}
		title={labels.calendar}
	>
		<CalendarDays size={20} />{labels.calendar}
	</a>
	{#if activeRail && tracker.enabled()}
		<a
			class={{ current: route.name === 'timeTracking' }}
			href="/time-tracking"
			aria-current={route.name === 'timeTracking' ? 'page' : undefined}
			onclick={(e) => go(e, '/time-tracking')}
			title={localize('timeTracking.title', zh ? '工时追踪' : 'Time tracking')}
			aria-label={localize('timeTracking.title', zh ? '工时追踪' : 'Time tracking')}
		>
			{#await openView('time/Badge', () => import('../time/Badge.svelte'))}
				<Clock3 size={20} />{localize('timeTracking.title', zh ? '工时追踪' : 'Time tracking')}
			{:then part}<part.default {session} {zh} />
			{:catch}<Clock3 size={20} />{localize('timeTracking.title', zh ? '工时追踪' : 'Time tracking')}{/await}
		</a>
	{/if}
	<a
		class={{ current: route.name === 'notes' }}
		href="/notes"
		aria-current={route.name === 'notes' ? 'page' : undefined}
		onclick={(e) => go(e, '/notes')}
		title={labels.notes}
	>
		<NotebookPen size={20} />{labels.notes}
	</a>
	{#if !session.guest}
		<a
			class={{ current: route.name === 'wellness' }}
			href="/wellness"
			aria-current={route.name === 'wellness' ? 'page' : undefined}
			onclick={(e) => go(e, '/wellness')}
			title={labels.wellness}
		>
			<Sprout size={20} />{labels.wellness}
		</a>
	{/if}
	<a
		class={{ current: route.name === 'compass' }}
		href="/compass"
		aria-current={route.name === 'compass' ? 'page' : undefined}
		onclick={(e) => go(e, '/compass')}
		title={labels.compass}
	>
		<Orbit size={20} />{labels.compass}
	</a>
	<a
		class={{ current: route.name === 'history' }}
		href="/projects/history"
		aria-current={route.name === 'history' ? 'page' : undefined}
		onclick={(e) => go(e, '/projects/history')}
		title={labels.history}
	>
		<History size={20} />{full ? labels.history : zh ? '时间线' : 'History'}
	</a>
	<a
		class={{ current: route.name === 'ai' }}
		href="/ai"
		aria-current={route.name === 'ai' ? 'page' : undefined}
		onclick={(e) => go(e, '/ai')}
		title={zh ? '阿罗娜' : 'Arona'}
	>
		<img class="arona-nav-portrait" src={aronaPortrait} alt="" width="20" height="20" />{zh
			? '阿罗娜'
			: 'Arona'}
	</a>
	<a
		class={{ current: route.name === 'automations' }}
		href="/automations"
		aria-current={route.name === 'automations' ? 'page' : undefined}
		onclick={(e) => go(e, '/automations')}
		title={labels.automations}
	>
		<Workflow size={20} />{labels.automations}
	</a>
	<a
		class={{ current: route.name === 'labels' }}
		href="/labels"
		aria-current={route.name === 'labels' ? 'page' : undefined}
		onclick={(e) => go(e, '/labels')}
		title={labels.tags}
	>
		<Tags size={20} />{labels.tags}
	</a>
	<a
		class={{ current: route.name === 'drive' }}
		href="/drive"
		aria-current={route.name === 'drive' ? 'page' : undefined}
		onclick={(e) => go(e, '/drive')}
		title={labels.drive}
	>
		<HardDrive size={20} />{full ? labels.drive : zh ? '网盘' : labels.drive}
	</a>
	<a
		class={{ current: route.name === 'teams' }}
		href="/teams"
		aria-current={route.name === 'teams' ? 'page' : undefined}
		onclick={(e) => go(e, '/teams')}
		title={labels.teams}
	>
		<UsersRound size={20} />{labels.teams}
	</a>
	{#if activeRail && !masked && !session.guest}<Gauge {meter} {lang} mode={full ? 'full' : 'short'} />{/if}
	{#if activeRail && full && !masked}
		{#if projects.isError}
			<div class="rail-error" role="status" data-rail-error>
				{zh ? '暂时无法加载项目。' : 'Your projects couldn’t be loaded.'}
				<button
					class="action"
					disabled={projects.isFetching}
					onclick={() => projects.refetch({ cancelRefetch: false })}
				>
					{projects.isFetching
						? zh
							? '加载中…'
							: 'Loading…'
						: localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			</div>
		{:else}
			{#if !session.guest}
				<FilterRail
					{zh}
					projects={projects.data ?? []}
					current={route.name === 'filters' ? route.project : null}
					{session}
					{go}
				/>
			{/if}
			<RailProjects {zh} projects={active} current={project?.id} {session} {go} />
		{/if}
	{/if}
{/snippet}
<a
	class="action solid skip-main"
	href="#main-content"
	onclick={(event) => {
		event.preventDefault()
		main?.focus()
	}}
>
	{zh ? '跳到主要内容' : 'Skip to main content'}
</a>
<header class={['mast', { projectTools: !!project && !masked, conversation: route.name === 'ai' }]}>
	<button
		class="icon-key desktop"
		bind:this={desktopMenuButton}
		aria-expanded={expanded}
		aria-controls="rail"
		aria-keyshortcuts="Control+e Meta+e"
		title={zh ? '切换侧栏 · Ctrl E' : 'Toggle sidebar · Ctrl E'}
		aria-label={zh ? '切换侧栏' : 'Toggle sidebar'}
		onclick={toggle}
	>
		<PanelLeft size={18} />
	</button>
	<button
		class="icon-key mobile"
		data-open-navigation
		aria-haspopup="dialog"
		aria-controls="mobile-menu"
		aria-expanded={showLinks}
		aria-label={zh ? '打开导航' : 'Open navigation'}
		onclick={openMenu}
	>
		<Menu size={21} />
	</button>
	<a aria-label="Astering" href="/" onclick={(e) => go(e, '/')}><Brand /></a>
	<span class="tagline">{@render tagline()}</span>
	<span class="grow"></span>
	{#if !mobile.current}<div class="desktop shortcuts-primary">{@render globalTools()}</div>{/if}
	{#if project && !masked}
		{#key project.id}
			<ProjectMenu {nav} {lang} {project} {session} />
		{/key}
		{#key project.id}
			{#await openView('workspace/Announcement', () => import('../workspace/Announcement.svelte')) then page}
				{#if !projects.isError}<page.default
						{lang}
						{session}
						{project}
						emptyOnly={route.name === 'project'}
					/>{/if}
			{/await}
		{/key}
	{/if}
	{#if !online}<span role="status" class="offline" title={zh ? '离线' : 'Offline'}>
			<WifiOff size={16} /><span>{zh ? '离线' : 'Offline'}</span>
		</span>{/if}
	{#if !session.guest && !masked && !(route.name === 'ai' && showLinks)}
		{@render notificationBell()}
	{/if}
	<Control bind:this={voiceControl} {session} {lang} {nav} {trail} shortcut={!masked && !session.guest} />
	{#if !masked && !session.guest && route.name !== 'ai'}
		<div class="board-companion" bind:this={dockHost}></div>
	{/if}
	<button
		class="action identity"
		aria-label={scheduledDeletion ? labels.account + ' · ' + deletionHint : labels.account}
		title={scheduledDeletion ? deletionHint : undefined}
		onclick={showAccount}
	>
		<span class={['avatar', { warning: scheduledDeletion }]} aria-hidden="true">
			{#if scheduledDeletion}!{:else if masked || session.guest}{name.slice(0, 1).toUpperCase()}{:else}
				<AccountAvatar {session} initial={name.slice(0, 1).toUpperCase()} />
			{/if}
		</span><span class="unique">
			{scheduledDeletion ? (zh ? '待注销' : 'Deletion pending') : name}
		</span><ChevronDown size={14} />
	</button>
</header>
{#if !masked && !session.guest}
	<PageOpening bind:this={routeGate} {nav} {zh} {session} />
{/if}
<Release {nav} {zh} enabled={online && !session.guest && !masked}>
	{#if home && phone.current && !session.deviceSid}<AddHome {zh} />{/if}
</Release>
{#if meter.detailed}
	{#await openView('instruments/Status', () => import('../instruments/Status.svelte'))}
		<div role="status">{zh ? '正在打开负载详情…' : 'Opening server metrics…'}</div>
	{:then module}
		<module.default {meter} {lang} timezone={session.user.settings?.timezone} />
	{:catch}
		<button class="action" onclick={meter.close}>{zh ? '加载失败，关闭' : 'Could not load. Close'}</button>
	{/await}
{/if}
<div class="below">
	<nav
		id="rail"
		class={{ expanded }}
		style:width={expanded && !mobile.current ? railWidth + 'px' : undefined}
		aria-label={zh ? '主导航' : 'Main navigation'}
	>
		{#if !mobile.current}{@render links(expanded, true)}{/if}
	</nav>
	{#if !session.guest}
		<RailSize {session} {zh} visible={expanded && !mobile.current && !masked} bind:width={railWidth} />
	{/if}
	<main id="main-content" tabindex="-1" class={{ illustrated: !!silhouette }} bind:this={main}>
		{#if !island.inDrawer}<NavigationIsland {island} />{/if}
		{#if silhouette}
			{#key silhouette}<PageSilhouette scene={silhouette} />{/key}
		{/if}
		{#if route.name === 'missing' && !session.guest}
			{#await openView('shell/NotFound', () => import('./NotFound.svelte'))}
				<div role="status" class="stage">{zh ? '找不到这个页面' : 'Page not found'}</div>
			{:then page}
				<page.default {zh} {go} search={(e) => launch('search', e.currentTarget)} />
			{:catch}
				<div class="stage">
					<p>{zh ? '找不到这个页面' : 'Page not found'}</p>
					<a class="action solid" href="/" onclick={(e) => go(e, '/')}>{labels.home}</a>
				</div>
			{/await}
		{:else if route.name === 'ai'}
			{#await pages['/ai']()}
				<div role="status" class="stage">{zh ? '正在打开阿罗娜…' : 'Opening Arona…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} {openMenu} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'notes'}
			{#await pages['/notes']()}
				<div role="status" class="stage">{zh ? '正在打开笔记…' : 'Opening notes…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if !session.guest && route.name === 'wellness'}
			{#await pages['/wellness']()}
				<div role="status" class="stage">{zh ? '正在打开休养生息…' : 'Opening wellness…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'compass'}
			{#await pages['/compass']()}
				<div role="status" class="stage">{zh ? '正在打开星图…' : 'Opening Compass…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if !session.guest && (route.name === 'notifications' || route.name === 'feeds' || route.name === 'push')}
			{#await route.name === 'notifications' ? openView('notifications/Inbox', () => import('../notifications/Inbox.svelte')) : route.name === 'feeds' ? openView('notifications/Feeds', () => import('../notifications/Feeds.svelte')) : openView('notifications/Push', () => import('../notifications/Push.svelte'))}
				<div role="status" class="stage">{zh ? '正在打开通知…' : 'Opening notifications…'}</div>
			{:then part}<part.default {session} {lang} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if !session.guest && route.name === 'bots'}
			{#await openView('integrations/Bots', () => import('../integrations/Bots.svelte'))}
				<div class="stage" role="status">{zh ? '正在打开机器人设置…' : 'Opening bots…'}</div>
			{:then part}<part.default {session} {lang} {nav} />{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if !session.guest && route.name === 'webhooks'}
			{#await openView('integrations/Webhooks', () => import('../integrations/Webhooks.svelte'))}
				<div class="stage" role="status">{zh ? '正在读取订阅…' : 'Opening webhooks…'}</div>
			{:then part}<part.default {session} {lang} {nav} />{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if !session.guest && (route.name === 'export' || route.name === 'exportDownload')}
			{#await openView('transfer/Export', () => import('../transfer/Export.svelte'))}
				<div role="status" class="stage">{zh ? '正在读取导出信息…' : 'Loading export details…'}</div>
			{:then part}<part.default {session} {lang} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if !session.guest && route.name === 'migrate'}
			{#key nav.url.pathname}
				{#await openView('transfer/Migrate', () => import('../transfer/Migrate.svelte'))}
					<div role="status" class="stage">{zh ? '正在读取导入方式…' : 'Loading import options…'}</div>
				{:then part}<part.default {session} {lang} {nav} />
				{:catch}<ModuleIssue {zh} {nav} />{/await}
			{/key}
		{:else if !session.guest && (route.name === 'mcpKeys' || route.name === 'apiKeys' || route.name === 'caldav')}
			{#key route.name}
				{#await openView('settings/tokens/Keys', () => import('../settings/tokens/Keys.svelte'))}
					<div role="status" class="stage">{zh ? '正在打开令牌设置…' : 'Opening tokens…'}</div>
				{:then part}<part.default
						{session}
						{lang}
						{nav}
						dav={route.name === 'caldav'}
						mcp={route.name === 'mcpKeys'}
					/>
				{:catch}<ModuleIssue {zh} {nav} />{/await}
			{/key}
		{:else if route.name === 'teams'}
			{#await pages['/teams']()}
				<div role="status" class="stage">{zh ? '正在读取团队…' : 'Opening teams…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'storage'}
			{#await openView('storage/Storage', () => import('../storage/Storage.svelte'))}
				<div role="status" class="stage">{zh ? '正在读取存储空间…' : 'Opening storage…'}</div>
			{:then page}<page.default {lang} {session} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'aiSettings'}
			{#await openView('conversations/Settings', () => import('../conversations/Settings.svelte'))}
				<div role="status" class="stage">{zh ? '正在打开模型与共享…' : 'Opening models and sharing…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} onvoicesettings={() => voiceControl?.openSettings()} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'labels'}
			{#await pages['/labels']()}<div role="status" class="stage">
					{zh ? '正在打开标签…' : 'Opening labels…'}
				</div>
			{:then page}<page.default {session} {lang} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'drive'}
			{#await pages['/drive']()}<div role="status" class="stage">
					{zh ? '正在打开网盘…' : 'Opening drive…'}
				</div>
			{:then page}<page.default {session} {lang} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'about'}
			{#await openView('shell/About', () => import('./About.svelte'))}
				<div role="status" class="stage">{zh ? '正在打开关于页…' : 'Opening About…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'management' && !session.guest}
			{#await openView('management/Management', () => import('../management/Management.svelte'))}
				<div role="status" class="stage">{zh ? '正在读取账户权限…' : 'Checking account permissions…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} {exit} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if projects.isError && !(target?.view.view_kind === 'kanban' && retryableBoardRead(projects.error))}
			<Issue {lang} error={projects.error} retry={() => projects.refetch()} />
		{:else if home}
			<!-- Import only the requested workspace. Start its static assets in
			     parallel with the signed-in project list, never a private prefetch. -->
			{#await pages['/']()}
				<div class="stage" role="status">{zh ? '正在打开工作台…' : 'Opening workspace…'}</div>
			{:then page}
				{#if projects.isPending}
					<PendingRead
						{session}
						{zh}
						kind="catalog"
						retry={() => projects.refetch({ cancelRefetch: false })}
					/>
				{:else}
					<page.default
						welcome={welcome && !masked}
						guide={() => launch('guide')}
						{hideWelcome}
						{meter}
						{session}
						{lang}
						{nav}
						projects={active}
					/>
				{/if}
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'projects'}
			{#await pages['/projects']()}
				<div class="stage" role="status">{zh ? '正在打开项目目录…' : 'Opening projects…'}</div>
			{:then page}
				{#if projects.isPending}
					<PendingRead
						{session}
						{zh}
						kind="catalog"
						retry={() => projects.refetch({ cancelRefetch: false })}
					/>
				{:else}
					<page.default
						{session}
						{nav}
						{lang}
						projects={records}
						virtualProjects={session.guest || masked || projects.isError
							? []
							: (projects.data ?? []).filter((item) => (item.id ?? 0) < 0)}
					/>
				{/if}
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if favorites && !catalogFavorite && fallback.isError}
			<Issue {lang} error={fallback.error} retry={() => fallback.refetch()} />
		{:else if favorites && !catalogFavorite && fallback.isPending}
			<div class="stage" role="status">{zh ? '正在读取收藏任务…' : 'Opening favorite tasks…'}</div>
		{:else if recoveringView}
			<PendingRead {session} {zh} kind="catalog" retry={() => projects.refetch({ cancelRefetch: false })} />
		{:else if target}
			{#key target.project.id}
				<Place {session} project={target.project} masked={masked || projects.isPending}>
					{#if project && !masked && !projects.isError && !projects.isPending}
						{#await openView('workspace/Announcement', () => import('../workspace/Announcement.svelte')) then page}
							<page.default {lang} {session} {project} inline />
						{/await}
					{/if}
					{#key viewIdentity(target.project.id!, target.view)}
						<ProjectView
							project={target.project}
							view={target.view}
							scope={favoriteScope}
							{session}
							{lang}
							{nav}
							waiting={projects.isPending}
							catalogError={projects.error}
							bind:masked
						/>
					{/key}
				</Place>
			{/key}
		{:else if projects.isPending}
			<PendingRead {session} {zh} kind="catalog" retry={() => projects.refetch({ cancelRefetch: false })} />
		{:else if route.name === 'settings'}
			{#await openView('settings/Settings', () => import('../settings/Settings.svelte'))}
				<div role="status" class="stage">{zh ? '正在读取账户设置…' : 'Loading account settings…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} {language} {theme} {appearance} {exit} projects={active} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'showcase'}
			{#await openView('showcase/Showcase', () => import('../showcase/Showcase.svelte'))}
				<div role="status" class="stage">
					{zh ? '正在打开公开主页设置…' : 'Opening public profile settings…'}
				</div>
			{:then page}
				<page.default {session} {lang} {nav} projects={active} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'upcoming'}
			{#await pages['/tasks/by/upcoming']()}
				<div role="status" class="stage">{zh ? '正在打开近期任务…' : 'Opening upcoming tasks…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} projects={active} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'automations'}
			{#await pages['/automations']()}
				<div role="status" class="stage">{zh ? '正在打开自动化…' : 'Opening automations…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} projects={active} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'timeTracking' && !session.guest}
			{#if tracker.enabled()}
				{#await pages['/time-tracking']()}
					<div role="status" class="stage">{zh ? '正在打开工时…' : 'Opening time entries…'}</div>
				{:then part}<part.default {session} {nav} {lang} projects={records} />
				{:catch}<ModuleIssue {zh} {nav} />{/await}
			{:else if tracker.gate.isPending}<p class="stage" role="status">
					{zh ? '正在检查站点功能…' : 'Checking site availability…'}
				</p>
			{:else if tracker.gate.isError}<div class="stage">
					<button class="action frame" onclick={() => tracker.gate.refetch()}>
						{zh ? '重新检查站点功能' : 'Check site availability'}
					</button>
				</div>
			{:else}<p class="stage">
					{zh ? '此站点未开放工时追踪。' : 'Time tracking is unavailable on this site.'}
				</p>{/if}
		{:else if route.name === 'calendar'}
			{#await pages['/calendar']()}
				<div role="status" class="stage">{zh ? '正在打开日历…' : 'Opening calendar…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} projects={active} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'history'}
			{#await pages['/projects/history']()}
				<div role="status" class="stage">{zh ? '正在打开项目时间线…' : 'Opening timeline…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} projects={records} />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if route.name === 'filters' && !session.guest}
			{#await pages['/filters']()}
				<div role="status" class="stage">{zh ? '正在打开筛选…' : 'Opening filters…'}</div>
			{:then page}
				<page.default {session} {lang} {nav} projects={projects.data ?? []} bind:masked />
			{:catch}<ModuleIssue {zh} {nav} />{/await}
		{:else if projectAction}
			{#key nav.url.pathname}
				{#await openView('workspace/ProjectEntry', () => import('../workspace/ProjectEntry.svelte'))}
					<div role="status" class="stage">{zh ? '正在读取项目…' : 'Loading project…'}</div>
				{:then page}
					<page.default
						{session}
						{lang}
						{nav}
						projects={records}
						{project}
						action={projectAction}
						expected={route.project}
					/>
				{:catch}<ModuleIssue {zh} {nav} />{/await}
			{/key}
		{:else if project && route.name === 'projectHooks' && !session.guest}
			{#key project.id}
				{#await openView('integrations/Webhooks', () => import('../integrations/Webhooks.svelte'))}
					<div class="stage" role="status">{zh ? '正在读取订阅…' : 'Opening webhooks…'}</div>
				{:then part}<part.default {session} {lang} {nav} {project} />{:catch}<ModuleIssue
						{zh}
						{nav}
					/>{/await}
			{/key}
		{:else if project && route.name === 'background' && !session.guest}
			{#key project.id}
				{#await openView('backdrops/Background', () => import('../backdrops/Background.svelte'))}
					<div role="status" class="stage">{zh ? '正在读取背景设置…' : 'Opening background settings…'}</div>
				{:then page}
					<page.default {project} {session} {lang} {nav} />
				{:catch}<ModuleIssue {zh} {nav} />{/await}
			{/key}
		{:else if project && route.name === 'versions'}
			{#key project.id}
				{#await openView('versions/Versions', () => import('../versions/Versions.svelte'))}
					<div role="status" class="stage">{zh ? '正在读取历史版本…' : 'Opening version history…'}</div>
				{:then page}
					<page.default {project} {session} {lang} {nav} />
				{:catch}<ModuleIssue {zh} {nav} />{/await}
			{/key}
		{:else if project && route.name === 'share' && project.max_permission === 2 && !project.is_archived}
			{#key project.id}
				{#await openView('sharing/ProjectSharing', () => import('../sharing/ProjectSharing.svelte'))}
					<div role="status" class="stage">{zh ? '正在读取项目权限…' : 'Opening access settings…'}</div>
				{:then page}
					<page.default {project} {session} {nav} {lang} projects={records} />
				{:catch}<ModuleIssue {zh} {nav} />{/await}
			{/key}
		{:else if project && (route.name === 'layouts' || (route.name === 'project' && !project.views?.length && project.max_permission === 2))}
			{#key project.id}
				{#await openView('views/Layouts', () => import('../views/Layouts.svelte'))}
					<div role="status" class="stage">{zh ? '正在读取视图…' : 'Opening views…'}</div>
				{:then page}
					<page.default {project} {lang} {session} {nav} />
				{:catch}<ModuleIssue {zh} {nav} />{/await}
			{/key}
		{:else if route.name === 'task' && direct.isError}
			<Issue {lang} error={direct.error} retry={() => direct.refetch({ cancelRefetch: false })} />
		{:else if route.name === 'task' && (direct.isPending || direct.isFetching)}
			{#key routeTask}
				<PendingRead
					{session}
					{zh}
					kind="task"
					queryKey={['task', routeTask]}
					retry={() => direct.refetch({ cancelRefetch: false })}
				/>
			{/key}
		{:else if route.name === 'task' && (needsCatalog || projects.isFetching)}
			<PendingRead {session} {zh} kind="catalog" retry={() => projects.refetch({ cancelRefetch: false })} />
		{:else}
			<div class="stage">
				<p>
					{project && view
						? zh
							? '此视图仍在迁移。'
							: 'This view is still being migrated.'
						: zh
							? '页面不存在或当前账号没有访问权限。'
							: 'Page not found or unavailable for this account.'}
				</p>
				<a class="action solid" href="/projects" onclick={(e) => go(e, '/projects')}>{labels.library}</a>
			</div>
		{/if}
	</main>
</div>
{#if notificationsOpen && !session.guest && !masked}
	{#await openView('notifications/Panel', () => import('../notifications/Panel.svelte'))}
		<span class="notification-loading" role="status">{zh ? '正在打开通知…' : 'Opening notifications…'}</span>
	{:then part}<part.default {session} {lang} {nav} close={() => (notificationsOpen = false)} />
	{:catch}<button
			class="notification-loading"
			onclick={() => {
				notificationsOpen = false
				nav.go('/notifications')
			}}
		>
			{zh ? '打开通知页' : 'Open inbox'}
		</button>{/await}
{/if}
{#if !session.guest && !masked}
	<Activity source={session.transfers} {zh} {online} />
	{#key session}<Confirmation source={session.feedback} {zh} />{/key}
	{#key session}<Companion {session} {lang} {nav} {dockHost} />{/key}
{/if}
<dialog
	bind:this={menu}
	id="mobile-menu"
	class="side"
	aria-label={zh ? '导航' : 'Navigation'}
	onclose={() => {
		if (!menu?.open) {
			showLinks = false
			conversationMenuPath = undefined
		}
	}}
>
	{#if showLinks || popup === 'guide' || (mobile.current && usedPhoneMenu)}
		<div class="cap">
			<div class="signature">
				<Brand />
				<small>{@render tagline()}</small>
			</div>
			<button class="icon-key" onclick={() => menu?.close()} aria-label={labels.close}>
				<X size={20} />
			</button>
		</div>
		<nav class="expanded">
			{#if route.name === 'ai'}
				<button
					class="action nav-account"
					aria-haspopup="dialog"
					onclick={(e) => {
						e.currentTarget.focus({ preventScroll: true })
						showAccount()
					}}
				>
					<UserRoundCog size={20} />{labels.account}
				</button>
			{/if}
			{#if !session.guest && !masked}
				<div class="shortcuts-primary">
					{@render globalTools()}
					{#if route.name === 'ai' && showLinks}{@render notificationBell()}{/if}
				</div>
			{/if}
			{@render links(true, showLinks || popup === 'guide')}
		</nav>
	{/if}
</dialog>
<dialog
	bind:this={account}
	aria-label={labels.account}
	onclose={() => {
		if (!account?.open) showOptions = false
	}}
>
	{#if showOptions}
		<div class="cap">
			<strong>{labels.account}</strong><button
				class="icon-key"
				onclick={() => account?.close()}
				aria-label={labels.close}
			>
				<X size={20} />
			</button>
		</div>
		<div class="settings">
			<label>
				<Globe size={18} />{localize('user.settings.appearance.title', zh ? '外观' : 'Theme')}
				<select value={theme} onchange={(e) => appearance(e.currentTarget.value as Theme)}>
					{#each themes as pair}<option value={pair[0]}>{pair[1]}</option>{/each}
				</select>
			</label>
			<LanguageChoice {language} />
			<button class="action" onclick={() => language(zh ? 'en' : 'zh-CN')}>
				<Languages size={18} />{zh ? 'English' : '简体中文'}
			</button>
			{#if !session.deviceSid && !session.guest && !masked}<AddHome {zh} settings />{/if}
			{#if !masked}
				<hr />
				<p>{name}</p>
				{#if scheduledDeletion}
					<a
						class="deletion-link"
						href="/user/settings/deletion"
						onclick={(event) => {
							account?.close()
							go(event, '/user/settings/deletion')
						}}
					>
						{deletionHint}
					</a>
				{/if}
				{#if deviceSupported}
					<button class="action" onclick={openDevice}>
						<Smartphone size={18} />{zh ? '客户端设置' : 'App settings'}
					</button>
					{#if deviceFailed}<small role="alert">
							{zh ? '请将客户端切回前台，再打开设置。' : 'Return to the app and reopen settings.'}
						</small>{/if}
				{/if}
				<button
					class="action"
					onclick={() => {
						account?.close()
						nav.go('/user/settings/general')
					}}
				>
					<UserRoundCog size={18} />{labels.settings}
				</button>
				<button
					class="action"
					onclick={() => {
						account?.close()
						nav.go('/user/settings/ai')
					}}
				>
					<SlidersHorizontal size={18} />{labels.aiSettings}
				</button>
				<button
					class="action"
					onclick={() => {
						account?.close()
						nav.go('/user/settings/storage')
					}}
				>
					<HardDrive size={18} />{labels.storage}
				</button>
				<button
					class="action"
					onclick={() => {
						account?.close()
						nav.go('/user/settings/showcase')
					}}
				>
					<Globe2 size={18} />{labels.showcase}
				</button>
				<button
					class="action"
					onclick={() => {
						account?.close()
						nav.go('/about')
					}}
				>
					<Info size={18} />{zh ? '关于 Astering' : 'About Astering'}
				</button>
				<CooldownMessage clock={credentials} {zh} />
				<button class="action" disabled={busy || !!credentials.seconds} onclick={() => leave(true)}>
					<ArrowRightLeft size={18} />{zh ? '记住此账号并切换' : 'Remember and switch'}
				</button>
				<small>
					{zh
						? '仅在私人设备上使用。下次可直接切换，无需输入密码。'
						: 'Use only on a private device. Next time you can switch without entering a password.'}
				</small>
				{#if taskCount > 0}<label>
						<input type="checkbox" disabled={busy} bind:checked={clearTask} />{zh
							? '退出时清除本账号在本机的任务描述与评论草稿（' + taskCount + '）'
							: 'Clear this account’s local task and comment drafts on sign out (' + taskCount + ')'}
					</label>{/if}
				{#if draftCount > 0}
					<label>
						<input type="checkbox" disabled={busy} bind:checked={clearDrafts} />
						{zh
							? '退出时清除本账号在本机的星图草稿（' + draftCount + '）'
							: 'Clear this account’s local Compass drafts on sign out (' + draftCount + ')'}
					</label>
				{/if}
				<CooldownMessage clock={logout} {zh} />
				<button class="action" disabled={busy || !!logout.seconds} onclick={() => leave(false)}>
					<LogOut size={18} />{localize('user.auth.logout', zh ? '退出登录' : 'Sign out')}
				</button>
				<SignOutAll
					{zh}
					busy={busy || !!credentials.seconds || !!logout.seconds}
					action={() => leave(false, true)}
				/>
				{#if problem}<p class="issue" role="alert">
						{zh
							? '未能完成账户操作，请确认网络后再试。'
							: 'Could not complete the account action. Check your connection.'}
					</p>{/if}
			{/if}
			<hr />
			<a href="/credits/YHMX.txt" target="_blank" rel="noopener">
				YHMX · Field Terminal (2026) · CC BY-NC 4.0
			</a>
		</div>
	{/if}
</dialog>

{#if !session.guest && !masked && popup}
	{#if popup === 'dial'}
		<dialog
			bind:this={dial}
			{@attach showDial}
			class="workspace-dial"
			data-workspace-dial
			aria-label={zh ? '工作区转盘' : 'Workspace dial'}
			oncancel={(e) => {
				e.preventDefault()
				closePopup()
			}}
		>
			{#await openView('search/Dial', () => import('../search/Dial.svelte'))}
				<button class="action" onclick={closePopup}>
					{zh ? '正在打开转盘，点击取消' : 'Opening dial · Cancel'}
				</button>
			{:then module}
				<module.default
					{session}
					{zh}
					{visits}
					current={locationOf(route.name)}
					projects={projects.isError ? [] : records}
					clock={tracker.enabled()}
					open={enterStation}
					close={closePopup}
					search={() => launch('search')}
				/>
			{:catch}
				<button class="action" onclick={closePopup}>
					{zh ? '转盘加载失败，返回导航' : 'Dial unavailable · Back'}
				</button>
			{/await}
		</dialog>
	{:else if popup === 'search'}
		{#await openView('search/Palette', () => import('../search/Palette.svelte'))}
			<button class="action" onclick={closePopup}>
				{zh ? '正在打开搜索，点击取消' : 'Opening search · Cancel'}
			</button>
		{:then module}
			<module.default
				{session}
				{lang}
				{nav}
				projects={records}
				close={closePopup}
				help={() => launch('guide')}
			/>
		{:catch}
			<button class="action" onclick={closePopup}>
				{zh ? '搜索加载失败，关闭' : 'Could not load search · Close'}
			</button>
		{/await}
	{:else}
		{#await openView('search/Guides', () => import('../search/Guides.svelte'))}
			<button class="action" onclick={closePopup}>
				{zh ? '正在打开指南，点击取消' : 'Opening guide · Cancel'}
			</button>
		{:then module}
			<module.default {zh} {nav} {menu} {session} storageKey={guideKey} close={closePopup} />
		{:catch}
			<button class="action" onclick={closePopup}>
				{zh ? '指南加载失败，关闭' : 'Could not load guide · Close'}
			</button>
		{/await}
	{/if}
{/if}

{#snippet tagline()}
	{zh ? 'Aster的AI集成工业系统' : 'Aster’s AI-integrated industrial system'}
{/snippet}

<style>
	.sync-retry {
		position: fixed;
		bottom: calc(12px + env(safe-area-inset-bottom, 0px));
		inset-inline-start: 50%;
		transform: translateX(-50%);
		width: max-content;
		max-width: calc(100vw - 24px);
		display: flex;
		gap: 12px;
		align-items: center;
		padding: 10px 14px;
		font-size: 13px;
		border: 1px solid var(--ink);
		border-inline-start: 4px solid var(--accent, #f8d748);
		background: var(--paper, Canvas);
		color: var(--ink);
		z-index: 81;
	}
	.sync-retry button { flex-shrink: 0 }
	.arona-nav-portrait {
		flex: none;
		border-radius: 50%;
		object-fit: cover;
	}
	.skip-main {
		position: fixed;
		inset-block-start: 8px;
		inset-inline-start: 8px;
		z-index: 20;
	}
	.skip-main:not(:focus) {
		width: 1px;
		height: 1px;
		padding: 0;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.shortcuts-primary {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}
	dialog.workspace-dial {
		width: fit-content;
		border: none;
		padding: 0;
		color: var(--ink);
		background: var(--surface);
		margin: auto;
		max-width: 100%;
		max-height: 100dvh;
		overscroll-behavior: contain;
	}
	.workspace-dial::backdrop {
		background: #0c1016aa;
	}
	@media (max-width: 840px) {
		dialog.workspace-dial {
			margin-bottom: 0;
		}
	}
	.find {
		font-size: 0.84rem;
		min-height: 36px;
		border-color: transparent;
		background: var(--dim);
	}
	kbd {
		font: 0.72rem var(--mono);
		color: var(--muted);
	}
	.side .find {
		flex: 1;
		justify-content: flex-start;
		min-height: 44px;
	}
	.side kbd {
		display: none;
	}
	@container toolbar (max-width: 68rem) {
		.tagline,
		.find kbd {
			display: none;
		}
	}
	@container toolbar (max-width: 49rem) {
		.unique {
			display: none;
		}
	}
	@container toolbar (max-width: 36rem) {
		.mast :global(.brand) {
			font-size: 0;
			gap: 0;
		}
		.mast .identity :global(svg) {
			display: none;
		}
		.offline span {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}

	.mast,
	.below,
	.cap {
		display: flex;
		align-items: center;
		min-width: 0;
	}
	.mast {
		container: toolbar / inline-size;
		padding: 0 12px 0 14px;
		min-height: 44px;
		background: var(--surface);
		gap: 14px;
		border-bottom: 1px solid var(--line);
		flex-shrink: 0;
	}
	.mast a {
		text-decoration: none;
		display: flex;
	}
	.tagline {
		font-size: 0.77rem;
		border-left: 1px solid var(--line);
		padding-left: 12px;
		color: var(--muted);
	}
	.grow {
		flex: 1;
	}
	.avatar {
		flex-shrink: 0;
		display: grid;
		place-items: center;
		width: 25px;
		height: 25px;
		border-radius: 50%;
		background: var(--ink);
		color: var(--surface);
		font-size: min(0.75rem, 18px);
	}
	.avatar.warning {
		background: var(--warn);
		font-weight: 900;
	}
	.offline {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
		flex-shrink: 0;
		color: var(--warn);
		font-size: 0.8rem;
	}
	.unique {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 14vw;
	}
	.identity {
		flex-shrink: 0;
		padding: 0 5px;
	}
	.below,
	main {
		flex: 1;
		min-height: 0;
		align-items: stretch;
	}
	main {
		display: flex;
		flex-direction: column;
		min-width: 0;
		overflow: hidden;
	}
	@media screen and (forced-colors: none) {
		main.illustrated {
			position: relative;
			isolation: isolate;
		}
		main.illustrated > :global(.dispatch),
		main.illustrated > :global(.cs),
		main.illustrated > :global(.storage-ui),
		main.illustrated > :global(.sharing-ui),
		main.illustrated > :global(.browser) {
			background-color: transparent;
		}
		main.illustrated > :global(.browser > header),
		main.illustrated > :global(.ar-page .ar-desk) {
			background-color: color-mix(in srgb, var(--surface) 58%, transparent);
		}
	}
	.rail-error {
		display: grid;
		gap: 8px;
		margin: 10px 6px;
		font-size: 13px;
		line-height: 1.45;
	}
	nav {
		flex: none;
		padding: 12px 5px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		overflow: auto;
		background: var(--surface);
		border-right: 1px solid var(--line);
		width: 64px;
	}
	nav:not(.expanded) {
		width: max(64px, 3.9rem);
	}
	nav:lang(en):not(.expanded) {
		/* Preserve whole words in the compact English menu, even with a
		   non-overlay scrollbar. The expanded list keeps its own width. */
		width: max(90px, calc(5.3rem + 11px));
		scrollbar-width: var(--desktop-scrollbar-width, thin);
		padding-inline: 3px;
	}
	nav a {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		font-size: 0.73rem;
		font-weight: 650;
		text-align: center;
		padding: 11px 1px;
		text-decoration: none;
		overflow-wrap: anywhere;
		line-height: 1.28;
	}
	.side .shortcuts-primary :global(.bell) {
		min-width: 44px;
		min-height: 44px;
	}
	nav a:hover {
		background: var(--dim);
	}
	nav a.current {
		background: var(--accent);
		color: var(--hot);
	}
	@media (forced-colors: active) {
		nav a.current {
			forced-color-adjust: none;
			background: Highlight;
			color: HighlightText;
			text-decoration: underline;
		}
	}
	nav.expanded {
		width: min(245px, 32vw);
		padding: 12px;
	}
	nav.expanded a {
		flex-direction: row;
		text-align: start;
		padding: 12px;
		font-size: 0.94rem;
		gap: 10px;
	}
	.nav-account {
		justify-content: flex-start;
		padding: 10px 12px;
		font-size: 0.94rem;
	}
	@media (width > 840px) {
		.mast {
			column-gap: 10px;
		}
		.mast .tagline {
			line-height: 1.3;
		}
		.mast .find kbd {
			flex: none;
			padding: 2px 4px;
			border: 1px solid var(--line);
			border-radius: 2px;
			white-space: nowrap;
		}
		#rail > a {
			position: relative;
			flex: none;
		}
		#rail.expanded > a {
			min-height: 44px;
			padding-block: 8px;
		}
		#rail > a > :global(svg) {
			flex: none;
		}
		#rail > a.current::before {
			content: '';
			position: absolute;
			inset-block: calc(50% - 7px);
			inset-inline-start: 0;
			width: 2px;
			border-inline-start: 2px solid currentColor;
		}
	}
	.notification-loading {
		position: fixed;
		inset: 46px 8px auto auto;
		z-index: 101;
		background: var(--ink);
		color: var(--surface);
		padding: 10px;
		font-size: 0.81rem;
	}
	.mobile {
		display: none;
	}
	dialog {
		background: var(--surface);
		border: 1px solid var(--ink);
		color: var(--ink);
		padding: 0;
		width: min(22rem, calc(100vw - 24px));
		max-height: 90dvh;
	}
	dialog::backdrop {
		background: #10182060;
	}
	.cap {
		justify-content: space-between;
		padding: 6px 12px 6px 18px;
		border-bottom: 1px solid var(--line);
	}
	.settings {
		display: flex;
		flex-direction: column;
		text-align: left;
		padding: 12px;
		gap: 4px;
	}
	.settings .action,
	.settings label {
		display: flex;
		gap: 12px;
		align-items: center;
		justify-content: start;
		padding: 10px 12px;
		font-size: 0.94rem;
		font-weight: 550;
	}
	.settings select {
		margin-left: auto;
		background: var(--paper);
		border: 1px solid var(--line);
		padding: 6px;
	}
	.settings p,
	.settings a,
	.settings small {
		margin: 6px 12px;
		overflow-wrap: anywhere;
	}
	.settings small,
	.settings a {
		color: var(--muted);
		font-size: 0.8rem;
	}
	.settings .deletion-link {
		margin: 0;
		padding: 12px;
		color: var(--warn);
		font-size: 0.94rem;
		font-weight: 650;
	}
	hr {
		border: 0;
		border-bottom: 1px solid var(--line);
		width: 100%;
	}
	dialog.side {
		width: min(86vw, 22rem);
		height: 100%;
		margin: 0;
		max-height: 100dvh;
		border: 0;
	}
	.side[open] {
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}
	.side .cap {
		flex: none;
	}
	.signature {
		display: grid;
		min-width: 0;
		gap: 2px;
		padding-block: 4px;
	}
	.signature small {
		color: var(--muted);
		font-size: 0.75rem;
		line-height: 1.35;
		text-wrap: balance;
		overflow-wrap: anywhere;
	}
	.side .cap button {
		flex: none;
	}
	.side nav.expanded {
		min-height: 0;
		flex: 1;
		overscroll-behavior: contain;
		padding-bottom: max(12px, env(safe-area-inset-bottom));
		width: 100%;
		border: 0;
	}
	@media (max-width: 840px) {
		#rail,
		.desktop,
		.tagline {
			display: none;
		}
		.mobile {
			display: inline-flex;
		}
		.mast {
			gap: 4px;
			padding: 0 6px;
		}
		.unique {
			display: none;
		}
		nav.expanded a {
			min-height: 44px;
		}
	}
	@media (max-width: 32rem) {
		.mast a {
			min-width: 40px;
			height: 44px;
			align-items: center;
			justify-content: center;
		}
		.mast .identity {
			height: 44px;
			min-width: 44px;
			justify-content: center;
		}
		.mast :global(.icon-key) {
			width: 44px;
			min-height: 44px;
			flex-shrink: 0;
		}
		.offline {
			justify-content: center;
			width: 26px;
		}
	}
	.board-companion {
		display: contents;
	}
	@media (max-width: 425px) {
		.mast.projectTools {
			gap: 2px;
			padding-inline: 2px;
		}
		.mast.projectTools:has(.offline) > a {
			display: none;
		}
	}
	@media (max-width: 375px) {
		.mast.projectTools > a {
			display: none;
		}
	}
	@media (max-width: 355px) {
		.mast.projectTools {
			position: relative;
			gap: 0;
		}
		.mast.projectTools .offline {
			position: absolute;
			top: 1px;
			right: 1px;
			width: 16px;
			pointer-events: none;
			background: var(--surface);
			border-radius: 50%;
		}
	}
	@media (max-width: 760px) {
		.mast.conversation:not(:has(dialog[open])) {
			display: none;
		}
	}
</style>
