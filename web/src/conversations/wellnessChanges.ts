import type { WellnessEntry } from '@sdk/types.gen'
import { parseCalendarDate } from '../calendar/calendar'
import { limit as chatAttachmentLimit } from './transfers'

export const wellnessWrites = new Set([
	'log_wellness',
	'update_wellness_entry',
	'delete_wellness_entry',
	'log_wellness_sleep',
	'update_wellness_sleep',
	'delete_wellness_sleep',
])

type Food = {
	kind: WellnessEntry['kind']
	time: string | null
	ml: number
	kcal?: number
	photo: boolean
	photos: number
	attached: boolean
}
type Sleep = {
	kind: 'night' | 'nap' | 'other'
	start: string
	end: string
	minutes?: number
	quality?: number
}
export type WellnessLog = {
	day: string
	description: string
} & (Food | Sleep)
type Saved = WellnessLog & { id: number; revision: number }
export type WellnessChange = {
	kind: 'wellness'
	sleep: boolean
	change: 'created' | 'updated' | 'deleted'
	logs: Saved[]
}

export type WellnessRevision = { revision: number; deleted: boolean }
export function wellnessChangeKey(sleep: boolean, id: number) {
	return ['arona-wellness-change', sleep, id] as const
}

type Fields = Record<string, unknown>
const attachmentHash = (value: unknown): value is string =>
	typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export function wellnessAttachmentIds(value?: Fields): string[] | undefined {
	if (!value) return
	const { attachment_id: single, attachment_ids: group, clear_photo: clear } = value
	if (group != null) {
		if (
			single != null ||
			clear != null ||
			!Array.isArray(group) ||
			!group.length ||
			group.length > chatAttachmentLimit ||
			!group.every(attachmentHash) ||
			new Set(group).size !== group.length
		)
			return
		return group
	}
	if (single == null) return []
	if (clear !== true && attachmentHash(single)) return [single]
}
const integer = (value: unknown, min = 1, max = Number.MAX_SAFE_INTEGER): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
const local = (time: unknown): time is string =>
	typeof time === 'string' &&
	/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) &&
	!!parseCalendarDate(time.slice(0, 10))

// Meals retain their original journal date after an account time zone change.
// Their display time can cross the date line in the current account zone.
function mealTime(time: unknown, day: string): time is string {
	return local(time) && Math.abs(Date.parse(time.slice(0, 10)) - Date.parse(day)) <= 2 * 86_400_000
}

// Copy only journal fields. Attachment identifiers and fingerprints have no place in a summary.
export function wellnessLog(value: Fields, sleep: boolean, preview = false): WellnessLog | undefined {
	const day = parseCalendarDate(value.local_day)
	const { kind, description } = value
	if (!day || day < '1900-01-01' || typeof description !== 'string') return
	if (sleep) {
		const { start_local: start, end_local: end, quality, duration_minutes: minutes } = value
		if (
			(kind !== 'night' && kind !== 'nap' && kind !== 'other') ||
			!local(start) ||
			!local(end) ||
			!end.startsWith(day) ||
			(quality != null && !integer(quality, 1, 5)) ||
			(minutes != null && !integer(minutes))
		)
			return
		return {
			day,
			kind,
			description,
			start,
			end,
			quality: quality ?? undefined,
			minutes: minutes ?? undefined,
		}
	}
	const { local_time: time, water_ml: ml, kcal, has_photo: photo, photo_count: count } = value
	const photos = count ?? (photo ? 1 : 0)
	if (
		(kind !== 'breakfast' && kind !== 'lunch' && kind !== 'dinner' && kind !== 'snack' && kind !== 'water') ||
		(!(preview && time === null) && !mealTime(time, day)) ||
		typeof photo !== 'boolean' ||
		!integer(photos, 0) ||
		photo !== photos > 0 ||
		!integer(ml, kind === 'water' ? 1 : 0, 5000) ||
		(kcal != null && !integer(kcal, 1, 99999)) ||
		(kind === 'water' ? photo || kcal != null : !preview && ml !== 0)
	)
		return
	const attached = wellnessAttachmentIds(value)
	if (!attached) return
	return {
		day,
		kind,
		description,
		time,
		ml,
		kcal: kcal ?? undefined,
		photo,
		photos,
		attached: attached.length > 0,
	}
}

export function wellnessReceipt(tool: string, args: Fields, result: Fields): WellnessChange | undefined {
	const sleep = tool.endsWith('_sleep')
	const change = tool.startsWith('log_') ? 'created' : tool.startsWith('delete_') ? 'deleted' : 'updated'
	const { entries, entry_id: id } = result
	const pair = tool === 'log_wellness' && args.kind !== 'water' && integer(args.water_ml)
	if (
		!wellnessWrites.has(tool) ||
		result.success !== true ||
		result.deleted !== (change === 'deleted') ||
		!integer(id) ||
		!Array.isArray(entries) ||
		entries.length !== (pair ? 2 : 1)
	)
		return
	const logs: Saved[] = []
	for (const entry of entries) {
		if (!entry || !integer(entry.id) || !integer(entry.revision)) return
		const log = wellnessLog(entry, sleep)
		if (!log) return
		logs.push({ ...log, id: entry.id, revision: entry.revision })
	}
	const [first, water] = logs
	if (id !== first.id || (args.kind != null && args.kind !== first.kind)) return
	if (
		water &&
		(!('time' in first) ||
			first.kind === 'water' ||
			!('time' in water) ||
			water.time !== first.time ||
			water.kind !== 'water' ||
			first.id === water.id ||
			water.day !== first.day ||
			water.ml !== args.water_ml)
	)
		return
	if ('time' in first) {
		if (first.kind === 'water' && args.water_ml != null && args.water_ml !== first.ml) return
		const attached = wellnessAttachmentIds(args)
		if (!attached || attached.length > first.photos) return
		if (args.local_time != null && args.local_time !== first.time) return
		if ((change === 'created' || args.local_time != null) && !first.time?.startsWith(first.day)) return
	} else if (
		(args.start_local != null && args.start_local !== first.start) ||
		(args.end_local != null && args.end_local !== first.end)
	)
		return
	if (change !== 'created') {
		const previous = args.expected_revision
		if (
			!integer(previous) ||
			args.id !== id ||
			(change === 'deleted' ? previous !== first.revision : previous >= first.revision)
		)
			return
	}
	return { kind: 'wellness', sleep, change, logs }
}
