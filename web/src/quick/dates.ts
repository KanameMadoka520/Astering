import { dateShift, isDay, tick, zoned } from '../views/schedule'

type DateParts = { day: string; time?: string }
const two = (n: number) => String(n).padStart(2, '0')
const chunk = (date: string) => date.split('-').map(Number)
const civil = (y: number, m: number, d: number) => y + '-' + two(m) + '-' + two(d)
const words = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const count = (n?: string) =>
	n === undefined ? 1 : /^\d+$/.test(n) ? Number(n) : words.indexOf(n.toLowerCase())
const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const named =
	'(?:january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)'
const monthName = new RegExp(
	'(?:^|\\s)(' + named + '\\s+\\d{1,2}|\\d{1,2}(?:st|nd|rd|th|\\.)?\\s+' + named + ')(?=\\s|$)',
	'i',
)
const relative =
	/(?:^|\s)(today|tomorrow|tonight|next week|next month|end of month|later this week|later next week|this weekend|今天|明天|后天|今晚|下周|下月|月底|周末)(?=\s|$)/i
const weekday =
	/(?:^|\s)(?:next )?(monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat|sunday|sun|(?:下?周|星期)[一二三四五六日天])(?=\s|$)/i
const interval = /(?:^|\s)in (\d+) (hours?|days?|weeks?|months?)(?=\s|$)/i
const ordinal = /(?:^|\s)(\d{1,2})(?:st|nd|rd|th|\.)(?=$|\s+(?:at|@)\s)/i
const numeric = /(?:^|\s)(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[./]\d{1,2}(?:[./](?:\d{4}|\d{2}))?)(?=$|\s)/g
const enTime = /(?:^|\s)(?:at|@)\s+([0-9]{1,2})(?::([0-9]{2}))?\s?(am|pm)?(?=$|\s)/i
const zhTime = /(?:^|\s)(凌晨|上午|中午|下午|晚上)?(\d{1,2})点(?:(半)|(\d{1,2})分?)?(?=$|\s)/
const bareTime = /(?:^|\s)(\d{1,2}):(\d{2})(?=$|\s)/
const duration =
	/(?:^|\s)(?:(?:every|each) (?:(\d+|one|two|three|four|five|six|seven|eight|nine|ten) )?(hour|day|week|month|year)s?|(annually|biannually|semiannually|biennially|daily|hourly|monthly|weekly|yearly)|每(?:隔)?\s*(?:(\d+)\s*)?(小时|天|日|周|月|年))(?=\s|$)/i
const seconds: Record<string, number> = {
	hour: 3600,
	day: 86400,
	week: 7 * 86400,
	month: 30 * 86400,
	year: 365 * 86400,
}
const aliases: Record<string, [string, number]> = {
	小时: ['hour', 1],
	天: ['day', 1],
	日: ['day', 1],
	周: ['week', 1],
	月: ['month', 1],
	年: ['year', 1],
	hourly: ['hour', 1],
	daily: ['day', 1],
	weekly: ['week', 1],
	monthly: ['month', 1],
	annually: ['year', 1],
	yearly: ['year', 1],
	biannually: ['month', 6],
	semiannually: ['month', 6],
	biennially: ['year', 2],
}
export function repeat(text: string) {
	const m = duration.exec(text)
	if (!m) return
	const [unit, factor] = m[2] ? ([m[2].toLowerCase(), 1] as const) : aliases[(m[3] ?? m[5]).toLowerCase()]
	const n = count(m[1] ?? m[4]) * factor
	const repeat_after = n * seconds[unit]
	return {
		match: m[0],
		repeat_after,
		repeat_mode: unit === 'month' && n === 1 ? 1 : 0,
		valid: repeat_after > 0 && repeat_after <= 10 * seconds.year,
	}
}
function moveMonth(today: string, months: number, day?: number) {
	const [y, m, d] = chunk(today)
	const last = new Date(Date.UTC(y, m + months, 0))
	return civil(last.getUTCFullYear(), last.getUTCMonth() + 1, day ?? Math.min(d, last.getUTCDate()))
}
function dueDay(
	text: string,
	today: string,
	now: number,
	clock: ReturnType<typeof zoned>,
): (DateParts & { match: string }) | undefined {
	const dow = (tick(today) + 4) % 7
	const [year] = chunk(today)
	const r = relative.exec(text)
	if (r) {
		const word = r[1].toLowerCase()
		let n = 0,
			time: string | undefined
		switch (word) {
			case 'tomorrow':
			case '明天':
				n = 1
				break
			case '后天':
				n = 2
				break
			case 'tonight':
			case '今晚':
				time = '21:00'
				break
			case '下周':
			case 'next week':
				n = 7
				break
			case 'next month':
			case '下月':
				return { match: r[0], day: moveMonth(today, 1) }
			case '月底':
			case 'end of month':
				return { match: r[0], day: dateShift(moveMonth(today, 1, 1), -1) }
			case 'this weekend':
			case '周末':
				n = dow === 0 ? 0 : 6 - dow
				break
			case 'later next week':
			case 'later this week':
				n = (word === 'later next week' ? 7 : 0) + (dow >= 1 && dow <= 4 ? 2 : 0)
				break
		}
		return { match: r[0], day: dateShift(today, n), time }
	}
	const w = weekday.exec(text)
	if (w) {
		const part = w[1].toLowerCase()
		const n = weekdays.indexOf(part.slice(0, 3))
		const weekdayIndex = n < 0 ? '日一二三四五六天'.indexOf(part.slice(-1)) % 7 : n
		const delta = part.startsWith('下') ? 7 + (weekdayIndex || 7) - (dow || 7) : (weekdayIndex + 7 - dow) % 7
		return { match: w[0], day: dateShift(today, delta) }
	}
	const i = interval.exec(text)
	if (i) {
		const n = Number(i[1])
		const unit = i[2].toLowerCase()[0]
		if (n > 3650 * 24) return { match: i[0], day: '' }
		if (unit === 'h') {
			const after = clock.local(new Date(now + n * 3600000).toISOString())
			return { match: i[0], day: after.slice(0, 10), time: after.slice(11, 16) }
		}
		return {
			match: i[0],
			day: unit === 'm' ? moveMonth(today, n) : dateShift(today, unit === 'w' ? 7 * n : n),
		}
	}
	const month = monthName.exec(text)
	const ord = ordinal.exec(text)
	if (month) {
		const m =
			months.indexOf(
				month[1]
					.match(/[a-z]{3,}/i)![0]
					.slice(0, 3)
					.toLowerCase(),
			) + 1
		const d = Number(month[1].match(/\d+/)![0])
		const day = civil(year, m, d)
		return { match: month[0], day: day < today ? civil(year + 1, m, d) : day }
	}
	if (ord) {
		const day = moveMonth(today, 0, Number(ord[1]))
		return { match: ord[0], day: day < today ? moveMonth(today, 1, Number(ord[1])) : day }
	}
	for (const d of text.matchAll(numeric)) {
		const before = text.slice(0, d.index).trim(),
			after = text.slice(d.index + d[0].length).trim()
		if (before && after && !/^(?:at|@)\s/i.test(after)) continue
		if (
			(/[-–—]\s*$/.test(before) && /\d+[./-]\d+\.?\s+[-–—]$/.test(before)) ||
			/^[-–—]\s*\d+[./-]\d+/.test(after)
		)
			continue
		const parts = d[1].split(/[./-]/)
		const iso = parts[0].length === 4
		const y = iso
			? Number(parts[0])
			: parts.length === 2
				? year
				: parts[2].length === 2
					? 2000 + Number(parts[2])
					: Number(parts[2])
		let [m, j] = (iso ? parts.slice(1) : parts).map(Number)
		if (!iso && d[1].includes('.')) [m, j] = [j, m]
		if (!iso && m > 12 && j <= 12) [m, j] = [j, m]
		const day = civil(y, m, j)
		return { match: d[0], day: !iso && parts.length === 2 && day < today ? civil(y + 1, m, j) : day }
	}
}
function dueTime(text: string, allowBare: boolean) {
	const t = enTime.exec(text),
		z = zhTime.exec(text),
		b = allowBare ? bareTime.exec(text) : undefined
	const m = t || z || b
	if (!m) return
	let h = Number(z && !t ? z[2] : m[1])
	const minutes = Number(z && !t ? (z[3] ? 30 : (z[4] ?? 0)) : (m[2] ?? 0))
	const am = t ? t[3]?.toLowerCase() : z?.[1]
	if ((am && h > 12) || (am && h === 0 && t)) return { match: m[0], time: '' }
	if (am === 'am' || am === '上午' || am === '凌晨') h = h % 12
	if (am === 'pm' || am === '下午' || am === '中午' || am === '晚上') h = (h % 12) + 12
	return { match: m[0], time: two(h) + ':' + two(minutes) }
}
export function deadline(zone: string, defaultTime: unknown, now: number) {
	const clock = zoned(zone)
	const wall = clock.local(new Date(now).toISOString())
	const today = wall.slice(0, 10)
	const nearest =
		['09:00', '12:00', '15:00', '18:00', '21:00'].find((v) => v >= wall.slice(11, 16)) ?? '09:00'
	const configured =
		typeof defaultTime === 'string' && /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(defaultTime)
			? defaultTime.padStart(5, '0')
			: undefined
	return (input: string, repeat: boolean) => {
		const date = dueDay(input, today, now, clock)
		let text = date ? input.replace(date.match, ' ').trim() : input
		const time = dueTime(text, !!date)
		if (time) text = text.replace(time.match, ' ').trim()
		if (!date && !time && !repeat) return { text, valid: true }
		const hm = time?.time ?? date?.time ?? configured ?? nearest
		const day = date?.day ?? today
		const due_date = hm && isDay(day) ? clock.utc(day + 'T' + hm) : undefined
		return { text, due_date, valid: !!due_date }
	}
}
