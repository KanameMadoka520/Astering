import { describe, expect, it } from 'vitest'
import { command, copyTask } from './shortcut'
const key = (name: string, overrides: Partial<KeyboardEvent> = {}, mac = false) =>
	command(
		{
			key: name,
			shiftKey: false,
			metaKey: false,
			ctrlKey: false,
			altKey: false,
			repeat: false,
			isComposing: false,
			defaultPrevented: false,
			keyCode: 0,
			...overrides,
		},
		mac,
	)

describe('task shortcuts', () => {
	it('does not consume input method, repeat, reader chords or nested shortcuts', () => {
		for (const extra of [
			{ isComposing: true },
			{ keyCode: 229 },
			{ repeat: true },
			{ defaultPrevented: true },
			{ ctrlKey: true },
			{ metaKey: true },
			{ shiftKey: true },
			{ altKey: true, ctrlKey: true },
			{ ctrlKey: true, shiftKey: true },
		]) {
			for (const k of ['t', 's', 'r', 'Delete']) expect(key(k, extra)).toBeUndefined()
		}
		for (const k of ['__proto__', 'toString', 'Escape', 'Process', 'Unidentified', 'Dead', 'Enter', ' '])
			expect(key(k)).toBeUndefined()
	})
	it('routes platform deletion only to the confirmation control', () => {
		expect(key('Delete')).toBe('delete')
		expect(key('Backspace')).toBeUndefined()
		expect(key('Delete', {}, true)).toBeUndefined()
		expect(key('Backspace', {}, true)).toBe('delete')
		expect(key('r', { altKey: true })).toBe('reminder')
		expect(key('R', { shiftKey: true }, true)).toBe('reminder')
		expect(key('r', { altKey: true }, true)).toBeUndefined()
		expect(key('R', { shiftKey: true })).toBeUndefined()
		expect(key('?', { shiftKey: true })).toBe('help')
	})
	it('copies canonical links without chat, filters or hashes', () => {
		const row = { id: 48, identifier: 'MAP-9', title: '校准' }
		expect(copyTask(row, 0, 'https://local.invalid')).toBe('https://local.invalid/tasks/48')
		expect(copyTask(row, 1, 'https://local.invalid')).toBe('MAP-9')
		expect(copyTask(row, 2, 'https://local.invalid')).toBe('MAP-9 - 校准')
		expect(copyTask(row, 3, 'https://local.invalid')).toBe('MAP-9 - 校准 - https://local.invalid/tasks/48')
		expect(key('.', { ctrlKey: true })).toBe('url')
		expect(key('.')).toBe('copy')
	})
})
