import { describe, it, expect, vi, afterAll } from 'vitest'
import { canTransfer, inviteURL, ownerFilter } from './service'
vi.hoisted(() => vi.stubGlobal('location', new URL('https://example.test/')))
afterAll(() => vi.unstubAllGlobals())
describe('owner filters and invitation URL validation', () => {
	it('excludes bot, inactive, accidental current owner and missing identities', () => {
		for (const item of [
			{ status: 0, bot_owner_id: 4, id: 8 },
			{ id: 4, status: 0 },
			{ id: 7, status: 1 },
			{ id: 7, status: 2 },
			{ id: 7, status: 3 },
			{ status: 0 },
		]) {
			expect(canTransfer(item, 4)).toBe(false)
		}
		expect(canTransfer({ id: 9, status: 0 }, 4)).toBe(true)
		expect(ownerFilter('')).toBeUndefined()
		expect(ownerFilter('30')).toBe(30)
		for (const raw of ['+7', '0', '0xFF', '9007199254740993', '2e1', '0.1'])
			expect(ownerFilter(raw)).toBeNull()
	})
	it('keeps secrets in the registration fragment and refuses partial or injected links', () => {
		const token = 'synthetic-invitation-01'
		const url = new URL(inviteURL(token))
		expect(url.href).toBe('https://example.test/register#invite-link=' + token)
		expect(url.search).toBe('')
		for (const bad of [undefined, '', 'short', 'second=link&loading', '/unexpected/path', 'a'.repeat(513)])
			expect(() => inviteURL(bad)).toThrow()
	})
})
