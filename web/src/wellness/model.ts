import type { WellnessEntry, WellnessPreferences } from '@sdk/types.gen'
import {
	addCalendarDays,
	addCalendarMonths,
	calendarDateAt,
	calendarDateLabel,
	calendarTimeLabel,
	parseCalendarDate,
} from '../calendar/calendar'
import { Failure } from '../core/session'
import { mondayIndex } from './trends'
import type { MealKind, Tab } from './types'

export const presets = ['balanced', 'energy', 'protein', 'variety', 'custom'] as const
const labels = {
	breakfast: ['早餐', 'Breakfast'],
	lunch: ['午餐', 'Lunch'],
	dinner: ['晚餐', 'Dinner'],
	snack: ['加餐', 'Snack'],
	water: ['饮水', 'Water'],
	balanced: ['均衡饮食', 'Balance'],
	energy: ['热量与份量', 'Calories and portions'],
	protein: ['蛋白质搭配', 'Protein choices'],
	variety: ['食材多样性', 'Variety'],
	custom: ['自定义', 'Custom'],
} as const
export const label = (value: WellnessEntry['kind'] | WellnessPreferences['preset'], zh: boolean) =>
	labels[value][zh ? 0 : 1]
export function defaultMeal(clock: string): MealKind {
	const hour = Number(clock.slice(0, 2))
	return hour < 5 || hour >= 22
		? 'snack'
		: hour < 11
			? 'breakfast'
			: hour < 15
				? 'lunch'
				: hour < 17
					? 'snack'
					: 'dinner'
}
export function todayIn(tz: string, now = new Date()) {
	return calendarDateAt(now, tz)
}
export function timeIn(tz: string, instant: Date | string = new Date()) {
	return calendarTimeLabel(instant, tz, 'en-GB')
}
export function stamp(instant: string, zone: string, zh: boolean) {
	return (
		calendarDateLabel(calendarDateAt(instant, zone), zh ? 'zh-CN' : 'en', {
			year: 'numeric',
			month: 'short',
			day: 'numeric',
		}) +
		' · ' +
		timeIn(zone, instant)
	)
}
export function calories(low: number | null, high: number | null) {
	return low === null || high === null ? '—' : low === high ? String(low) : `${low}–${high}`
}
export function selectedDay(day: string | null, today: string) {
	return day && parseCalendarDate(day) === day && day >= '1900-01-01' && day <= today ? day : today
}
export function weekOf(date: string) {
	const start = addCalendarDays(date, -mondayIndex(date))
	return Array.from({ length: 7 }, (_, i) => addCalendarDays(start, i))
}
export function rangeFor(day: string, extended: boolean) {
	if (!extended) {
		const week = weekOf(day)
		return { start: week[0], end: week[6] }
	}
	return {
		start: addCalendarDays(day, -364),
		end: addCalendarDays(addCalendarMonths(day.slice(0, 7) + '-01', 1), -1),
	}
}
export function destination(tab: Tab, day?: string, entry?: number) {
	const query = new URLSearchParams()
	if (tab !== 'day') query.set('tab', tab)
	if (day) query.set('day', day)
	if (entry) query.set('entry', String(entry))
	return '/wellness' + (query.size ? '?' + query.toString() : '')
}

const issues: Record<string, [string, string]> = {
	wellness_settings_changed: [
		'模型、偏好或记录已经变化。请核对更新后的内容再试。',
		'The model, preferences or entry changed. Review the refreshed details before retrying.',
	],
	wellness_time_future: ['请选择现在或过去的时间。', 'Choose a time no later than now.'],
	wellness_time_invalid: [
		'这个时间在你的时区不存在，请调整时间。',
		'This time does not exist in your time zone.',
	],
	wellness_model_unavailable: [
		'请先在模型接入中为阿罗娜选择可用的默认模型。',
		'Choose an available default model for Arona in AI connections.',
	],
	wellness_invalid_photo: [
		'图片过大或格式无效，请换一张试试。',
		'This photo is too large or could not be read. Try another.',
	],
	wellness_vision_required: [
		'该模型无法读取这张照片，请补充餐食描述或改用图片模型。',
		'Add a description or switch to a model that accepts images.',
	],
	wellness_reply_invalid: [
		'模型返回的分析格式有误，本次没有保存。请重试。',
		'The model returned an invalid analysis. Nothing was saved. Try again.',
	],
	wellness_model_failed: [
		'未能完成分析，请检查默认模型连接后重试。',
		'Analysis failed. Check your default model and try again.',
	],
	wellness_meal_missing: ['写下吃了什么，或添加一张照片。', 'Describe your meal or add a photo.'],
	wellness_busy: ['已有相同的分析正在进行，请稍候。', 'This analysis is already running.'],
	wellness_review_empty: ['这个时段没有可用于复盘的记录。', 'There are no entries to review in this period.'],
	wellness_photo_busy: [
		'正在处理其他大图，请稍后重试。',
		'Other photos are being processed. Try again shortly.',
	],
	wellness_photo_too_large: ['每张照片最大 30 MiB，请选择较小的图片。', 'Choose a photo of up to 30 MiB.'],
}
export function explain(err: unknown, zh: boolean) {
	if (err instanceof Failure) {
		if (err.detail && Object.hasOwn(issues, err.detail)) return issues[err.detail][zh ? 0 : 1]
		if (err.status === 403 || err.status === 404)
			return zh
				? '记录不存在或不再对你开放，请刷新查看。'
				: 'This item is missing or no longer shared. Refresh to check.'
		if (err.status === 409)
			return zh ? '内容刚刚发生了变化，请刷新后再试。' : 'Something changed. Refresh and try again.'
		if (err.status === 429)
			return zh ? '请求较多，请稍后再试。' : 'Too many requests. Please try again later.'
		if ([400, 413, 422].includes(err.status))
			return zh ? '请核对记录内容、时间和图片大小。' : 'Check the entry, time and image size.'
	}
	return zh ? '请求未完成，请检查网络后重试。' : 'The request failed. Check your connection and try again.'
}
