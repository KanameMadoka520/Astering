import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeReview } from './writeReview'

const task: ['duplicate-task', number] = ['duplicate-task', 42]
const project: ['create-project', string, string, number] = [
	'create-project',
	'Private portfolio',
	'SAMPLE',
	12,
]
const storage = new Map<string, string>()

async function login(account = 8, sid = 'private-sid', generation = 1, guest?: number) {
	const { Session } = await import('./session')
	const token = 'fixture.' + btoa(JSON.stringify({ id: account, sid, generation })) + '.fixture'
	return new Session(token, vi.fn(), guest)
}

describe('unconfirmed write review in one tab', () => {
	beforeEach(() => {
		storage.clear()
		vi.stubGlobal('location', { origin: 'https://local.invalid' })
		vi.stubGlobal('sessionStorage', {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => storage.set(key, value),
			removeItem: (key: string) => storage.delete(key),
		})
	})
	afterEach(() => vi.unstubAllGlobals())

	it('reserves an opaque marker before dispatch and recognises the same login after a reload and rotation', async () => {
		const first = await login()
		const original = await writeReview(first, project)
		expect(original.required()).toBe(false)
		expect(storage.size).toBe(0)
		expect(original.begin()).toBe(true)
		expect(original.saved).toBe(true)
		expect([...storage.entries()]).toEqual([
			[expect.stringMatching(/^astering\.review\.v1\.[a-f0-9]{64}$/), '1'],
		])
		first.close()
		const resumed = await login(8, 'private-sid', 2)
		const pending = await writeReview(resumed, project)
		expect(pending.begin()).toBe(false)
		expect(pending.saved).toBe(true)
		expect((await writeReview(resumed, task)).required()).toBe(false)
		for (const change of [
			['create-project', project[1], 'OTHER', 12],
			['create-project', project[1], project[2], 14],
		] as const) {
			expect((await writeReview(resumed, [...change])).required()).toBe(false)
		}
		pending.finish()
		expect(storage.size).toBe(0)
		expect((await writeReview(resumed, project)).required()).toBe(false)
		expect((await writeReview(await login(), project)).begin()).toBe(true)
	})
	it('keeps task IDs and distinct logins independent, including a new login to the same account', async () => {
		const first = await login()
		const inFlight = await writeReview(first, task)
		const second = await writeReview(first, task)
		expect(inFlight.begin()).toBe(true)
		expect(second.begin()).toBe(false)
		expect((await writeReview(await login(), task)).required()).toBe(true)
		expect((await writeReview(first, ['duplicate-task', 43])).required()).toBe(false)
		expect((await writeReview(await login(9), task)).required()).toBe(false)
		expect((await writeReview(await login(8, 'new-login'), task)).required()).toBe(false)
		first.close()
		inFlight.finish()
		expect(storage.size).toBe(1)
		expect(() => second.begin()).toThrow()
		await expect(writeReview(first, task)).rejects.toThrow()
	})
	it('keeps guest and storage-disabled markers in memory only', async () => {
		for (const guest of [7, undefined]) {
			const user = await login(8, 'private-sid', 1, guest)
			if (!guest)
				vi.stubGlobal('sessionStorage', {
					setItem: () => {
						throw new Error('full')
					},
				})
			const mark = await writeReview(user, task)
			expect(mark.begin()).toBe(true)
			expect(mark.saved).toBe(false)
			expect((await writeReview(user, task)).required()).toBe(true)
			expect(storage.size).toBe(0)
			mark.finish()
			expect((await writeReview(user, task)).begin()).toBe(true)
		}
	})
	it('keeps a review until explicit acknowledgement when the tab loses web storage', async () => {
		expect((await writeReview(await login(), task)).begin()).toBe(true)
		const sameLogin = await login()
		const restored = await writeReview(sameLogin, task)
		expect(restored.required()).toBe(true)
		vi.stubGlobal('sessionStorage', undefined)
		expect((await writeReview(sameLogin, task)).begin()).toBe(false)
		restored.finish()
		expect((await writeReview(sameLogin, task)).required()).toBe(false)
	})
	it('never dispatches in the middle of changing sessions', async () => {
		const leaving = await login()
		const operation = writeReview(leaving, task)
		leaving.close()
		await expect(operation).rejects.toThrow()
		expect(storage.size).toBe(0)
	})
})
