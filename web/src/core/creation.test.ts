import { afterEach, describe, expect, it, vi } from 'vitest'
import { creationKey, creationTimeRemaining, startCreationWindow } from './creation'

afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

describe('creation receipts', () => {
	it('uses the browser UUID implementation when available', () => {
		const key = '24806aa5-edd2-4277-b836-e339257c7cd6'
		const randomUUID = vi.fn(() => key)
		const getRandomValues = vi.fn()
		vi.stubGlobal('crypto', { randomUUID, getRandomValues })
		expect(creationKey()).toBe(key)
		expect(randomUUID).toHaveBeenCalledOnce()
		expect(getRandomValues).not.toHaveBeenCalled()
	})

	it('encodes a UUID v4 with the RFC variant when randomUUID is unavailable', () => {
		const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(255))
		vi.stubGlobal('crypto', { getRandomValues })
		expect(creationKey()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff')
		expect(getRandomValues.mock.calls[0]?.[0]).toHaveLength(16)
		expect(getRandomValues).toHaveBeenCalledOnce()
	})

	it('does not extend the window across suspension or clock corrections', () => {
		const wall = vi.spyOn(Date, 'now').mockReturnValue(1_200_000)
		const elapsed = vi.spyOn(performance, 'now').mockReturnValue(100)
		const attempt = startCreationWindow()
		expect(creationTimeRemaining(attempt)).toBe(600_000)
		elapsed.mockReturnValue(300_100)
		expect(creationTimeRemaining(attempt)).toBe(300_000)
		wall.mockReturnValue(1_800_001)
		expect(creationTimeRemaining(attempt)).toBe(-1)
		wall.mockReturnValue(599_999)
		expect(creationTimeRemaining(attempt)).toBe(-1)
		wall.mockReturnValue(1_200_000)
		elapsed.mockReturnValue(600_100)
		expect(creationTimeRemaining(attempt)).toBe(0)
	})
})
