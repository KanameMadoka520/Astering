import { describe, it, expect } from 'vitest'
import { caldav, listing, catalog, preset, permissions, hint, expiry, scopes } from './model'
import { zoned } from '../../views/schedule'
const read = { method: 'GET', path: '/api/v2/tasks' }
const write = { method: 'POST', path: '/api/v2/tasks' }
const rows = catalog({
	tasks: { read_all: read, create: write },
	projects: { read_one: read },
	feeds: { access: { method: 'GET', path: '/api/v2/notifications.atom' } },
})
describe('Personal credentials', () => {
	it('ignores wildcard and unknown query suggestions', () => {
		expect(hint('tasks : read_all ,*:*, user:create,feeds:access,tasks:read_all', rows)).toEqual({
			selected: ['feeds:access', 'tasks:read_all'],
			unknown: 2,
		})
		expect(hint('constructor:prototype', rows).selected).toEqual([])
	})
	it('limits templates to discovered routes', () => {
		expect(preset('readOnly', rows)).toEqual(['projects:read_one', 'tasks:read_all'])
		expect(preset('feed', rows)).toEqual(['feeds:access'])
		expect(preset('none', rows)).toEqual([])
		expect(preset('fullAccess', rows)).toHaveLength(4)
		expect(preset('projects', rows)).not.toContain('tasks:create')
		expect(preset('tasks', rows)).toContain('tasks:create')
	})
	it('includes only explicitly selected actions after filtering', () => {
		const value = permissions(rows, ['tasks:read_all', 'tasks:delete', 'feeds:access', 'feeds:access'])
		expect(value).toEqual({ tasks: ['read_all'], feeds: ['access'] })
		expect(scopes(value)).toEqual(['feeds:access', 'tasks:read_all'])
	})
	it('removes secret material from API and calendar lists', () => {
		for (const input of [
			{ id: 1, token: 'once' },
			{ id: 2, token: 'once', title: 'Feed', owner_id: 1 },
		])
			expect(listing(input)).not.toHaveProperty('token')
	})
	it('validates account-local expiries and rejects ambiguous civil times', () => {
		const clock = zoned('America/New_York')
		const now = Date.parse('2026-03-01T04:00:00Z')
		expect(expiry(clock, '30', '', now)).toBe('2026-03-31T04:00:00.000Z')
		expect(expiry(clock, 'custom', '2026-03-08T02:25', now)).toBeUndefined()
		expect(expiry(clock, 'custom', '2026-03-09T05:30', now)).toBe('2026-03-09T09:30:00.000Z')
		expect(expiry(clock, 'custom', '2025-01-01T12:00', now)).toBeUndefined()
	})
	it('supports same-origin public subpaths and encodes principal names', () => {
		const site = 'https://lab.invalid'
		expect(caldav(site, site + '/portal', '航/海')).toBe(
			site + '/portal/dav/principals/%E8%88%AA%2F%E6%B5%B7/',
		)
		expect(caldav(site, 'https://foreign.invalid/', 'abc')).toBe(site + '/dav/principals/abc/')
		expect(caldav(site, undefined, '..')).toBe(site + '/dav/')
	})
})
