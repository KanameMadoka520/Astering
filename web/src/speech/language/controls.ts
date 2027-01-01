// Ported from Astering .81 frontend/src/helpers/navigation/controls.ts.
import type { NavigationIntent, VoiceBinding } from './wire'
import { groundedName } from './destinations'
import type { Command } from './parse'

export type Surface = VoiceBinding['surface']

// Only dispatch a single allowlisted interaction to the mounted surface.
// Never generate DOM clicks, selectors or arbitrary URLs from model output.
export function surfaceCommand(
	intent: NavigationIntent,
	surface: Surface,
	input: string,
): Command | undefined {
	const { control, subject } = intent
	if (
		!surface ||
		intent.page !== surface ||
		!control ||
		intent.reference !== undefined ||
		intent.period ||
		intent.view ||
		intent.file_type ||
		intent.in_project ||
		intent.current_project ||
		intent.note_filter ||
		intent.column ||
		intent.section
	)
		return
	if (control === 'column') {
		if (surface === 'board' && subject && groundedName(subject, [input]))
			return { kind: 'column', name: subject }
		return
	}
	if (subject !== undefined) return
	if (control === 'top' || control === 'bottom') return { kind: 'scroll', direction: control }
	if (control === 'scrollUp' || control === 'scrollDown')
		return {
			kind: 'scroll',
			direction: control === 'scrollUp' ? 'up' : 'down',
		}
	const direction = control.startsWith('next') ? 1 : -1
	const step = control === 'next' || control === 'previous'
	switch (surface) {
		case 'calendar':
			if (step) return { kind: 'calendarStep', unit: 'page', direction }
			if (control === 'nextDay' || control === 'previousDay')
				return { kind: 'calendarStep', unit: 'day', direction }
			if (control === 'nextWeek' || control === 'previousWeek')
				return { kind: 'calendarStep', unit: 'week', direction }
			if (control === 'nextMonth' || control === 'previousMonth')
				return { kind: 'calendarStep', unit: 'month', direction }
			return
		case 'board':
			if (control === 'firstColumn') return { kind: 'column', index: 0 }
			if (control === 'lastColumn') return { kind: 'column', move: 'last' }
			if (step) return { kind: 'column', move: control }
			return
		case 'notes':
			if (step) return { kind: 'noteStep', unit: 'note', direction }
			if (control === 'nextPage' || control === 'previousPage')
				return { kind: 'noteStep', unit: 'page', direction }
			if (control === 'article' || control === 'preview' || control === 'transcript') {
				return { kind: 'noteSection', section: control }
			}
			return
		case 'table':
			if (control === 'left' || control === 'right') return { kind: 'tablePan', direction: control }
	}
}
