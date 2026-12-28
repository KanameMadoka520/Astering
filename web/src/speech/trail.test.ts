import { afterEach, describe, expect, it, vi } from 'vitest'
import { returnPath, VoiceTrail } from './trail'

const origin = 'https://example.test'
const link = (address: string) => new URL(address, origin)

describe('voice return destination', () => {
	afterEach(() => vi.unstubAllGlobals())
	it.each([
		'https://other.test/notes',
		'//other.test/',
		'https://lumen@example.test/notes',
		'/notes?access_token=secret',
		'/ai#share-auth-token=secret',
		'/calendar?date=%0a',
		'/user/login?redirect=/notes',
		'/user/settings/password-update',
		'/projects/3/settings/delete',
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
})
