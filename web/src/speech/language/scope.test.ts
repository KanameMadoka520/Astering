import { describe, expect, it } from 'vitest'
import { currentProject, preferencesInPlace } from './scope'

describe('opening Arona preferences from a voice command', () => {
	const chat = '5747d5e0-3d49-47a1-b87f-ccccddddefa0'
	const open = (path: string) => preferencesInPlace(new URL(path, 'https://example.test'))
	it('keeps only the active conversation and project, including on an edited URL', () => {
		const target = open('/ai?source=voice&project=13&chat=' + chat + '&extra=value#private')
		expect(target?.href).toBe('https://example.test/ai?chat=' + chat + '&project=13&panel=preferences')
		expect(open('/ai?panel=anything')?.search).toBe('?panel=preferences')
		expect(open('/ai?project=13')?.search).toBe('?project=13&panel=preferences')
	})
	it.each([
		'/notes?chat=' + chat,
		'/ai?chat=' + chat + '&chat=' + chat,
		'/ai?chat=../../users',
		'/ai?chat=',
		'/ai?chat=' + chat + '&project=1&project=2',
		'/ai?project=+1',
	])('does not silently replace an ambiguous or unrelated conversation at %s', (path) => {
		expect(open(path)).toBeUndefined()
	})
})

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
