// Adapted from Astering .81 frontend/src/helpers/navigation/noteLookup.test.ts.
import { describe, expect, it, vi } from 'vitest'

import { suggestedTargets } from './destinations'
import { parseCommand } from './parse'
import { noteFilters } from './noteLookup'
import { resolveTarget, type Library } from './resolve'

const today = '2026-03-01'

describe('personal notes by date, capture and pin', () => {
	it.each([
		['打开我昨天写的笔记', { filter: 'activity', date: '2026-02-28', unit: 'day' }],
		['上周录的那篇笔记', { filter: 'recorded', date: '2026-02-22', unit: 'week' }],
		['给我看看昨天的课堂录音', { filter: 'recorded', date: '2026-02-28', unit: 'day', topic: '课堂' }],
		['帮我找一下上周录的关于材料力学的笔记', { filter: 'recorded', date: '2026-02-22', topic: '材料力学' }],
		['帮我找昨天提到材料力学的录音', { filter: 'recorded', date: '2026-02-28', topic: '材料力学' }],
		['帮我找昨天的录音里讲到弹性形变的那篇', { filter: 'recorded', date: '2026-02-28', topic: '弹性形变' }],
		['昨天写的物理实验笔记', { filter: 'activity', date: '2026-02-28', topic: '物理实验' }],
		['find notes about sound waves from last week', { date: '2026-02-22', topic: 'sound waves' }],
		[
			'show yesterday’s recordings mentioning elasticity',
			{ date: '2026-02-28', filter: 'recorded', topic: 'elasticity' },
		],
		['上个月创建的文章', { filter: 'created', date: '2026-02-01', unit: 'month' }],
		['我的置顶笔记', { filter: 'pinned' }],
		['打开最近编辑的那篇笔记', { filter: 'latest' }],
		['show my latest note', { filter: 'latest' }],
		['notes I wrote yesterday', { date: '2026-02-28', filter: 'activity' }],
		['recordings from last week', { date: '2026-02-22', filter: 'recorded' }],
		['最近一次录音的内容在哪', { filter: 'latest_recording' }],
		['Take me to the original transcript of my last recording', { filter: 'latest_recording' }],
		['昨天上午的录音', { date: '2026-02-28', filter: 'recorded', dayPart: 'morning' }],
		['昨晚提到海运的录音', { date: '2026-02-28', topic: '海运', inTranscript: true, dayPart: 'evening' }],
		['昨天下午我说到基础力学的那段录音', { filter: 'recorded', topic: '基础力学', dayPart: 'afternoon' }],
	] as const)('uses the account clock in %s', (words, lookup) => {
		expect(parseCommand(words, today)).toMatchObject({ kind: 'open', target: { page: 'notes', lookup } })
	})

	it('keeps literal titles and other destinations intact', () => {
		for (const sentence of [
			'打开昨天录的那篇笔记',
			'找昨天写的所有文章',
			'我今天的笔记',
			'打开最近更新的那篇笔记',
		]) {
			expect(parseCommand(sentence, today)).not.toHaveProperty('target.lookup.topic')
		}
		expect(parseCommand('打开笔记《昨天的录音》', today)).toMatchObject({
			target: { page: 'note', subject: '昨天的录音' },
		})
		expect(parseCommand('打开今天的任务', today)).toMatchObject({ target: { page: 'today' } })
		expect(parseCommand('开始录音', today)).not.toMatchObject({ target: { lookup: { filter: 'recorded' } } })
	})

	it('limits date windows to civil days, user weeks, or a calendar month', () => {
		const spoken = parseCommand('帮我找昨天提到材料力学的录音', today)
		if (spoken.kind !== 'open' || !spoken.target.lookup) throw new Error('Missing spoken topic')
		expect(noteFilters(spoken.target.lookup, 1)).toEqual({
			time_field: 'recorded',
			date_from: '2026-02-28',
			date_until: '2026-03-01',
			transcript_contains: '材料力学',
		})
		expect(noteFilters({ filter: 'recorded', date: today, topic: '课堂' }, 1)).toEqual({
			time_field: 'recorded',
			date_from: '2026-03-01',
			date_until: '2026-03-02',
			q: '课堂',
		})
		expect(noteFilters({ filter: 'recorded', date: '2026-03-01', unit: 'week' }, 1)).toEqual({
			time_field: 'recorded',
			date_from: '2026-02-23',
			date_until: '2026-03-02',
		})
		expect(noteFilters({ filter: 'pinned', date: '2024-02-24', unit: 'month' }, 0)).toEqual({
			pinned: true,
			time_field: 'activity',
			date_from: '2024-02-01',
			date_until: '2024-03-01',
		})
	})

	it('rejects a conflicting model filter and prioritizes the user’s actual date', () => {
		const intent = { page: 'notes', period: 'today', note_filter: 'recorded', subject: '课堂' } as const
		const query = '昨天的课堂录音'
		expect(suggestedTargets({ intent }, query, today)).toMatchObject([
			{ page: 'notes', lookup: { date: '2026-02-28', filter: 'recorded', topic: '课堂' } },
		])
		expect(suggestedTargets({ intent: { ...intent, page: 'calendar' } }, query, today)).toEqual([])
		expect(suggestedTargets({ intent: { ...intent, subject: 'missing' } }, query, today)).toEqual([])
	})

	it('uses a bounded metadata query and refuses to guess if several match', async () => {
		const notes = vi.fn(async () => ({
			items: [
				{ id: 5, title: 'A' },
				{ id: 7, title: 'B' },
			],
			more: false,
		}))
		const library: Library = {
			projects: async () => [],
			views: async () => [],
			documents: async () => ({ items: [], more: false }),
			spaces: async () => [],
			notes,
		}
		const list = await resolveTarget(
			{ page: 'notes', lookup: { filter: 'activity', date: today, unit: 'day' } },
			library,
		)
		expect(list.prompt).toBe('choose')
		expect(list.choices).toHaveLength(2)
		const newest = await resolveTarget({ page: 'notes', lookup: { filter: 'latest' } }, library)
		expect(newest.choices).toMatchObject([{ route: { name: 'notes.detail', params: { noteId: 5 } } }])
		expect(notes).toHaveBeenCalledTimes(2)
	})
})
