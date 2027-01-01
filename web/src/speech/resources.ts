import * as api from '@sdk/sdk.gen'
import type { Project } from '@sdk/types.gen'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
import { projectIndex } from '../core/projects'
import type { Library } from './language/resolve'
import { noteFilters } from './language/noteLookup'
import { currentProject } from './language/scope'
import { directorySize } from '../notes/link'
import { calendarDateAt } from '../calendar/calendar'
import { list as driveList } from '../drive/service'

function items<T extends { id?: number; title?: string }>(list?: T[] | null) {
	return (list ?? []).flatMap((item) =>
		item.id && item.id > 0 && Number.isSafeInteger(item.id)
			? [{ ...item, id: item.id, title: item.title || '#' + item.id }]
			: [],
	)
}

export function resources(session: Session, nav: Navigation, signal: AbortSignal) {
	const base = { client: session.client, signal }
	let snapshot: Promise<Project[]> | undefined
	const projects = async (fresh?: boolean) => {
		const query = projectIndex(session)
		const data = await (fresh
			? session.cache.fetchQuery({ ...query, staleTime: 0 })
			: (snapshot ??= session.cache.fetchQuery(query)))
		signal.throwIfAborted()
		return items(data).map((p) => ({
			...p,
			aliases: p.identifier ? [p.identifier] : [],
			views: p.views ?? [],
			is_favorite: !!p.is_favorite,
		}))
	}
	const notes = async (page: number, q = '', requestSignal = signal) => {
		const { data } = await api.notesList({
			...base,
			signal: requestSignal,
			query: { page, per_page: directorySize, q: q || undefined },
		})
		const pages = data.total_pages ?? 1
		return { items: items(data.items), more: page < pages, pages }
	}
	const documents = async (
		page: 'task' | 'note',
		q: string,
		id?: number,
		project?: number,
		requestSignal = signal,
	) => {
		const scoped = { ...base, signal: requestSignal }
		if (page === 'note') {
			if (!id) return notes(1, q, requestSignal)
			const { data } = await api.notesRead({ ...scoped, path: { id } })
			return { items: items([data]), more: false }
		}
		if (id) {
			const { data } = await api.tasksRead({ ...scoped, path: { task: id } })
			return { items: items(project && project !== data.project_id ? [] : [data]), more: false }
		}
		const query = { q: q || undefined, page: 1, per_page: 30 }
		const { data } = await (project
			? api.projectTasksList({ ...scoped, path: { project }, query })
			: api.tasksList({ ...scoped, query }))
		return {
			items: items(data.items).filter((t) => !project || t.project_id === project),
			more: (data.total_pages ?? 1) > 1,
		}
	}
	const library: Library = {
		currentProject: currentProject(nav.current, nav.url.searchParams),
		currentSpace: Number(/^\/compass\/spaces\/(\d+)/.exec(nav.url.pathname)?.[1]) || undefined,
		projects,
		async canOpenSettings(id, page) {
			if (session.guest) return false
			// A recently cached list can outlive a role change. Read this project
			// again before offering a surface that can change access or assets.
			const { data } = await api.projectsRead({ ...base, path: { id } })
			session.check()
			if (data.id !== id || data.is_archived) return false
			if (page === 'projectSharing') return data.max_permission === 2
			if (data.max_permission !== 1 && data.max_permission !== 2) return false
			const capabilities = await api.info(base)
			session.check()
			return !!capabilities.data.enabled_background_providers?.length
		},
		views: async (id) => (await projects()).find((p) => p.id === id)?.views ?? [],
		spaces: async () => {
			const all = []
			for (let page = 1; ; page++) {
				const { data } = await api.compassSpacesList({ ...base, query: { page, per_page: 50 } })
				if (!data.items?.length) break
				all.push(...items(data.items))
				if (page >= (data.total_pages ?? 1)) break
			}
			return all
		},
		documents,
		async canReadProjectFiles(id) {
			if (session.guest) return false
			const { data } = await api.projectsRead({ ...base, path: { id } })
			session.check()
			return data.id === id
		},
		async files(name, id) {
			if (session.guest) return { items: [], more: false }
			const { files, total } = await driveList(
				session,
				id ? { file_id: id } : { search: name, page: 1 },
				signal,
			)
			return {
				items: files
					.filter((file) => !id || file.file_id === id)
					.map((file) => ({ id: file.file_id, title: file.file.name })),
				more: !id && (total ?? 0) > files.length,
			}
		},
		recentDocuments: async (page, project, additionalSignal) =>
			(
				await documents(
					page,
					'',
					undefined,
					project,
					additionalSignal && AbortSignal.any([signal, additionalSignal]),
				)
			).items,
		notes: async (lookup) => {
			const { data } = await api.notesLookup({
				...base,
				body: noteFilters(lookup, session.user.settings?.week_start ?? 0),
			})
			const recorded = lookup.filter === 'recorded' || lookup.filter === 'latest_recording'
			const zone = session.user.settings?.timezone || 'UTC'
			return {
				items: items(data.items).map((n) => ({
					id: n.id,
					title: n.title,
					segmentId: n.matched_segment_id,
					// Never mislabel the note edit date as a time of recording.
					detail: recorded
						? undefined
						: calendarDateAt(lookup.filter === 'created' ? n.created : n.updated, zone),
				})),
				more: (data.total_pages ?? 1) > 1,
			}
		},
	}
	const columns = async (project: number, view: number) => {
		const all = []
		for (let page = 1; ; page++) {
			const { data } = await api.bucketsList({
				...base,
				path: { project, view },
				query: { page, per_page: 50 },
			})
			if (!data.items?.length) break
			all.push(...items(data.items))
			if (page >= (data.total_pages ?? 1)) break
		}
		return all
	}
	return { library, columns, notes }
}
