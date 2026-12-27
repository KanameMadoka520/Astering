import { describe, it, expect } from 'vitest'
import type { Session } from '../core/session'
import { categoryIndex } from './categoryIndex'
const key = 'x-astering-drive-index'
const headers = (version: string) => new Headers({ [key]: version })
const a = 'a'.repeat(64),
	b = 'b'.repeat(64)
const device = () => ({ signal: new AbortController().signal }) as Session

describe('private category index', () => {
	it('pairs late responses with the original snapshot, not another page or identity', () => {
		const session = device()
		const first = categoryIndex(session)
		expect(first.headers[key]).toBe('accept')
		first.complete(headers(a), ['原始'])
		const late = categoryIndex(session)
		expect(late.headers[key]).toBe(a)
		categoryIndex(session).complete(headers(b), ['新'])
		expect(late.complete(headers('unchanged'), [])).toEqual(['原始'])
		expect(categoryIndex(session).headers[key]).toBe(b)
		expect(categoryIndex(device()).headers[key]).toBe('accept')
	})
	it('accepts a legacy server, rejects missing snapshots and ignores incomplete metadata', () => {
		const session = device()
		expect(() => categoryIndex(session).complete(headers('unchanged'), [])).toThrow()
		categoryIndex(session).complete(headers(a), ['已删除'])
		expect(categoryIndex(session).complete(new Headers(), [])).toEqual([])
		expect(categoryIndex(session).headers[key]).toBe('accept')
		categoryIndex(session).complete(headers('bad'), ['partial'])
		expect(categoryIndex(session).headers[key]).toBe('accept')
	})
	it('cannot release a retained name after account switch', () => {
		const abort = new AbortController()
		const session = { signal: abort.signal } as Session
		categoryIndex(session).complete(headers(a), ['原始'])
		const pending = categoryIndex(session)
		abort.abort()
		expect(() => pending.complete(headers('unchanged'), [])).toThrow()
	})
})
