import {inject, provide, shallowReactive, shallowRef, watch, type InjectionKey} from 'vue'

import type {ProjectResponse} from '@/client/queries/projects'
import type {useProjects} from './useProjects'

type VisibleRows = (rows: ProjectResponse[]) => ProjectResponse[]
const visibleRowsKey: InjectionKey<VisibleRows> = Symbol('sidebar project rows')
const batchSize = 18

// Paint the top of a large tree first, then append in display order. Nothing is
// inserted above links already on screen. Only the initial mount is staged, never
// a refresh, a drag or a user expanding a branch.
export function provideProgressiveProjects(projects: ReturnType<typeof useProjects>, active: () => boolean) {
	const visible = shallowRef<Set<number> | null>(null)
	const rows: VisibleRows = items => {
		const ids = visible.value
		return ids ? items.filter(project => ids.has(project.id)) : items
	}
	provide(visibleRowsKey, rows)

	let frame = 0
	let mounted = false
	function finish() {
		cancelAnimationFrame(frame)
		visible.value = null
	}

	watch(() => active() ? projects.notArchivedRootProjects : undefined, (roots, _, onCleanup) => {
		if (!roots?.length || mounted) return
		mounted = true
		if (projects.projectsArray.length <= batchSize * 2) return
		const stack = [...roots].reverse()
		const ids = shallowReactive(new Set<number>())
		visible.value = ids
		function append() {
			const limit = ids.size + batchSize
			while (stack.length && ids.size < limit) {
				const project = stack.pop()!
				if (project.is_archived || ids.has(project.id)) continue
				ids.add(project.id)
				stack.push(...projects.getChildProjects(project.id).reverse())
			}
			if (stack.length) frame = requestAnimationFrame(append)
			else finish()
		}
		append()
		onCleanup(finish)
	}, {immediate: true})
	return {rows, finish}
}

export function useVisibleProjectRows() {
	return inject(visibleRowsKey, items => items)
}
