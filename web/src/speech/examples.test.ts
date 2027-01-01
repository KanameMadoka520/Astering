import { describe, expect, it } from 'vitest'
import { examples, exampleCount } from './examples'
import { parseCommand } from './language/parse'
import type { Surface } from './language/controls'

const day = '2026-12-29'
describe('built-in navigation examples', () => {
	it.each([1, 2] as const)('uses bounded local commands in language %d', (lang) => {
		const targets = [
			[
				{ page: 'calendar', view: 'day', date: '2026-12-30' },
				{ page: 'board' },
				{ page: 'principle' },
				{ page: 'notes' },
			],
			[
				{ page: 'overdue' },
				{ page: 'drive' },
				{ page: 'calendar', view: 'day', date: '2026-12-30', at: '15:00' },
				{ page: 'lifecycle', year: 2025 },
			],
			[{ page: 'aronaPreferences' }, { page: 'automations' }, { page: 'speech' }, { page: 'storage' }],
			[
				{ page: 'notes', lookup: { filter: 'activity', date: '2026-12-28', unit: 'day' } },
				{ page: 'notes', lookup: { filter: 'recorded', date: '2026-12-22', unit: 'week' } },
				{ page: 'drivePinned' },
				{ page: 'projectSharing' },
			],
			[
				{ page: 'wellnessSleep' },
				{ page: 'notesIncoming' },
				{ page: 'driveTemporary', fileType: 'audio' },
				{},
			],
		]
		expect(exampleCount).toBe(targets.length)
		for (const surface of [undefined, 'calendar', 'table', 'board', 'notes'] as Surface[]) {
			for (const [i, expected] of targets.entries()) {
				const group = examples(i, surface, false)
				expect(new Set(group.map((row) => row[0])).size).toBe(4)
				for (const [slot, row] of group.entries()) {
					const parsed = parseCommand(row[lang], day, surface)
					let action: object | undefined
					if (i === 4 && slot === 3) action = { kind: 'forward' }
					if (i === 0) {
						if (surface === 'calendar' && slot === 0)
							action = { kind: 'calendarStep', direction: 1, unit: 'week' }
						if (surface === 'board' && slot === 1) action = { kind: 'column', move: 'last' }
						if (surface === 'table' && slot === 2) action = { kind: 'tablePan', direction: 'right' }
						if (surface === 'notes' && slot === 3) action = { kind: 'noteIndex', position: 1 }
					}
					expect(parsed, row[lang] + ' @ ' + surface).toEqual(
						action ?? { kind: 'open', target: expected[slot] },
					)
				}
			}
		}
		expect(examples(0, 'notes', true).map((row) => parseCommand(row[lang], day, 'notes'))).toEqual([
			{ kind: 'noteSection', section: 'preview' },
			{ kind: 'scroll', direction: 'down' },
			{ kind: 'noteSection', section: 'transcript' },
			{ kind: 'noteStep', unit: 'note', direction: 1 },
		])
	})
	it('keeps an explicit project or quoted document name', () => {
		expect(parseCommand('Previous note', day, 'notes')).toEqual({
			kind: 'noteStep',
			unit: 'note',
			direction: -1,
		})
		expect(parseCommand('Open note "Next note"', day, 'notes')).toMatchObject({
			kind: 'open',
			target: { page: 'note', subject: 'Next note' },
		})
		expect(parseCommand('Project sharing settings for project Science', day)).toEqual({
			kind: 'open',
			target: { page: 'projectSharing', subject: 'Science' },
		})
	})
})
