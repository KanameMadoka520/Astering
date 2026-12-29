import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import { readingEntry, rememberedReading, rememberReading } from './reading-position'

const position = { index: 669, turn: 'synthetic-turn-670', top: -32.25 }
const asSession = (life = new AbortController()) => ({ signal: life.signal }) as Session

afterEach(() => vi.unstubAllGlobals())

describe('reading position', () => {
	it('adds only an opaque key to the active history entry and retains existing navigation state', () => {
		const history = { state: { asteringIndex: 7 }, replaceState: vi.fn() }
		history.replaceState.mockImplementation((value) => {
			history.state = value
		})
		vi.stubGlobal('history', history)
		const key = readingEntry()
		expect(key).toMatch(/^\d+\.\d+$/)
		rememberReading(asSession(), key!, 'synthetic-chat', position)
		expect(readingEntry()).toBe(key)
		expect(history.state).toEqual({ asteringIndex: 7, asteringReadingEntry: key })
		expect(history.replaceState).toHaveBeenCalledOnce()
	})

	it('still permits navigation when history writes are disallowed', () => {
		vi.stubGlobal('history', {
			state: null,
			replaceState: () => {
				throw new Error('unavailable')
			},
		})
		expect(readingEntry()).toBeUndefined()
	})

	it('never restores a different chat, login or logged-out session', () => {
		const life = new AbortController()
		const owner = asSession(life)
		rememberReading(owner, 'page', 'A', position)
		expect(rememberedReading(owner, 'page', 'A')).toEqual(position)
		expect(rememberedReading(owner, 'page', 'B')).toBeUndefined()
		expect(rememberedReading(asSession(), 'page', 'A')).toBeUndefined()
		life.abort()
		expect(rememberedReading(owner, 'page', 'A')).toBeUndefined()
	})

	it('keeps the most recent twelve entries and forgets a page after returning to live messages', () => {
		const owner = asSession()
		for (let i = 0; i < 12; i++) rememberReading(owner, String(i), 'A', position)
		rememberReading(owner, '0', 'A', { ...position, top: -1 })
		rememberReading(owner, '12', 'A', position)
		expect(rememberedReading(owner, '1', 'A')).toBeUndefined()
		expect(rememberedReading(owner, '0', 'A')?.top).toBe(-1)
		rememberReading(owner, '0', 'A')
		expect(rememberedReading(owner, '0', 'A')).toBeUndefined()
	})
})
