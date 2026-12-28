// A date, project or conversation URL can supply context, never a grant.
// The resolver still requires the project in this account's readable list.
export function currentProject(route: { name: string; project?: number | null }, params: URLSearchParams) {
	if (route.name === 'calendar' || route.name === 'history' || route.name === 'ai') {
		const ids = params.getAll('project')
		if (ids.length !== 1 || !/^[1-9]\d*$/u.test(ids[0])) return
		const id = Number(ids[0])
		return Number.isSafeInteger(id) ? id : undefined
	}
	const id = route.project
	return id && id > 0 && Number.isSafeInteger(id) ? id : undefined
}
