// Ported from Astering .81 frontend/src/helpers/navigation/dates.ts.
import type { NavigationIntent } from './wire'
import {
	addCalendarDays,
	addCalendarMonths,
	clampCalendarDate,
	type CalendarView,
} from '../../calendar/calendar'

export type CalendarSelection = {
	date?: string
	at?: string
	view?: CalendarView
	invalid?: boolean
}

type Period = NonNullable<NavigationIntent['period']>

const periods: [RegExp, Period][] = [
	[/后天|\bday after tomorrow\b/u, 'dayAfterTomorrow'],
	[/明天|明早|明晚|明日|\btomorrow\b/u, 'tomorrow'],
	[/昨天|昨日|昨晚|\byesterday\b/u, 'yesterday'],
	[/今天|今早|今晚|今日|\btoday\b/u, 'today'],
	[/下(?:个)?(?:星期|礼拜|周)|\bnext week\b/u, 'nextWeek'],
	[/上(?:个)?(?:星期|礼拜|周)|\blast week\b/u, 'lastWeek'],
	[/(?:本|这)(?:个)?(?:星期|礼拜|周)|\bthis week\b/u, 'thisWeek'],
	[/下(?:个)?月|\bnext month\b/u, 'nextMonth'],
	[/上(?:个)?月|\blast month\b/u, 'lastMonth'],
	[/(?:本|这)(?:个)?月|\bthis month\b/u, 'thisMonth'],
]

const offsets: Record<Period, [CalendarView, number]> = {
	today: ['day', 0],
	tomorrow: ['day', 1],
	dayAfterTomorrow: ['day', 2],
	yesterday: ['day', -1],
	thisWeek: ['week', 0],
	nextWeek: ['week', 7],
	lastWeek: ['week', -7],
	thisMonth: ['month', 0],
	nextMonth: ['month', 1],
	lastMonth: ['month', -1],
}

export function periodDate(period: Period, today: string): CalendarSelection {
	if (!Object.hasOwn(offsets, period)) return { invalid: true }
	const [view, amount] = offsets[period]
	return {
		view,
		date: view === 'month' ? addCalendarMonths(today, amount) : addCalendarDays(today, amount),
	}
}

export function spokenNumber(value: string) {
	if (/^\d+$/u.test(value)) return Number(value)
	const digit = (char: string) => '零一二三四五六七八九'.indexOf(char.replace('两', '二').replace('〇', '零'))
	if (!/^[零〇一二两三四五六七八九十]+$/u.test(value)) return NaN
	if (value.includes('十')) {
		if (!/^[一二两三四五六七八九]?十[一二三四五六七八九]?$/u.test(value)) return NaN
		const [tens, ones] = value.split('十')
		return (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0)
	}
	return Number([...value].map(digit).join(''))
}

function exactDate(year: number, month: number, day: number): CalendarSelection {
	const padded = (n: number) => String(n).padStart(2, '0')
	const date = [year, padded(month), padded(day)].join('-')
	return clampCalendarDate(date) === date ? { date, view: 'day' } : { invalid: true }
}

function calendarView(text: string): CalendarView | undefined {
	// Only normalize a view name at the end of a calendar/switch request.
	// Never rewrite part of a calendar entry or a spoken document title.
	if (/日历|切到|切换到|切换为|调到|换到|翻到/u.test(text)) {
		text = text.replace(/([日周月])[试氏式市]图(?=[。.!?\s]*$)/u, '$1视图')
	}
	if (/月视图|月历|\bmonth(?:ly)? view\b/u.test(text)) return 'month'
	if (/周视图|周历|\bweek(?:ly)? view\b/u.test(text)) return 'week'
	if (/日视图|单日|\bday view\b/u.test(text)) return 'day'
	if (/日程列表|议程|\bagenda\b/u.test(text)) return 'agenda'
}

function weekdayDate(text: string, today: string): CalendarSelection | undefined {
	// In colloquial Chinese a qualifier can precede a complete weekday,
	// as in “这周周五” or “下周星期二”. Keep it even after Friday has passed.
	const zh = text.match(/(上|下|这|本)?个?(?:星期|周|礼拜){1,2}([一二三四五六日天1-7])/u)
	const en = text.match(
		/\b(last |next |this )?(mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/u,
	)
	if (!zh && !en) return
	const target = zh
		? /[日天]/u.test(zh[2])
			? 7
			: spokenNumber(zh[2])
		: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].indexOf(en![2].slice(0, 3)) + 1
	const dow = new Date(today + 'T00:00:00Z').getUTCDay() || 7
	const which = zh?.[1] ?? en?.[1]?.trim()
	let offset = target - dow
	if (which === '下' || which === 'next') offset += 7
	else if (which === '上' || which === 'last') offset -= 7
	else if (!which && offset < 0) offset += 7
	return {
		date: addCalendarDays(today, offset),
		view: 'day',
	}
}

function calendarDate(input: string, today: string): CalendarSelection {
	const text = input.replace(/([\p{Script=Han}\d])\s+(?=[\p{Script=Han}\d])/gu, '$1')
	const view = calendarView(text)
	const withView = (value: CalendarSelection) => (view && !value.invalid ? { ...value, view } : value)
	const iso = text.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/u)
	if (iso) return withView(exactDate(Number(iso[1]), Number(iso[2]), Number(iso[3])))
	const zh = text.match(
		/(?:([零〇一二三四五六七八九\d]{4})年)?([一二两三四五六七八九十\d]{1,3})月(?:([一二两三四五六七八九十\d]{1,3})[日号]?)?/u,
	)
	if (zh) {
		const year = zh[1] ? spokenNumber(zh[1]) : Number(today.slice(0, 4)) + (text.includes('明年') ? 1 : 0)
		const date = exactDate(year, spokenNumber(zh[2]), zh[3] ? spokenNumber(zh[3]) : 1)
		if (!zh[3] && !date.invalid) date.view = 'month'
		return withView(date)
	}
	const weekday = weekdayDate(text, today)
	if (weekday) return withView(weekday)
	const day = text.match(/([一二两三四五六七八九十\d]{1,3})[号日]/u)
	if (day) {
		const month = /下个?月/u.test(text)
			? addCalendarMonths(today, 1)
			: /上个?月/u.test(text)
				? addCalendarMonths(today, -1)
				: today
		return withView(exactDate(Number(month.slice(0, 4)), Number(month.slice(5, 7)), spokenNumber(day[1])))
	}
	if (text.includes('大后天')) return withView({ date: addCalendarDays(today, 3), view: 'day' })
	if (text.includes('大前天')) return withView({ date: addCalendarDays(today, -3), view: 'day' })
	if (/前天|\bday before yesterday\b/u.test(text))
		return withView({ date: addCalendarDays(today, -2), view: 'day' })
	const period = periods.find(([pattern]) => pattern.test(text))?.[1]
	if (period) return withView(periodDate(period, today))
	return view ? { view } : {}
}

// Keep dates and times in the account's civil calendar. In particular, do
// not interpret "3 PM" in the device time zone before resolving "tomorrow".
export function calendarSelection(input: string, today: string): CalendarSelection {
	const text = input.normalize('NFKC').toLowerCase()
	const chinese = text.match(
		/(凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜里|[今明昨][早晚])?\s*([零〇一二两三四五六七八九十\d]{1,3})\s*[点時时](?!间|点|候|区|限|长|段)(?:钟)?\s*(半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3})?分?/u,
	)
	const digital = text.match(/(?<!\d)(\d{1,2})(?::(\d{1,2})(?!\d)\s*(a\.?m|p\.?m)?|(?:\s*(a\.?m|p\.?m))\b)/u)
	const match = chinese ?? digital
	if (!match) return calendarDate(text, today)
	const prefix =
		chinese?.[1] ??
		text
			.slice(0, match.index)
			.match(/(凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜里|[今明昨][早晚])\s*$/u)?.[1] ??
		''
	const meridiem = digital?.[3] ?? digital?.[4]
	let hour = spokenNumber(chinese?.[2] ?? digital![1])
	const part = chinese?.[3] ?? digital?.[2] ?? '0'
	const minutes = part === '半' ? 30 : part === '一刻' ? 15 : part === '三刻' ? 45 : spokenNumber(part)
	if (meridiem && (hour < 1 || hour > 12)) return { invalid: true }
	if (hour === 12 && (meridiem?.startsWith('a') || /凌晨|晚|夜里/u.test(prefix))) hour = 0
	else if (
		hour < 12 &&
		(meridiem?.startsWith('p') || /下午|晚|夜里/u.test(prefix) || (prefix === '中午' && hour < 6))
	)
		hour += 12
	if (!(hour >= 0 && hour < 24 && minutes >= 0 && minutes < 60)) return { invalid: true }
	const date = calendarDate(text.replace(match[0], chinese?.[1] ?? ''), today)
	if (date.invalid || date.view === 'agenda' || date.view === 'month') return date
	const at = String(hour).padStart(2, '0') + ':' + String(minutes).padStart(2, '0')
	return { date: date.date ?? today, view: date.view ?? 'day', at }
}
