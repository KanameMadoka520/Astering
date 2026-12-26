import type { Project } from '@sdk/types.gen'

export function boardView(p?: Project) {
	return p?.views?.find((view) => view.view_kind === 'kanban')
}
export function projectURL(p: Project) {
	const view = boardView(p) ?? p.views?.[0]
	return '/projects/' + p.id + (view?.id ? '/' + view.id : '')
}
export function route(url: URL) {
	const paths = {
		'/calendar': 'calendar',
		'/tasks/by/upcoming': 'upcoming',
		'/drive': 'drive',
		'/labels': 'labels',
		'/labels/new': 'labels',
		'/ai': 'ai',
		'/projects/history': 'history',
		'/projects': 'projects',
		'/': 'home',
	} as const
	const literal = Object.hasOwn(paths, url.pathname) ? paths[url.pathname as keyof typeof paths] : 'missing'
	const match = /^\/projects\/(\d+)(?:\/(\d+))?\/?$/.exec(url.pathname)
	const direct = /^\/tasks\/(\d+)\/?$/.exec(url.pathname)
	return {
		name: match ? 'project' : direct ? 'task' : literal,
		project: Number(match?.[1]) || null,
		view: Number(match?.[2]) || null,
		task: Number(direct?.[1] ?? url.searchParams.get('task')) || null,
	} as const
}
export class Navigation {
	url = $state.raw(new URL(location.href))
	current = $derived(route(this.url))
	pop = () => {
		this.url = new URL(location.href)
	}
	go = (target: string, replace = false) => {
		const url = new URL(target, location.href)
		if (url.origin !== location.origin || url.href === location.href) return
		history[replace ? 'replaceState' : 'pushState']({}, '', url)
		this.url = url
	}
	select = (id: number | null, replace = false) => {
		if (!id && history.state?.asteringDrawer) {
			history.back()
			return
		}
		const url = new URL(location.href)
		if (id) url.searchParams.set('task', String(id))
		else url.searchParams.delete('task')
		const replacing = replace || !!this.current.task
		history[replacing ? 'replaceState' : 'pushState'](
			{ asteringDrawer: !!id && (!replacing || history.state?.asteringDrawer) },
			'',
			url,
		)
		this.url = url
	}
}
