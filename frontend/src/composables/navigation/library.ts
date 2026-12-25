import {queryClient} from '@/client/queryClient'
import {compassSpacesQuery} from '@/client/queries/compass'
import {noteQuery} from '@/client/queries/notes'
import {lookupSpokenNotes} from '@/client/queries/navigation'
import {projectsQuery, projectQuery, type ProjectResponse} from '@/client/queries/projects'
import {taskQuery, tasksQuery} from '@/client/queries/tasks'
import {getProjectTitle} from '@/helpers/getProjectTitle'
import {PERMISSIONS} from '@/constants/permissions'
import {useConfigStore} from '@/stores/config'
import {useAuthStore} from '@/stores/auth'
import {noteFilters} from '@/helpers/navigation/noteLookup'
import {calendarDateAt} from '@/helpers/calendar'
import {resolveUserTimezone} from '@/helpers/time/userTimezone'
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
	signal: AbortSignal,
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
		async canOpenSettings(id, page) {
			assertActive()
			const project = await queryClient.fetchQuery({...projectQuery(id), meta: quiet, staleTime: 0})
			assertActive()
			if (project.is_archived) return false
			const permission = project.max_permission ?? -1
			return page === 'projectSharing'
				? permission === PERMISSIONS.ADMIN
				: permission >= PERMISSIONS.READ_WRITE && useConfigStore().enabled_background_providers?.length > 0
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
		async notes(lookup) {
			assertActive()
			const {settings} = useAuthStore()
			const timezone = resolveUserTimezone(settings.timezone)
			const filters = noteFilters(lookup, settings.week_start ?? 0)
			const notes = await lookupSpokenNotes(filters, signal)
			assertActive()
			return {
				items: notes.items.map(({id, title, created, updated, matched_segment_id}) => ({
					id,
					title,
					segmentId: matched_segment_id,
					detail: lookup.filter === 'recorded' || lookup.filter === 'latest_recording' ? undefined :
						calendarDateAt(lookup.filter === 'created' ? created : updated, timezone),
				})),
				more: notes.more,
			}
		},
		async documents(page, text, id, projectId) {
			assertActive()
			if (page === 'note') {
				const notes = id
					? {items: [await queryClient.fetchQuery({...noteQuery(id), staleTime: 0})], more: false}
					: await lookupSpokenNotes({q: text}, signal)
				assertActive()
				return {
					items: notes.items.map(({id, title}) => ({id, title})),
					more: notes.more,
				}
			}
			const tasks = id
				? {items: [await queryClient.fetchQuery({...taskQuery(id), meta: quiet, staleTime: 0})], total_pages: 1}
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
		async recentDocuments(page, projectId) {
			assertActive()
			if (page === 'note') {
				const notes = await lookupSpokenNotes({time_field: 'activity'}, signal)
				assertActive()
				return notes.items.map(({id, title}) => ({id, title}))
			}
			const tasks = await queryClient.fetchQuery({...tasksQuery({project: projectId}), meta: quiet})
			assertActive()
			return tasks.items
				.filter(task => !projectId || task.project_id === projectId)
				.map(task => ({
					id: task.id,
					title: task.title,
					detail: projectName(task.project_id),
				}))
		},
	}
}
