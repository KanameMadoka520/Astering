import type { Project } from '@sdk/types.gen'

export function stationCode(project: Project) {
	return project.identifier?.trim() || '#' + project.id
}

/** Keep a linked station visible even after favourites or recent activity change. */
export function stations(projects: readonly Project[], selectedId?: number | null) {
	const result: Project[] = []
	let linked: Project | undefined
	const stamp = (p: Project) => Date.parse(p.updated ?? '') || 0
	for (const project of projects) {
		if (!project.id || project.id < 0 || project.is_archived || result.some((p) => p.id === project.id))
			continue
		if (project.id === selectedId) linked = project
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
	// Only projects eligible in this catalog can displace the third station.
	if (linked && !result.some((p) => p.id === selectedId)) result[2] = linked
	return result
}
