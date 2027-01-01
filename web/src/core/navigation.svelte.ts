import { canonical, projectEntry } from './projectEntry'
import { defaultView } from '../settings/preferred'
import type { Project, UserGeneralSettings } from '@sdk/types.gen'

export function boardView(p?: Project) {
	return p?.views?.find((view) => view.view_kind === 'kanban')
}
export function projectURL(p: Project, settings?: UserGeneralSettings) {
	const view = defaultView(p, settings)
	return '/projects/' + p.id + (view?.id ? '/' + view.id : '')
}
export function route(raw: URL) {
	const url = canonical(raw)
	const entry = projectEntry(url.pathname)
	if (entry) return entry
	const paths = {
		'/calendar': 'calendar',
		'/wellness': 'wellness',
		'/about': 'about',
		'/time-tracking': 'timeTracking',
		'/teams': 'teams',
		'/teams/new': 'teams',
		'/notifications': 'notifications',
		'/user/settings/accounts': 'management',
		'/user/settings/usage': 'management',
		'/user/settings/mail-server': 'management',
		'/user/settings/deletion': 'management',
		'/admin': 'management',
		'/admin/users': 'management',
		'/admin/projects': 'management',
		'/admin/invite-links': 'management',
		'/user/settings/push': 'push',
		'/user/settings/webhooks': 'webhooks',
		'/user/settings/bots': 'bots',
		'/user/settings/mcp': 'mcpKeys',
		'/user/settings/data-export': 'export',
		'/user/export/download': 'exportDownload',
		'/user/settings/migrate': 'migrate',
		'/user/settings/api-tokens': 'apiKeys',
		'/user/settings/caldav': 'caldav',
		'/user/settings/feeds': 'feeds',
		'/user/settings/showcase': 'showcase',
		'/user/settings/storage': 'storage',
		'/user/settings/ai': 'aiSettings',
		'/tasks/by/upcoming': 'upcoming',
		'/drive': 'drive',
		'/labels': 'labels',
		'/labels/new': 'labels',
		'/ai': 'ai',
		'/projects/history': 'history',
		'/projects': 'projects',
		'/': 'home',
	} as const
	if (/^\/migrate\/[a-z0-9-]+\/?$/.test(url.pathname))
		return { name: 'migrate', project: null, view: null, task: null } as const
	const compass =
		/^\/compass(?:\/new|\/spaces\/[1-9]\d*(?:\/(?:settings|write))?|\/entries\/[1-9]\d*(?:\/(?:edit|history))?)?\/?$/.test(
			url.pathname,
		)
	const pathname = url.pathname.replace(/\/$/, '') || '/'
	const literal = compass
		? 'compass'
		: /^\/notes(?:\/[1-9]\d*)?\/?$/.test(url.pathname)
			? 'notes'
			: Object.hasOwn(paths, pathname)
				? paths[pathname as keyof typeof paths]
				: 'missing'
	if (
		/^\/user\/settings(?:\/(?:general|avatar|email-update|password-update|sessions|totp))?\/?$/.test(
			url.pathname,
		)
	)
		return { name: 'settings', project: null, view: null, task: null } as const
	if (/^\/automations(?:\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?\/?$/i.test(url.pathname))
		return { name: 'automations', project: null, view: null, task: null } as const
	if (/^\/filters(?:\/new)?\/?$/.test(url.pathname))
		return { name: 'filters', project: null, view: null, task: null } as const
	// Favorites is a built-in read-only collection. Other negative project
	// identifiers encode saved filters and never accept virtual view ids.
	const favorites = /^\/projects\/-1(?:\/(-[123]))?\/?$/.exec(url.pathname)
	if (favorites)
		return {
			name: 'project',
			project: -1,
			view: Number(favorites[1]) || null,
			task: Number(url.searchParams.get('task')) || null,
		} as const
	const filter =
		/^\/projects\/(-(?:[2-9]|[1-9]\d+))(?:\/(?:([1-9]\d*)|settings\/(edit|delete|views)))?\/?$/.exec(
			url.pathname,
		)
	if (filter && Number.isSafeInteger(Number(filter[1])))
		return {
			name: 'filters',
			project: Number(filter[1]),
			view: Number(filter[2]) || null,
			task: filter[3] ? null : Number(url.searchParams.get('task')) || null,
		} as const
	const history = /^\/projects\/([1-9]\d*)\/versions\/?$/.exec(url.pathname)
	if (history) return { name: 'versions', project: Number(history[1]), view: null, task: null } as const
	const hooks = /^\/projects\/([1-9]\d*)\/settings\/webhooks\/?$/.exec(url.pathname)
	if (hooks) return { name: 'projectHooks', project: Number(hooks[1]), view: null, task: null } as const
	const background = /^\/projects\/([1-9]\d*)\/settings\/background\/?$/.exec(url.pathname)
	if (background)
		return { name: 'background', project: Number(background[1]), view: null, task: null } as const
	const team = /^\/teams\/[1-9]\d*\/edit\/?$/.test(url.pathname)
	const settings = /^\/projects\/([1-9]\d*)\/settings\/(views|share)\/?$/.exec(url.pathname)
	const match = /^\/projects\/(\d+)(?:\/(\d+))?\/?$/.exec(url.pathname)
	const direct = /^\/tasks\/(\d+)\/?$/.exec(url.pathname)
	return {
		name: team
			? 'teams'
			: settings
				? settings[2] === 'share'
					? 'share'
					: 'layouts'
				: match
					? 'project'
					: direct
						? 'task'
						: literal,
		project: Number(settings?.[1] ?? match?.[1]) || null,
		view: Number(match?.[2]) || null,
		task: Number(direct?.[1] ?? url.searchParams.get('task')) || null,
	} as const
}
type LeaveGuard = (leavingDocument: boolean) => boolean
export class Navigation {
	private guards = new Set<LeaveGuard>()
	private reloadGuards = new Set<() => boolean>()
	private marker = history.state?.asteringGuest ? { asteringGuest: true } : {}
	private index = Number(history.state?.asteringIndex) || 0
	constructor() {
		history.replaceState({ ...history.state, asteringIndex: this.index }, '', this.url)
	}
	private unloading = (event: BeforeUnloadEvent) => {
		if (!this.canReload()) {
			event.preventDefault()
			event.returnValue = true
		}
	}
	private watch<T>(list: Set<T>, guard: T) {
		if (!this.guards.size && !this.reloadGuards.size) window.addEventListener('beforeunload', this.unloading)
		list.add(guard)
		return () => {
			list.delete(guard)
			if (!this.guards.size && !this.reloadGuards.size)
				window.removeEventListener('beforeunload', this.unloading)
		}
	}
	guard = (guard: LeaveGuard) => this.watch(this.guards, guard)
	// A conversation draft survives SPA navigation, including the guide,
	// but would be lost if the document were replaced.
	guardReload = (allowed: () => boolean) => this.watch(this.reloadGuards, allowed)
	canReload = () => {
		for (const allowed of this.reloadGuards) if (!allowed()) return false
		return this.clean()
	}
	// Probe unsaved work without displaying any navigation prompts.
	clean = () => {
		for (const guard of this.guards) if (!guard(true)) return false
		return true
	}
	mayLeave = () => {
		for (const guard of this.guards) if (!guard(false)) return false
		return true
	}

	url = $state.raw(canonical(new URL(location.href)))
	// A page can replace its URL with a canonical one before the first render.
	get historyIndex() {
		return this.index
	}
	// A manual page switch can precede its URL change by a slow module download.
	preparingPage = $state(false)
	current = $derived(route(this.url))
	pop = () => {
		if (
			location.hash.startsWith('#share-auth-token=') ||
			Boolean(history.state?.asteringGuest) !== Boolean(this.marker.asteringGuest)
		) {
			location.reload()
			return
		}
		const next = history.state?.asteringIndex
		if (location.href !== this.url.href && !this.mayLeave()) {
			if (Number.isSafeInteger(next) && next !== this.index) history.go(this.index - next)
			else history.pushState({ ...this.marker, asteringIndex: this.index }, '', this.url)
			return
		}
		this.index = Number.isSafeInteger(next) ? next : this.index
		this.url = canonical(new URL(location.href))
		if (this.url.href !== location.href) history.replaceState(history.state, '', this.url)
	}
	// A revoked session must leave the page immediately, even when a stale
	// editor still has an unsaved-changes guard pending Svelte teardown.
	afterSignOut() {
		this.guards.clear()
		this.reloadGuards.clear()
		window.removeEventListener('beforeunload', this.unloading)
		this.go('/', true)
	}
	go = (target: string, replace = false) => {
		const url = canonical(new URL(target, location.href))
		if (url.origin !== location.origin || url.href === location.href || !this.mayLeave()) return
		if (!replace) this.index++
		history[replace ? 'replaceState' : 'pushState']({ ...this.marker, asteringIndex: this.index }, '', url)
		this.url = url
	}
	select = (id: number | null, replace = false, query?: Readonly<Record<string, string>>) => {
		if (!replace && !id && history.state?.asteringDrawer) {
			history.back()
			return
		}
		const url = new URL(location.href)
		if (id !== this.current.task && /^#(?:comment|file)-[1-9]\d*$/.test(url.hash)) url.hash = ''
		if (id) {
			if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
			url.searchParams.set('task', String(id))
		} else url.searchParams.delete('task')
		if (url.href === this.url.href || !this.mayLeave()) return
		const replacing = replace || !!this.current.task
		if (!replacing) this.index++
		history[replacing ? 'replaceState' : 'pushState'](
			{
				...this.marker,
				asteringIndex: this.index,
				asteringDrawer: !!id && (!replacing || history.state?.asteringDrawer),
			},
			'',
			url,
		)
		this.url = url
	}
}
