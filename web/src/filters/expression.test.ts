import { describe, it, expect } from 'vitest'
import { projectNames, projectRule, suggestion, replaceValue } from './expression'
const names = projectNames(
	['Inbox', 'Work To Do', 'Personal Tasks', 'a', 'a', 'Desk, East', '17', 'M && N'].map((title, i) => ({
		id: i + 1,
		title,
	})),
)
describe('Filter expression helpers', () => {
	it('round trips a list of IDs with spaces, nested connectives and an unchanged suffix', () => {
		const raw = '(done = false && project in 2, 1) || project != 3'
		const shown = '(done = false && project in Work To Do, Inbox) || project != Personal Tasks'
		expect(projectRule(raw, names, true)).toBe(shown)
		expect(projectRule(shown, names, false)).toBe(raw)
		expect(projectRule(shown + ' ', names, false)).toBe(raw + ' ')
	})
	it('keeps duplicates, number-like names, expression metacharacters and inaccessible IDs numeric', () => {
		const raw = 'project in 4,5,6,7,8,90'
		expect(projectRule(raw, names, true)).toBe(raw)
		expect(names.byName.has('a')).toBe(false)
	})
	it('does not rewrite expressions inside quoted literals', () => {
		const raw = String.raw`title = "X \" && project = Inbox" || (dueDate = 2024-01-01 && project = Inbox)`
		expect(projectRule(raw, names, false)).toBe(raw.replace('dueDate', 'due_date').replace('Inbox)', '1)'))
		expect(suggestion(raw, raw.indexOf('Inbox'))).toBeUndefined()
	})
	it('replaces only the targeted segment', () => {
		const raw = 'project in Work To Do, Inb && done = false'
		const target = suggestion(raw, raw.indexOf('Inb') + 2)!
		expect(target).toMatchObject({ kind: 'project', value: 'Inb' })
		expect(replaceValue(raw, target, 'Inbox')).toBe(raw.replace('Inb', 'Inbox'))
	})
	it('retains the other date and recognizes camel and snake case only for date columns', () => {
		const raw = 'dueDate = 2024-01-01 && start_date = 2024-02-02'
		const target = suggestion(raw, raw.indexOf('02-02'))!
		expect(target).toMatchObject({ kind: 'date', field: 'start_date' })
		expect(replaceValue(raw, target, '2025-01-03')).toBe(raw.replace('2024-02-02', '2025-01-03'))
		expect(suggestion('title = 2024-01-01', 10)).toBeUndefined()
	})
})
