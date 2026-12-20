import {queryClient} from '@/client/queryClient'
import {compassSpacesQuery} from '@/client/queries/compass'
import {noteQuery, notesQuery} from '@/client/queries/notes'
import {projectsQuery, projectQuery, type ProjectResponse} from '@/client/queries/projects'
import {taskQuery, tasksQuery} from '@/client/queries/tasks'
import {getProjectTitle} from '@/helpers/getProjectTitle'
import type {Library, NavigationProject} from '@/helpers/navigation/resolve'

const quiet = {handlesError: true}

function projectOptions(projects: ProjectResponse[]): NavigationProject[] {
	const titles = new Map(projects.map(item => [item.id, getProjectTitle(item)]))
	return projects.filter(item => item.id > 0).map(item => ({
		id: item.id,
		title: getProjectTitle(item),
		aliases: [item.title, item.identifier],
		detail: [titles.get(item.parent_project_id), item.identifier].filter(Boolean).join(' · '),
		is_favorite: item.is_favorite,
		views: item.views,
	}))
}

// Reuse the same account-scoped reads as the UI. Cancelling a command must
// drop the result without cancelling a shared fetch that a live page needs.
export function navigationLibrary(
	assertActive: () => void,
	currentProject?: number,
	currentSpace?: number,
): Library {
	const projectName = (id: number) => {
		const project = queryClient.getQueryData(projectsQuery().queryKey)?.projects.find(item => item.id === id)
		return project ? getProjectTitle(project) : undefined
	}
	return {
		currentProject,
		currentSpace,
		async projects() {
			assertActive()
			const {projects} = await queryClient.fetchQuery({...projectsQuery(), meta: quiet})
			assertActive()
			return projectOptions(projects)
		},
		async views(id) {
			assertActive()
			const {views} = await queryClient.fetchQuery({...projectQuery(id), meta: quiet})
			assertActive()
			return views
		},
		async spaces() {
			assertActive()
			const items = await queryClient.fetchQuery(compassSpacesQuery())
			assertActive()
			return items.map(({id, title}) => ({id, title}))
		},
		async documents(page, text, id, projectId) {
			assertActive()
			if (page === 'note') {
				const notes = id
					? {items: [await queryClient.fetchQuery(noteQuery(id))], total_pages: 1}
					: await queryClient.fetchQuery(notesQuery({q: text}, 1))
				assertActive()
				return {
					items: notes.items.map(({id, title}) => ({id, title})),
					more: notes.total_pages > 1,
				}
			}
			const tasks = id
				? {items: [await queryClient.fetchQuery({...taskQuery(id), meta: quiet})], total_pages: 1}
				: await queryClient.fetchQuery({...tasksQuery({project: projectId, params: {q: text}}), meta: quiet})
			assertActive()
			return {
				items: tasks.items.filter(task => !projectId || task.project_id === projectId).map(task => ({
					id: task.id,
					title: task.title,
					aliases: [task.identifier],
					detail: projectName(task.project_id),
				})),
				more: tasks.total_pages > 1,
			}
		},
	}
}
