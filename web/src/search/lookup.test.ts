import { describe, it, expect } from 'vitest'
import { matchingProjects, lookup, shortcuts, directorySearch } from './lookup'
import { guides, position } from './guides'
import { progressKey } from './progress'
describe('search inventory and tour targets', () => {
	it('distinguishes shortcut modes and literal filters', () => {
		expect(lookup(' +景区', 'all', 'vikunja')).toEqual({ scope: 'projects', text: '景区' })
		expect(lookup('+逐浪', 'tasks', 'vikunja')).toEqual({ scope: 'tasks', text: '+逐浪' })
		expect(lookup('*"快速 进展"', 'all', 'vikunja')).toEqual({ scope: 'labels', text: '快速 进展' })
		expect(lookup('#521', 'all', 'vikunja')).toEqual({ scope: 'all', text: '#521' })
		expect(lookup('#Roadmap', 'all', 'todoist')).toEqual({ scope: 'projects', text: 'Roadmap' })
		expect(lookup('+ops', 'all', 'todoist')).toEqual({ scope: 'teams', text: 'ops' })
		expect(lookup('@bug', 'all', 'todoist')).toEqual({ scope: 'labels', text: 'bug' })
	})
	it('checks team and label names only for unscoped first-page text', () => {
		const all = (value: string, page = 1) => directorySearch(lookup(value, 'all', 'vikunja'), page)
		expect(all('星图')).toBe(true)
		expect(all('星图', 2)).toBe(false)
		for (const text of ['', ' ', '#258', 'NIGHT-3', '+水', '*陆', '@李']) expect(all(text)).toBe(false)
		expect(directorySearch(lookup('地球', 'tasks', 'vikunja'), 1)).toBe(false)
	})
	it('paginates 10,000 projects without copying all rows into the DOM', () => {
		const projects = Array.from({ length: 10000 }, (_, i) => ({
			id: i + 1,
			title: '数据 ' + (i + 1),
			identifier: 'G' + (i + 1),
		}))
		expect(matchingProjects(projects, '数据').rows).toHaveLength(20)
		const end = matchingProjects(projects, '数据', undefined, 500)
		expect(end.more).toBe(false)
		expect(end.rows.at(-1)?.href).toBe('/projects/10000')
		expect(matchingProjects(projects, 'g9914').rows[0].title).toBe('数据 9914')
	})
	it('sends commands only to explicit in-app destinations or user-reviewed forms', () => {
		for (const id of ['zh-CN', 'en'] as const)
			for (const item of shortcuts(id)) {
				if (item.kind === 'jump') expect(item.href).toMatch(/^\/[a-z][a-z/-]*$/)
				else expect(['new', 'help']).toContain(item.kind)
			}
	})
	it('isolates guide progress and names all legacy topics in both languages', () => {
		expect(progressKey('/api', 2)).not.toBe(progressKey('/api', 3))
		expect(progressKey('https://host.test/api', 2)).not.toBe(progressKey('/api', 2))
		expect(Object.values(guides).map((a) => a.length)).toEqual([9, 7, 6])
		for (const item of Object.values(guides).flat()) {
			expect(item.title.every(Boolean)).toBe(true)
			expect(item.copy.every(Boolean)).toBe(true)
		}
	})
	it('keeps content on screen even when the target is taller than the free space', () => {
		for (const width of [320, 390, 1366])
			for (const anchor of [
				null,
				{ top: 5, bottom: 635, left: 0, right: 240 },
				{ top: 314, bottom: 360, left: 0, right: 120 },
			]) {
				const spot = position(anchor, width, 640, 296, 300)
				expect(spot.x).toBeGreaterThanOrEqual(10)
				expect(spot.x + 296).toBeLessThanOrEqual(width - 10)
				expect(spot.y).toBeGreaterThanOrEqual(10)
				expect(spot.y + 300).toBeLessThanOrEqual(630)
			}
	})
})
