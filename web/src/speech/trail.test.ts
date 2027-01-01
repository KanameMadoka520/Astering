import { afterEach, describe, expect, it, vi } from 'vitest'
import { parentLocation, returnPath, VoiceTrail } from './trail'

const origin = 'https://example.test'
const link = (address: string) => new URL(address, origin)

describe('voice return destination', () => {
	afterEach(() => vi.unstubAllGlobals())
	it.each([
		'https://other.test/notes',
		'//other.test/',
		'https://lumen@example.test/notes',
		'/notes?access_token=secret',
		'/drive?search=image&access_token=secret',
		'/drive?origin=__proto__',
		'/wellness?day=2026-02-29&entry=21',
		'/wellness?day=2026-12-29&entry=21&tab=settings',
		'/ai?source=external',
		'/ai#share-auth-token=secret',
		'/calendar?date=%0a',
		'/user/login?redirect=/notes',
		'/user/settings/password-update',
		'/projects/3/settings/delete',
		'/projects/3/8#file-9',
		'/projects/3/8?task=7&task=8#file-9',
		'/projects/3/8?task=0#file-9',
		'/notes/2?next=https%3A%2F%2Fother.test',
		'/calendar?view=' + 'a'.repeat(2200),
		'/register',
	])('does not replay %s', (path) => {
		expect(returnPath(link(path), origin)).toBeUndefined()
	})
	it.each([
		'/',
		'/projects/14/24?bucket=71',
		'/calendar?view=day&at=11%3A30&important=1&zoom=145',
		'/compass/spaces/1?kind=action#compass-library',
		'/tasks/3#comment-4',
		'/notes/9?segment=3',
		'/user/settings/push',
		'/wellness?tab=sleep&day=2026-12-29',
		'/wellness?day=2026-12-29&entry=21',
		'/drive?origin=wellness',
		'/notes?scope=incoming',
		'/drive?view=team&project=3&type=video&file=45&search=%E5%AE%8B%E4%BD%93',
		'/tasks/42#file-45',
		'/projects/3/8?task=42#file-45',
		'/ai?source=drive',
	])('uses an internal link to the same destination %s', (path) => {
		expect(returnPath(link(path), origin)).toBe(path)
	})
	it('forgets the previous destination on identity change, close and unsafe pages', () => {
		vi.stubGlobal('location', { origin })
		const a = new AbortController(),
			b = new AbortController()
		const trail = new VoiceTrail()
		const project = link('/projects/7/35')
		const today = link('/calendar?view=day')
		const notes = link('/notes')
		trail.visit(project, a.signal)
		trail.visit(today, a.signal)
		trail.visit(today, a.signal)
		expect(trail.previous(today, a.signal)).toBe('/projects/7/35')
		expect(trail.previous(notes, a.signal)).toBeUndefined()
		expect(trail.previous(today, b.signal)).toBeUndefined()
		trail.visit(today, b.signal)
		expect(trail.previous(today, b.signal)).toBeUndefined()
		trail.visit(link('/notes?token=hidden'), b.signal)
		expect(trail.previous(link('/login'), b.signal)).toBeUndefined()
		trail.visit(notes, b.signal)
		expect(trail.previous(notes, b.signal)).toBeUndefined()
		trail.visit(today, b.signal)
		expect(trail.previous(today, b.signal)).toBe('/notes')
		b.abort()
		expect(trail.previous(today, b.signal)).toBeUndefined()
	})
	it('preserves filtered Drive and Notes URLs with an explicitly chosen parent', () => {
		const filtered = '/drive?view=team&type=image&project=7&search=outline'
		expect(parentLocation(link(filtered + '&file=3'), origin)).toBe(filtered)
		expect(parentLocation(link('/drive?origin=wellness'), origin)).toBe('/drive')
		expect(parentLocation(link('/wellness?day=2026-12-29&entry=21'), origin)).toBe('/wellness?day=2026-12-29')
		expect(parentLocation(link('/tasks/42#file-45'), origin)).toBe('/tasks/42')
		expect(returnPath(link('/drive#file-45'), origin)).toBeUndefined()
		expect(parentLocation(link('/projects/3/8?task=42#file-45'), origin)).toBe('/projects/3/8')
		expect(parentLocation(link('/notes/9?scope=incoming&page=2&segment=13&section=transcript'), origin)).toBe(
			'/notes?scope=incoming&page=2',
		)
		expect(parentLocation(link('/ai?source=external&panel=preferences'), origin)).toBeUndefined()
		expect(parentLocation(link('/compass/spaces/7?kind=action#compass-library'), origin)).toBe(
			'/compass/spaces/7',
		)
	})

	it('moves back and forward without losing exact filters or making a branch on a declined leave guard', () => {
		vi.stubGlobal('location', { origin })
		const trail = new VoiceTrail()
		const account = new AbortController().signal
		const filtered = link('/drive?view=team&project=7&type=image&file=8')
		const next = link('/notes?scope=shared')
		trail.visit(filtered, account)
		trail.visit(next, account)
		const blocked = vi.fn(() => false)
		expect(trail.move(next, account, 'back', blocked)).toBe('stayed')
		expect(trail.previous(next, account)).toBe(filtered.pathname + filtered.search)
		expect(trail.destination(next, account, 'forward')).toBeUndefined()
		const allowed = vi.fn(() => true)
		expect(trail.move(next, account, 'back', allowed)).toBe('moved')
		trail.visit(filtered, account)
		expect(trail.move(filtered, account, 'forward', allowed)).toBe('moved')
		expect(allowed.mock.calls).toEqual([[filtered.pathname + filtered.search], ['/notes?scope=shared']])
	})

	it('updates a replaced location and drops forward locations after a new visit', () => {
		vi.stubGlobal('location', { origin })
		const trail = new VoiceTrail()
		const account = new AbortController().signal
		const calendar = link('/calendar')
		const project = link('/projects/7')
		const canonical = link('/projects/7/35')
		const notes = link('/notes')
		trail.visit(calendar, account)
		trail.visit(project, account)
		trail.visit(canonical, account, true)
		expect(trail.previous(canonical, account)).toBe('/calendar')
		trail.move(canonical, account, 'back', () => true)
		expect(trail.destination(calendar, account, 'forward')).toBe('/projects/7/35')
		trail.visit(notes, account)
		expect(trail.destination(notes, account, 'forward')).toBeUndefined()
	})
})
