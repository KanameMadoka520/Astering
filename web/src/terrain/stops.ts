import type { Project } from '@sdk/types.gen'

export function stationCode(project: Project) {
	return project.identifier?.trim() || '#' + project.id
}

/** Favourite projects first, then the most recently updated. Do not sort the host's query cache. */
export function stations(projects: readonly Project[]) {
	const result: Project[] = []
	const stamp = (p: Project) => Date.parse(p.updated ?? '') || 0
	for (const project of projects) {
		if (!project.id || project.id < 0 || project.is_archived || result.some((p) => p.id === project.id))
			continue
		const i = result.findIndex((p) =>
			Boolean(project.is_favorite) !== Boolean(p.is_favorite)
				? project.is_favorite
				: stamp(project) > stamp(p),
		)
		if (i < 0) {
			if (result.length < 3) result.push(project)
		} else {
			result.splice(i, 0, project)
			if (result.length > 3) result.pop()
		}
	}
	return result
}
