// Adapted from Astering .81 frontend/src/helpers/navigation/resolve.test.ts.
import { describe, expect, it, vi } from 'vitest'

import { suggestedTargets, isDestination, groundedName } from './destinations'
import {
	refineProject,
	resolveColumn,
	resolveTarget,
	resolveUnqualified,
	type Library,
	type NavigationProject,
} from './resolve'

const today = '2026-12-20'
const project = (id: number, title: string): NavigationProject => ({
	id,
	title,
	views: [
		{
			id: 35,
			title: 'Teacher view',
			view_kind: 'kanban',
		},
	],
	is_favorite: false,
})

function library(projects: NavigationProject[] = []): Library {
	return {
		projects: vi.fn(async () => projects),
		views: vi.fn(async () => []),
		spaces: vi.fn(async () => []),
		documents: vi.fn(async () => ({ items: [], more: false })),
	}
}

describe('resolve a command using only the signed-in person’s library', () => {
	it('asks about similar project and note titles heard in microphone replays, even with one hit', async () => {
		const data = library([project(3, '校园建设')])
		const campus = await resolveTarget({ page: 'project', subject: '小源建设' }, data)
		expect(campus.prompt).toBe('project')
		expect(campus.choices).toMatchObject([{ projectId: 3 }])

		data.recentDocuments = vi.fn(async () => [{ id: 7, title: '教学计划' }])
		const article = await resolveTarget({ page: 'note', subject: '教教学计划' }, data)
		expect(article.prompt).toBe('choose')
		expect(article.choices).toMatchObject([{ route: { params: { noteId: 7 } } }])
	})

	it('uses column order, never guesses an adjacent column at a boundary and asks about duplicate names', () => {
		const columns = [
			{ id: 6, title: 'Review' },
			{ id: 2, title: 'Review' },
			{ id: 1, title: 'Finished' },
		]
		const choose = resolveColumn({ kind: 'column', name: 'Review' }, columns)
		expect(choose.prompt).toBe('choose')
		expect(choose.choices).toHaveLength(2)
		expect(resolveColumn({ kind: 'column', name: 'Fin' }, columns).prompt).toBe('choose')
		expect(resolveColumn({ kind: 'column', move: 'next' }, columns, 6).choices[0]).toMatchObject({
			column: 2,
		})
		expect(resolveColumn({ kind: 'column', index: 2 }, columns).choices[0]).toMatchObject({ column: 1 })
		expect(resolveColumn({ kind: 'column', move: 'last' }, columns).choices[0]).toMatchObject({ column: 1 })
		expect(resolveColumn({ kind: 'column', move: 'next' }, columns, 1).choices).toEqual([])
		expect(resolveColumn({ kind: 'column', move: 'next' }, columns, 4).choices).toEqual([])
	})

	it('offers close names for confirmation without guessing or opening a project', async () => {
		const data = library([project(6, '研究计划'), project(7, '研究规划'), project(8, 'Fieldwork')])
		const result = await resolveTarget({ page: 'board', subject: '研究计画' }, data)
		expect(result.prompt).toBe('project')
		expect(result.choices).toMatchObject([{ projectId: 6, label: '研究计划' }])
		expect((await resolveTarget({ page: 'versions', subject: '研究企划' }, data)).choices).toHaveLength(2)
		expect((await resolveTarget({ page: 'gantt', subject: 'Fieldwrk' }, data)).prompt).toBe('project')
		expect((await resolveTarget({ page: 'project', subject: 'Fieldworkk' }, data)).prompt).toBe('project')
		expect(
			(await resolveTarget({ page: 'board', subject: '研究', current: false }, data)).choices,
		).toHaveLength(2)
		expect((await resolveTarget({ page: 'project', subject: '研究计划' }, data)).prompt).toBeUndefined()
		expect(data.views).not.toHaveBeenCalled()
	})

	it('never invents a numeric, short or unrelated match or broadens a scoped task search', async () => {
		const data = library([project(6, 'Class 2'), project(7, '三班'), project(8, '研究计划')])
		for (const subject of ['Class 1', '二班', '编号7号', 'Research', '别的计划']) {
			expect((await resolveTarget({ page: 'board', subject }, data)).choices).toEqual([])
		}
		const task = await resolveTarget({ page: 'task', subject: '作业', inProject: '研究计画' }, data)
		expect(task.prompt).toBe('project')
		expect(data.documents).not.toHaveBeenCalled()
		expect(task.choices[0]).toMatchObject({ projectId: 8 })
	})

	it('keeps task lookups in the named project even after refining a partial title', async () => {
		const data = library([project(6, 'Research Lab'), project(7, 'Research Office')])
		const target = { page: 'task' as const, subject: '编号三十二', inProject: 'Research' }
		const result = await resolveTarget(target, data)
		expect(result.choices).toHaveLength(2)
		expect(data.documents).not.toHaveBeenCalled()
		await resolveTarget(refineProject(result.narrowProject!, 'Research Lab'), data)
		expect(data.documents).toHaveBeenCalledExactlyOnceWith('task', '编号三十二', 32, 6)
		await resolveTarget(refineProject(target, 'Missing'), data)
		expect(data.documents).toHaveBeenCalledOnce()
	})

	it('can narrow down more than twelve projects without losing the requested view', async () => {
		const data = library(Array.from({ length: 20 }, (_, i) => project(i + 1, 'Lab ' + (i + 1))))
		const result = await resolveTarget({ page: 'board' }, data)
		expect(result.choices).toHaveLength(12)
		expect(result.prompt).toBe('more')
		const last = await resolveTarget(refineProject(result.narrowProject!, 'Lab 19'), data)
		expect(last.choices[0]).toMatchObject({ route: { params: { projectId: 19, viewId: 35 } } })
	})
	it('does not request a private resource for a static destination', async () => {
		const data = library()
		const result = await resolveTarget({ page: 'mcp' }, data)
		expect(result.choices[0]).toMatchObject({ route: { name: 'user.settings.ai', query: { tab: 'mcp' } } })
		expect(data.projects).not.toHaveBeenCalled()
		expect(data.documents).not.toHaveBeenCalled()
		expect(data.spaces).not.toHaveBeenCalled()
	})

	it('uses real view IDs, prioritizes exact names, and never opens a different view on failure', async () => {
		const first = project(6, 'Research')
		const other = project(9, 'Research A')
		const data = library([first, other])
		const matched = await resolveTarget({ page: 'board', subject: 'research' }, data)
		expect(matched.choices[0]).toMatchObject({
			route: {
				name: 'project.view',
				params: { projectId: 6, viewId: 35 },
			},
		})
		expect(matched.prompt).toBeUndefined()
		expect(data.views).not.toHaveBeenCalled()
		const absent = await resolveTarget({ page: 'table', subject: 'Research' }, data)
		expect(absent.prompt).toBe('noView')
		expect(absent.choices[0]).toMatchObject({ route: { name: 'project.index' } })
		const partial = await resolveTarget({ page: 'project', subject: 'search A' }, data)
		expect(partial.prompt).toBe('project')
		expect(partial.choices).toHaveLength(1)
	})

	it('checks candidates again at selection, and does not fall back after permissions change', async () => {
		const rows = [project(3, 'Class'), project(17, 'Class')]
		const data = library(rows)
		const request = { page: 'board' as const, subject: 'Class' }
		const initial = await resolveTarget(request, data)
		expect(initial.prompt).toBe('project')
		expect(initial.choices).toHaveLength(2)
		expect(initial.choices[1]).toMatchObject({ projectId: 17 })
		rows.pop()
		const denied = await resolveTarget(request, data, 17)
		expect(denied.prompt).toBe('noMatch')
		expect(denied.choices).toEqual([])
	})

	it('keeps current-project commands local to the current route', async () => {
		const data = library([project(4, 'Class')])
		expect((await resolveTarget({ page: 'versions', current: true }, data)).prompt).toBe('project')
		data.currentProject = 4
		const active = await resolveTarget({ page: 'versions', current: true }, data)
		expect(active.choices[0]).toMatchObject({ route: { name: 'project.versions', params: { projectId: 4 } } })
		const missing = await resolveTarget({ page: 'board', subject: '#623' }, data)
		expect(missing.choices).toEqual([])
	})

	it('asks about multiple boards and only queries missing view data for a chosen project', async () => {
		const first = project(8, 'Fieldwork')
		first.views = []
		const data = library([first])
		data.views = vi.fn(async () => [
			{ id: 8, view_kind: 'kanban' as const },
			{ id: 22, view_kind: 'kanban' as const },
		])
		const match = await resolveTarget({ page: 'board', subject: 'Fieldwork' }, data)
		expect(data.views).toHaveBeenCalledExactlyOnceWith(8)
		expect(match.prompt).toBe('view')
		expect(match.choices).toHaveLength(2)
	})

	it('does not guess between Compass spaces or silently use the first one', async () => {
		const data = library()
		expect((await resolveTarget({ page: 'journal' }, data)).prompt).toBe('noSpace')
		data.spaces = async () => [
			{ id: 4, title: 'Private' },
			{ id: 8, title: 'Colleagues' },
		]
		expect((await resolveTarget({ page: 'journal' }, data)).prompt).toBe('space')
		data.currentSpace = 8
		const here = await resolveTarget({ page: 'journal' }, data)
		expect(here.choices[0]).toMatchObject({
			route: {
				name: 'compass.space',
				params: { spaceId: 8 },
				query: { kind: 'note' },
				hash: '#compass-library',
			},
		})
		const named = await resolveTarget({ page: 'principle', subject: 'private' }, data)
		expect(named.choices[0]).toMatchObject({ route: { params: { spaceId: 4 } } })
	})

	it('does not use a supplied task number or a full-text match without a matching, readable task', async () => {
		const data = library()
		data.documents = vi.fn(async () => ({
			items: [{ id: 4, title: 'Class one' }],
			more: false,
		}))
		expect((await resolveTarget({ page: 'task', subject: '#42' }, data)).choices).toEqual([])
		expect((await resolveTarget({ page: 'task', subject: 'secret' }, data)).choices).toEqual([])
		expect((await resolveTarget({ page: 'task', subject: '#4' }, data)).choices[0]).toMatchObject({
			route: { name: 'task.detail', params: { id: 4 } },
		})
		expect((await resolveTarget({ page: 'note', subject: 'Class' }, data)).prompt).toBe('choose')
		expect((await resolveTarget({ page: 'note' }, data)).prompt).toBe('needName')
	})

	it('does not pick an exact item if the search is incomplete', async () => {
		const data = library()
		data.documents = async () => ({ items: [{ id: 1, title: 'Class' }], more: true })
		expect((await resolveTarget({ page: 'task', subject: 'Class' }, data)).prompt).toBe('more')
	})

	it('keeps project dates and activity filters in named routes', async () => {
		const data = library([project(8, 'Fieldwork')])
		const { choices } = await resolveTarget(
			{ page: 'calendar', subject: 'Fieldwork', date: today, view: 'day' },
			data,
		)
		expect(choices[0]).toMatchObject({
			route: { name: 'calendar', query: { date: today, project: '8', view: 'day' } },
		})
		const result = await resolveTarget({ page: 'lifecycle', year: 2025 }, data)
		expect(result.choices[0]).toMatchObject({
			route: { name: 'projects.history', query: { tab: 'lifecycle', year: '2025' } },
		})
	})
})

describe('interpretation is data, never a URL', () => {
	it.each([
		'unknown',
		'/tasks/6',
		'//example.org',
		'__proto__',
		'toString',
		'constructor',
		'project.settings.delete',
	])('refuses non-destination %s', (page) => {
		expect(isDestination(page)).toBe(false)
		expect(suggestedTargets({ intent: { page: page as 'drive' } }, 'anything', today)).toEqual([])
	})

	it('only accepts verbatim names and validated calendar values', () => {
		expect(groundedName('Handout 12', ['Hand Out １２, today'])).toBe(true)
		expect(groundedName('class', ['Classroom or Class'])).toBe(true)
		expect(groundedName('Lab 12', ['Lab 123'])).toBe(false)
		expect(groundedName('23', ['Lab 123'])).toBe(false)
		expect(groundedName('Room', ['Classroom'])).toBe(false)
		expect(groundedName('North Harbor', ['North\nHarbor'])).toBe(false)
		expect(suggestedTargets({ intent: { page: 'board', subject: 'Secret' } }, 'Research', today)).toEqual([])
		expect(suggestedTargets({ intent: { page: 'board', period: 'today' } }, 'Research', today)).toEqual([])
		expect(
			suggestedTargets({ intent: { page: 'calendar', period: '__proto__' as 'today' } }, 'a day', today),
		).toEqual([])
		expect(
			suggestedTargets({ intent: { page: 'calendar', view: 'random' as 'day' } }, 'a day', today),
		).toEqual([])
		expect(suggestedTargets({ intent: { page: 'board', subject: 'Class' } }, 'class', today)).toEqual([
			{ page: 'board', subject: 'Class' },
		])
		expect(suggestedTargets({ intent: { page: 'calendar', period: 'today' } }, 'tomorrow', today)).toEqual([
			{ page: 'calendar', date: '2026-12-21', view: 'day' },
		])
	})

	it('exposes an alternative only as a named choice', () => {
		const request = { intent: { page: 'notes' as const }, suggest_only: true, alternative: 'drive' }
		expect(suggestedTargets(request, 'a page', today)).toEqual([{ page: 'notes' }, { page: 'drive' }])
		expect(suggestedTargets({ ...request, alternative: 'constructor' }, 'a page', today)).toEqual([
			{ page: 'notes' },
		])
	})
})

describe('recognition recovery', () => {
	it('only suggests a similar-sounding page for unqualified names after checking accessible projects', async () => {
		const exact = await resolveUnqualified('王盘', library([project(3, '王盘')]))
		expect(exact.prompt).toBeUndefined()
		expect(exact.choices).toMatchObject([{ page: 'project' }])
		const guess = await resolveUnqualified('王盘', library())
		expect(guess.prompt).toBe('choose')
		expect(guess.choices).toEqual([{ page: 'drive', target: { page: 'drive' } }])
		expect((await resolveUnqualified('比记', library())).choices).toMatchObject([{ page: 'notes' }])
		expect((await resolveUnqualified('日历3', library())).choices).toEqual([])
		expect((await resolveTarget({ page: 'project', subject: '王盘' }, library())).choices).toEqual([])
	})

	it('offers Mandarin homophones as choices and never guesses a numbered class', async () => {
		const data = library([project(4, '星海'), project(5, '心海'), project(9, '星海二班')])
		const found = await resolveTarget({ page: 'board', subject: '星骸' }, data)
		expect(found.prompt).toBe('project')
		expect(found.choices).toMatchObject([{ projectId: 4, label: '星海' }])
		const sameSounds = await resolveTarget({ page: 'project', subject: '星孩' }, data)
		expect(sameSounds.prompt).toBe('project')
		expect(sameSounds.choices).toHaveLength(1)
		expect((await resolveTarget({ page: 'project', subject: '星骸三班' }, data)).choices).toEqual([])
	})
	it('keeps task and project names separate even if the spoken words contain spaces', () => {
		const input = 'Show Hand Out in the North Harbor project'
		const intent = { page: 'task' as const, subject: 'Handout', in_project: 'North Harbor' }
		expect(suggestedTargets({ intent, suggest_only: false }, input, today)).toMatchObject([
			{ page: 'task', inProject: 'North Harbor', subject: 'Handout' },
		])
		expect(
			suggestedTargets({ intent: { ...intent, in_project: 'Unsaid' }, suggest_only: false }, input, today),
		).toEqual([])
		expect(
			suggestedTargets({ intent: { ...intent, current_project: true }, suggest_only: false }, input, today),
		).toEqual([])
	})
})

describe('child locations from the assistant stay attached to their resource', () => {
	it('carries a child through choices and rejects ungrounded or cross-surface actions', async () => {
		const text = 'Review lane in North Harbor'
		const intent = { page: 'board', subject: 'North Harbor', column: 'Review' } as const
		const targets = suggestedTargets({ intent }, text, today)
		expect(targets).toEqual([
			{
				page: 'board',
				subject: 'North Harbor',
				focus: { kind: 'column', name: 'Review' },
			},
		])
		const found = await resolveTarget(targets[0], library([project(6, 'North Harbor')]))
		expect(found.choices[0].focus).toEqual(targets[0].focus)
		expect(suggestedTargets({ intent: { ...intent, column: 'not-spoken' } }, text, today)).toEqual([])
		expect(suggestedTargets({ intent: { ...intent, section: 'preview' } }, text, today)).toEqual([])
		expect(suggestedTargets({ intent: { page: 'notes', section: 'preview' } }, text, today)).toEqual([])
		expect(
			suggestedTargets({ intent: { page: 'note', subject: 'Review', section: 'preview' } }, text, today),
		).toEqual([{ page: 'note', subject: 'Review', focus: { kind: 'noteSection', section: 'preview' } }])
	})
})

describe('speech recognition repairs never skip review', () => {
	it('only offers a whole title after a stutter and prefers genuine repeats', async () => {
		const phrase = { page: 'board', subject: '研究研究计划' } as const
		const base = project(3, '研究计划')
		const result = await resolveTarget(phrase, library([base]))
		expect(result.prompt).toBe('project')
		expect(result.choices).toMatchObject([{ projectId: 3 }])
		const repeated = await resolveTarget(phrase, library([base, project(4, '研究研究计划')]))
		expect(repeated.prompt).toBeUndefined()
		expect(repeated.choices).toMatchObject([{ route: { params: { projectId: 4 } } }])
		for (const [source, heard] of [
			['实验室三班', '实验室三三班'],
			['研究计划9', '研究研究计划9'],
			['研究计划', '研究其他计划'],
			['班会', '班会班会'],
		]) {
			expect(
				(await resolveTarget({ page: 'project', subject: heard }, library([project(5, source)]))).choices,
			).toHaveLength(0)
		}
		expect(
			resolveColumn({ kind: 'column', name: '课堂课堂准备' }, [{ id: 7, title: '课堂准备' }]),
		).toMatchObject({
			prompt: 'choose',
			choices: [{ column: 7 }],
		})
	})
})
