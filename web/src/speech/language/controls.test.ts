// Adapted from Astering .81 frontend/src/helpers/navigation/controls.test.ts.
import { describe, expect, it } from 'vitest'

import { surfaceCommand } from './controls'
import { suggestedTargets } from './destinations'

describe('one interaction with the visible page', () => {
	it.each([
		['notes', 'next', { kind: 'noteStep', unit: 'note', direction: 1 }],
		['notes', 'previousPage', { kind: 'noteStep', unit: 'page', direction: -1 }],
		['notes', 'transcript', { kind: 'noteSection', section: 'transcript' }],
		['board', 'previous', { kind: 'column', move: 'previous' }],
		['board', 'lastColumn', { kind: 'column', move: 'last' }],
		['calendar', 'nextMonth', { kind: 'calendarStep', unit: 'month', direction: 1 }],
		['calendar', 'previous', { kind: 'calendarStep', unit: 'page', direction: -1 }],
		['table', 'left', { kind: 'tablePan', direction: 'left' }],
		['table', 'scrollDown', { kind: 'scroll', direction: 'down' }],
	] as const)('maps only %s %s', (page, control, expected) => {
		expect(surfaceCommand({ page, control }, page, 'words')).toEqual(expected)
		expect(surfaceCommand({ page, control }, undefined, 'words')).toBeUndefined()
		expect(suggestedTargets({ intent: { page, control } }, 'words', '2025-01-15')).toEqual([])
	})
	it('accepts a spoken column, with no fields for other actions', () => {
		const intent = { page: 'board', control: 'column', subject: 'Prep' } as const
		expect(surfaceCommand(intent, 'board', 'go to Prep')).toEqual({ kind: 'column', name: 'Prep' })
		expect(surfaceCommand(intent, 'notes', 'go to Prep')).toBeUndefined()
		expect(surfaceCommand(intent, 'board', 'go to another')).toBeUndefined()
		expect(surfaceCommand({ ...intent, reference: 1 }, 'board', 'Prep')).toBeUndefined()
		expect(surfaceCommand({ ...intent, control: 'firstColumn' }, 'board', 'Prep')).toBeUndefined()
		expect(surfaceCommand({ page: 'notes', control: 'left' }, 'notes', 'left')).toBeUndefined()
	})
})
