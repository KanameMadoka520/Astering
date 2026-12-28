import { get } from 'svelte/store'
import { describe, expect, it } from 'vitest'
import { CompletionFeedback } from './feedback'

describe('Dashboard confirmations', () => {
	it('counts only successful completions of matching tasks in the same browser session', () => {
		const a = new CompletionFeedback()
		const b = new CompletionFeedback()
		a.confirm(10, { id: 20, done: true })
		a.confirm(10, { id: 10, done: false })
		expect(get(a)).toBeUndefined()
		a.confirm(10, { id: 10, done: true })
		a.confirm(11, { id: 11, done: true, title: 'Private' })
		expect(get(a)).toEqual({ kind: 'finished', count: 2 })
		expect(get(b)).toBeUndefined()
		a.clear()
		expect(get(a)).toBeUndefined()
		a.confirm(12, { id: 12, done: true })
		expect(get(a)?.count).toBe(1)
	})
	it('uses a separate receipt for recurring tasks whose next occurrence is still open', () => {
		const source = new CompletionFeedback()
		source.confirm(1, { id: 1, done: true })
		source.confirm(2, { id: 2, done: false, repeat_after: 86400 })
		expect(get(source)).toEqual({ kind: 'repeated', count: 1 })
		source.confirm(3, { id: 3, done: false, repeat_mode: 1 })
		expect(get(source)?.count).toBe(2)
	})
})
