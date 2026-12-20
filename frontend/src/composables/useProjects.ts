import {computed, reactive} from 'vue'
import {useQuery} from '@tanstack/vue-query'
import {createSharedComposable} from '@vueuse/core'

import {
	ensureProject,
	findProjectByExactTitle,
	projectsQuery,
} from '@/client/queries/projects'
import type {ProjectResponse} from '@/client/queries/projects'
import {queryClient} from '@/client/queryClient'

function sortByPosition(projects: ProjectResponse[]): ProjectResponse[] {
	return [...projects].sort((a, b) => a.position - b.position)
}

function isOrphaned(projects: Record<number, ProjectResponse>, project: ProjectResponse): boolean {
	return project.parent_project_id !== 0 && !projects[project.parent_project_id]
}

function getAncestors(projects: Record<number, ProjectResponse>, project: ProjectResponse | undefined): ProjectResponse[] {
	const path: ProjectResponse[] = []
	const seen = new Set<number>()
	while (project && !seen.has(project.id)) {
		path.push(project)
		seen.add(project.id)
		project = projects[project.parent_project_id]
	}
	return path.reverse()
}

function search(projects: readonly ProjectResponse[], value: string, includeArchived: boolean): ProjectResponse[] {
	if (value === '') {
		return []
	}
	const normalized = value.toLowerCase()
	return projects.filter(project =>
		project.is_archived === includeArchived &&
		(project.title.toLowerCase().includes(normalized) ||
			project.description.toLowerCase().includes(normalized)),
	)
}

// One observer and one derived list set for the dozens of consumers.
const useSharedProjects = createSharedComposable(() => {
	// The explicit client keeps this usable outside a Vue injection context.
	const query = useQuery(projectsQuery(), queryClient)
	const realProjects = computed(() => query.data.value?.projects ?? [])
	const favoriteProject = computed(() => query.data.value?.favoriteProject ?? null)
	const savedFilterProjects = computed(() => query.data.value?.savedFilterProjects ?? [])
	const projectsArray = computed(() => [
		...realProjects.value,
		...(favoriteProject.value ? [favoriteProject.value] : []),
		...savedFilterProjects.value,
	])
	const projects = computed(() => Object.fromEntries(
		projectsArray.value.map(project => [project.id, project]),
	))
	// One pass per list change, instead of scanning the entire project tree for every row.
	const children = computed(() => {
		const byParent = new Map<number, ProjectResponse[]>()
		for (const project of realProjects.value) {
			const siblings = byParent.get(project.parent_project_id)
			if (siblings) siblings.push(project)
			else byParent.set(project.parent_project_id, [project])
		}
		for (const siblings of byParent.values()) siblings.sort((a, b) => a.position - b.position)
		return byParent
	})
	const rootProjects = computed(() => sortByPosition(realProjects.value.filter(project =>
		!project.is_archived && (project.parent_project_id === 0 || isOrphaned(projects.value, project)),
	)))
	const favoriteProjects = computed(() => [
		...(favoriteProject.value ? [favoriteProject.value] : []),
		...savedFilterProjects.value.filter(project => !project.is_archived && project.is_favorite),
		...sortByPosition(realProjects.value.filter(project => !project.is_archived && project.is_favorite)),
	])
	const hasProjects = computed(() => projectsArray.value.length > 0)
	// Favourites and saved filters are pseudo projects; tasks can only live in real ones.
	const hasRealProjects = computed(() => realProjects.value.length > 0)

	return {
		query,
		realProjects,
		favoriteProject,
		savedFilterProjects,
		projectsArray,
		projects,
		children,
		rootProjects,
		favoriteProjects,
		hasProjects,
		hasRealProjects,
	}
})

export function useProjects() {
	const {
		query,
		realProjects,
		favoriteProject,
		savedFilterProjects,
		projectsArray,
		projects,
		children,
		rootProjects,
		favoriteProjects,
		hasProjects,
		hasRealProjects,
	} = useSharedProjects()

	const state = reactive({
		projects,
		projectsArray,
		notArchivedRootProjects: rootProjects,
		favoriteProject,
		savedFilterProjects,
		favoriteProjects,
		hasProjects,
		hasRealProjects,
		isLoading: query.isPending,
		isError: query.isError,
		refetch: () => query.refetch(),
		getChildProjects: (id: number) => children.value.get(id)?.slice() ?? [],
		getAncestors: (project: ProjectResponse) => getAncestors(projects.value, project),
		getEffectiveParentProjectId: (project: ProjectResponse, parentProjectIdFromDom: number) =>
			parentProjectIdFromDom === 0 && isOrphaned(projects.value, project)
				? project.parent_project_id
				: parentProjectIdFromDom,
		findProjectByExactname: (title: string) => findProjectByExactTitle(realProjects.value, title),
		searchProject: (value: string, includeArchived = false) =>
			search(realProjects.value, value, includeArchived),
		searchSavedFilter: (value: string, includeArchived = false) =>
			search(savedFilterProjects.value, value, includeArchived),
		searchProjectAndFilter: (value: string, includeArchived = false) =>
			search(projectsArray.value, value, includeArchived),
		loadProject: ensureProject,
	})

	return state
}
