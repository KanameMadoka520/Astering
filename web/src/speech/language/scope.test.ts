import { describe, expect, it } from 'vitest'
import { currentProject } from './scope'

describe('voice project context', () => {
	it.each(['ai', 'calendar', 'history'])('reads one positive project from %s', (name) => {
		const url = new URLSearchParams('project=64&chat=1024')
		expect(currentProject({ name }, url)).toBe(64)
	})
	it.each([
		'',
		'project',
		'project=0',
		'project=-1',
		'project=+9',
		'project=2.5',
		'project=2e3',
		'project=00',
		'project=03',
		'project=4&project=4',
		'project=7&project=8',
		'project=9007199254740992',
		'project=1%2Fsettings',
		'x=1',
	])('rejects ambiguous or malformed values %s', (query) => {
		expect(currentProject({ name: 'calendar' }, new URLSearchParams(query))).toBeUndefined()
	})
	it('never replaces the project of a real view or infers one for an unrelated page', () => {
		const params = new URLSearchParams('project=2')
		expect(currentProject({ name: 'board', project: 6 }, params)).toBe(6)
		expect(currentProject({ name: 'share', project: 6 }, params)).toBe(6)
		expect(currentProject({ name: 'board', project: -1 }, params)).toBeUndefined()
		expect(currentProject({ name: 'notes' }, params)).toBeUndefined()
	})
})
