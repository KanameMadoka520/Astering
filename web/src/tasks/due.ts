import { dateShift, isDay, tick, EMPTY, type Clock } from '../views/schedule'

export function monthGrid(cursor: string, weekStart: number) {
	const first = cursor.slice(0, 8) + '01'
	const offset = (tick(first) + 4 - weekStart + 7) % 7
	return Array.from({ length: 42 }, (_, i) => dateShift(first, i - offset))
}
export function otherMonth(cursor: string, direction: number) {
	const first = cursor.slice(0, 8) + '01'
	const start = dateShift(first, direction > 0 ? 32 : -1).slice(0, 8) + '01'
	if (!isDay(start)) return cursor
	const last = dateShift(dateShift(start, 32).slice(0, 8) + '01', -1)
	return dateShift(start, Math.min(Number(cursor.slice(-2)), Number(last.slice(-2))) - 1)
}
export function dueOn(clock: Clock, day: string, current?: string) {
	if (!day) return EMPTY
	if (!isDay(day)) return
	const previous = clock.local(current)
	if (previous.startsWith(day)) return current
	return clock.utc(day + (previous.slice(10) || 'T23:59:00'))
}
