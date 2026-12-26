// Ported from Astering .81 frontend/src/helpers/navigation/noteLookup.ts.
import type { NavigationIntent, SpokenNoteSearch } from './wire'
import { addCalendarMonths, calendarRange } from '../../calendar/calendar'
import { calendarSelection, periodDate } from './dates'

export type NoteLookup = {
	filter: NonNullable<NavigationIntent['note_filter']>
	unit?: 'day' | 'week' | 'month'
	date?: string
	topic?: string
	inTranscript?: boolean
	dayPart?: SpokenNoteSearch['day_part']
}

export function noteFilters(lookup: NoteLookup, weekStart: number): SpokenNoteSearch {
	const { date, filter, unit, topic } = lookup
	const scope: SpokenNoteSearch = {
		time_field: filter === 'latest' || filter === 'pinned' ? 'activity' : filter,
		...(lookup.dayPart ? { day_part: lookup.dayPart } : {}),
		...(filter === 'pinned' ? { pinned: true } : {}),
		...(topic && lookup.inTranscript ? { transcript_contains: topic } : topic ? { q: topic } : {}),
	}
	if (!date) return scope
	if (unit === 'month') {
		const first = date.slice(0, 7) + '-01'
		return { ...scope, date_from: first, date_until: addCalendarMonths(first, 1) }
	}
	const { from, to } = calendarRange(unit ?? 'day', date, weekStart)
	return { ...scope, date_from: from, date_until: to }
}

function filterFor(input: string): NoteLookup['filter'] | undefined {
	if (
		/(?:上一次|上次|最后一次|最近一次|最新一?[条段次]?)(?:的|保存的)?(?:录音|录的|听写|转录)|\b(?:latest|last|most recent) (?:voice )?(?:recording|transcript)\b/iu.test(
			input,
		)
	)
		return 'latest_recording'
	if (/录音|录下|录的|录过|听写|口述|转录|\b(?:recordings?|recorded|transcripts?)\b/iu.test(input))
		return 'recorded'
	if (/置顶|\bpinned\b/iu.test(input)) return 'pinned'
	if (
		/最新|最近(?:编辑|更新|修改|写的|的?一篇)|最后(?:写|编辑|修改)|\b(?:latest|most recent|most recently (?:edited|updated))\b/iu.test(
			input,
		)
	)
		return 'latest'
	if (/创建|新建的|\b(?:created|new)\b/iu.test(input)) return 'created'
	if (/最近|\brecent\b/iu.test(input)) return 'activity'
}

// Only lift a literal phrase from an explicit topic or a dated noun.
// Never use the entire spoken instruction as a search query.
function spokenTopic(text: string) {
	const chinese =
		/(?:关于|提到过?|提及|讲到|说到|聊到|包含)(.+?)(?:的|的?[那这]一?[篇段次条份])?(?:文章|笔记|录音|听写|转录|那篇)$/u.exec(
			text,
		)?.[1]
	const english =
		/\b(?:about|mentioning|containing|on the topic of) (.+?)(?: (?:from|on|during|in) (?:yesterday|today|(?:this|last) (?:week|month)))?$/iu.exec(
			text,
		)?.[1]
	const dated =
		/(?:今天|昨天|前天|这周|上周|本周|上个?月|这个?月|本月)(?:录下?|写下?|记下?|创建|新建|修改|编辑|保存|更新)?的(?:那篇|这篇|那份|那次)?(.+?)(?:文章|笔记|录音)$/u.exec(
			text,
		)?.[1]
	const related = /(?:和|与)(.+?)有关的?(?:文章|笔记)?$/u.exec(text)?.[1]
	const topic = (chinese ?? english ?? related ?? dated)?.trim().replace(/(?:的那篇|的这篇|的)$/u, '')
	if (
		topic &&
		topic.length <= 120 &&
		!/^(?:这|那|一|几|第.)(?:篇|条|次|份|个)?$|^(?:全部|所有|我的|我|最新|最近|原始|语音|转录|录音|置顶|个人|几篇|内容|哪些|课堂上)$/u.test(
			topic,
		)
	)
		return topic
}

function dayPart(input: string): NoteLookup['dayPart'] {
	if (/凌晨|早晨|早上|上午|今早|昨早|\bmorning\b/iu.test(input)) return 'morning'
	if (/下午|\bafternoon\b/iu.test(input)) return 'afternoon'
	if (/晚上|今晚|昨晚|\bevening\b/iu.test(input)) return 'evening'
}

// Date filters never rely on a model-generated timestamp. The account's
// calendar takes precedence over a predicted relative period.
export function noteLookup(input: string, today: string, model?: NavigationIntent): NoteLookup | undefined {
	if (
		!model &&
		(!/笔记|文章|录音|听写|转录记录|语音转录|\b(?:notes?|recordings?|transcripts?|article)\b/iu.test(input) ||
			/[“「《"]|网盘|项目|任务|模型|语音设置|语音识别|录音权限|开始录音|\b(?:start recording|project|task|model|permission)\b/iu.test(
				input,
			))
	)
		return
	const dated = input.replace(/昨晚|昨早/gu, '昨天').replace(/今晚|今早/gu, '今天')
	const spoken = calendarSelection(dated, today)
	const period = model?.period ? periodDate(model.period, today) : undefined
	if (spoken.invalid || period?.invalid) return
	const date = spoken.date ?? period?.date
	const unit = spoken.date ? spoken.view : period?.view
	const filter = filterFor(input) ?? model?.note_filter
	if (filter && !['activity', 'created', 'recorded', 'latest_recording', 'pinned', 'latest'].includes(filter))
		return
	const topic = spokenTopic(input) ?? model?.subject
	if (
		!date &&
		((!filter && !topic) ||
			(filter === 'recorded' &&
				!model &&
				!/笔记|所有|之前|全部|录音列表|转录记录|\b(?:my recordings|recordings|transcripts)\b/iu.test(input)))
	)
		return
	const part = date && unit !== 'month' && unit !== 'week' ? dayPart(input) : undefined
	const inTranscript =
		(filter === 'recorded' || filter === 'latest_recording') &&
		date &&
		topic &&
		/(?:提到|提及|说到|聊到|讲到|\bmentioning\b)/iu.test(input)
	return {
		filter: filter ?? 'activity',
		...(date ? { date, unit: unit === 'month' || unit === 'week' ? unit : 'day' } : {}),
		...(topic ? { topic } : {}),
		...(inTranscript ? { inTranscript: true } : {}),
		...(part ? { dayPart: part } : {}),
	}
}
