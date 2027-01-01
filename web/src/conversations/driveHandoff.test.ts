import { afterEach, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import { stageDriveFiles, takeDriveFiles } from './driveHandoff'

function account() {
	const controller = new AbortController()
	const session = { signal: controller.signal, check: () => controller.signal.throwIfAborted() } as Session
	return { session, end: () => controller.abort() }
}
afterEach(() => vi.useRealTimers())

it('keeps reference handoffs account-local, unique and usable once', () => {
	const alice = account()
	const bob = account()
	const files = [12, 14, 12]
	stageDriveFiles(alice.session, files)
	files.push(23)
	expect(takeDriveFiles(bob.session)).toBeUndefined()
	expect(takeDriveFiles(alice.session)).toEqual([12, 14])
	expect(takeDriveFiles(alice.session)).toBeUndefined()
})

it('removes expired, abandoned and replaced offers without affecting another account', () => {
	vi.useFakeTimers()
	const alice = account()
	const bob = account()
	const first = stageDriveFiles(alice.session, [12])
	stageDriveFiles(bob.session, [34])
	stageDriveFiles(alice.session, [14])
	first()
	expect(takeDriveFiles(alice.session)).toEqual([14])
	stageDriveFiles(alice.session, [15])
	alice.end()
	expect(takeDriveFiles(alice.session)).toBeUndefined()
	vi.advanceTimersByTime(60_000)
	expect(takeDriveFiles(bob.session)).toBeUndefined()
	expect(() => stageDriveFiles(bob.session, [0])).toThrow(RangeError)
	expect(() =>
		stageDriveFiles(
			bob.session,
			Array.from({ length: 17 }, (_, i) => i + 1),
		),
	).toThrow(RangeError)
})
