import { describe, expect, it } from 'vitest'
import { guestTaskTitle } from './taskTitle'

describe('shared-link task titles', () => {
	it('skips label shortcuts, including quoted names, without silently creating user data', () => {
		for (const text of ['Draft *ready *"Final copy"', "*阶段_01 Draft *'next week'", 'Draft *同步'])
			expect(guestTaskTitle(text)).toEqual({ title: 'Draft', skippedLabel: true })
	})
	it('keeps literal stars, non-label prefixes and titles made entirely of a shortcut', () => {
		for (const text of [
			'*',
			'*only',
			'2*3 = 6',
			'https://x.invalid/*docs',
			'Name **bold**',
			'Guide #book @editor !3 +tomorrow',
			'Review *v1.0',
		])
			expect(guestTaskTitle('  ' + text + '  ')).toEqual({ title: text, skippedLabel: false })
	})
	it('respects explicit quoting of the complete title', () => {
		expect(guestTaskTitle('"Keep *literal"')).toEqual({ title: 'Keep *literal', skippedLabel: false })
	})
})
