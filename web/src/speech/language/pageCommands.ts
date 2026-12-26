// Ported from Astering .81 frontend/src/helpers/navigation/pageCommands.ts.
import { spokenNumber } from './dates'

export type CalendarStep = {
	kind: 'calendarStep'
	direction: -1 | 1
	unit: 'page' | 'day' | 'week' | 'month'
}

export type ColumnCommand = { kind: 'column' } & (
	{ move: 'previous' | 'next' | 'last' } | { index: number } | { name: string }
)

export type TablePan = { kind: 'tablePan'; direction: 'left' | 'right' }

// Only explicit relative steps are anchored at the displayed date.
// “明天” and “下周” still refer to the current day in the account time zone.
function calendarStep(text: string): CalendarStep | undefined {
	const zh = /^(?:日历)?(?:继续|再)?(?:往|向)?(前|后|上|下)(?:翻|移)?一个?(天|日|周|星期|月|页)$/u.exec(
		text.replace(/翻页$/u, '翻一页'),
	)
	if (zh)
		return {
			kind: 'calendarStep',
			direction: /前|上/u.test(zh[1]) ? -1 : 1,
			unit: /天|日/u.test(zh[2])
				? 'day'
				: /周|星期/u.test(zh[2])
					? 'week'
					: zh[2] === '月'
						? 'month'
						: 'page',
		}
	const en =
		/^(?:move |go )?(?:one (day|week|month|page) (ahead|forward|back)|(?:to )?the (next|previous) (day|week|month|page))$/u.exec(
			text,
		)
	if (en)
		return {
			kind: 'calendarStep',
			direction: en[2] === 'back' || en[3] === 'previous' ? -1 : 1,
			unit: (en[1] ?? en[4]) as CalendarStep['unit'],
		}
	const relative = /^(next|previous) (page|day)$/u.exec(text)
	if (relative)
		return {
			kind: 'calendarStep',
			direction: relative[1] === 'previous' ? -1 : 1,
			unit: relative[2] === 'page' ? 'page' : 'day',
		}
}

function column(text: string): ColumnCommand | undefined {
	const raw = text.replace(/^(?:看板(?:里|上)?(?:的)?|(?:the )?board )/u, '')
	const relative = /^(?:继续|再)?([上下])一?个?(?:列|桶|栏目)$/u.exec(raw)
	if (relative) return { kind: 'column', move: relative[1] === '下' ? 'next' : 'previous' }
	if (/^(?:the )?next (?:column|lane|bucket)$/u.test(raw)) return { kind: 'column', move: 'next' }
	if (/^(?:the )?previous (?:column|lane|bucket)$/u.test(raw)) return { kind: 'column', move: 'previous' }
	if (/^(?:最后一个?(?:列|桶|栏目)|(?:the )?last (?:column|lane|bucket))$/u.test(raw))
		return { kind: 'column', move: 'last' }
	if (/^(?:the )?first (?:column|lane|bucket)$/u.test(raw)) return { kind: 'column', index: 0 }
	const index =
		/^第([一二两三四五六七八九十\d]+)个?(?:列|桶|栏目)$/u.exec(raw)?.[1] ??
		/^(?:column|lane|bucket) (?:number )?(\d+)$/u.exec(raw)?.[1]
	if (index) return { kind: 'column', index: spokenNumber(index) - 1 }
	const name =
		/^(.+?)(?:这|那)?一?列$/u.exec(raw)?.[1] ??
		/^(.+?)(?:这|那)一?个?(?:栏目|桶)$/u.exec(raw)?.[1] ??
		/^(?:栏目|桶|列)\s*(.+)$/u.exec(raw)?.[1] ??
		/^(?:column|lane|bucket) (.+)$/u.exec(raw)?.[1] ??
		/^(.+) (?:column|lane|bucket)$/u.exec(raw)?.[1]
	if (name && !/^(?:表格|项目|任务|清单)?列表/u.test(raw)) {
		return { kind: 'column', name: name.replace(/^[“「《"]|[”」》"]$/gu, '').trim() }
	}
}

export function pageCommand(
	text: string,
	page: 'board' | 'calendar' | 'table',
): ColumnCommand | CalendarStep | TablePan | undefined {
	if (page === 'table') {
		const match =
			/^(?:表格)?[向往]?(左|右)(?:翻|滑|移|滚动?)(?:一下|一屏)?$|^(?:scroll |pan |move )?(?:the table )?(left|right)$/u.exec(
				text,
			)
		if (!match) return
		return { kind: 'tablePan', direction: match[1] === '左' || match[2] === 'left' ? 'left' : 'right' }
	}
	return page === 'calendar' ? calendarStep(text) : column(text)
}
