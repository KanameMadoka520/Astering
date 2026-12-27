import { describe, expect, it, vi, afterEach } from 'vitest'
import type { Session } from '../core/session'
import { legacyCount, dismissLegacy, recoverText } from './legacyDraft'

const id = '76e20d14-2499-4192-a51d-48836c3fee0e'
const key = (origin = '/api/v2', owner = 76, type = 1, chat = id) =>
	'tcy-ai-draft:' + JSON.stringify([origin, { id: owner, type }, chat])
function harness() {
	const controller = new AbortController()
	const account = { signal: controller.signal, user: { id: 76 } } as Session
	vi.stubGlobal('location', { origin: 'https://synthetic.invalid' })
	const records = new Map<string, string>()
	const read = vi.fn((key: string) => records.get(key) ?? null)
	vi.stubGlobal('sessionStorage', { getItem: read })
	return { controller, account, records, read }
}
afterEach(() => vi.unstubAllGlobals())

describe('selective .81 draft recovery', () => {
	it('only checks exact same-site / normal-account / chat text keys', async () => {
		const { account, records, read } = harness()
		records.set(key('https://other.invalid/api/v2'), 'other site')
		records.set(key('/api/v2', 77), 'other person')
		records.set(key('/api/v2', 76, 2), 'public link')
		records.set(key('/api/v2', 76, 1, ''), 'anonymous draft')
		records.set(key().replace('ai-draft', 'ai-options'), 'do not read')
		expect(legacyCount(account, id)).toBe(0)
		expect(legacyCount(account, '')).toBe(0)
		expect(legacyCount({ signal: account.signal, user: account.user, guest: 79 }, id)).toBe(0)
		expect(read.mock.calls.map((args) => args[0])).toEqual([key(), key('https://synthetic.invalid/api/v2')])
		records.set(key(), 'Old ☀️')
		expect(legacyCount(account, id)).toBe(6)
		const check = vi.fn(async () => ({ id }))
		expect(await recoverText(account, id, 6, check, () => true)).toBe('Old ☀️')
		expect(check).toHaveBeenCalledOnce()
		dismissLegacy(account, id)
		expect(legacyCount(account, id)).toBe(0)
		expect(records.get(key())).toBe('Old ☀️')
	})
	it('ignores ambiguous, oversized or inaccessible old storage', () => {
		const { account, records, read } = harness()
		records.set(key(), 'a'.repeat(12001))
		expect(legacyCount(account, id)).toBe(0)
		records.set(key(), 'one')
		records.set(key('https://synthetic.invalid/api/v2'), 'two')
		expect(legacyCount(account, id)).toBe(0)
		read.mockImplementation(() => {
			throw new Error('unavailable')
		})
		expect(legacyCount(account, id)).toBe(0)
	})
	it('checks fresh permission, current draft and login after reading', async () => {
		const { account, records, controller } = harness()
		records.set(key(), 'old')
		await expect(
			recoverText(
				account,
				id,
				3,
				async () => {
					throw new Error('denied')
				},
				() => true,
			),
		).rejects.toThrow('denied')
		for (const current of [
			{ id: 'different' },
			{ id, compacting: true },
			{ id, turns: [{ status: 'running' as const }] },
			{ id, draft_attachments: [{ id: 'xx' }] },
		]) {
			expect(
				await recoverText(
					account,
					id,
					3,
					async () => current,
					() => true,
				),
			).toBeUndefined()
		}
		let blank = true
		expect(
			await recoverText(
				account,
				id,
				3,
				async () => {
					blank = false
					return { id }
				},
				() => blank,
			),
		).toBeUndefined()
		expect(
			await recoverText(
				account,
				id,
				3,
				async () => {
					records.set(key(), 'new')
					return { id }
				},
				() => true,
			),
		).toBeUndefined()
		expect(
			await recoverText(
				account,
				id,
				3,
				async () => {
					controller.abort()
					return { id }
				},
				() => true,
			),
		).toBeUndefined()
	})
})
