import {describe, expect, it} from 'vitest'

import {aliasTarget, currentBookmark, mightBeAlias, safeAlias, validPhrase, type SpokenAlias} from './aliases'
import {parseCommand} from './parse'
import {resolveTarget} from './resolve'

const entries: SpokenAlias[] = [
	{page: 'board', resource_id: 8, phrase: '我的自习室'},
	{page: 'calendar', phrase: 'Office Hours'},
]

describe('deliberately named destinations', () => {
	it.each(['我的自习室', '请帮我打开我的自习室吧', '我的 自习 室。', '阿罗娜，带我去我的自习室'])(
		'resolves an entire name in %s', words => {
			expect(aliasTarget(entries, words)).toEqual({page: 'board', subject: '#8'})
		},
	)
	it('does not send partial names to the assistant or swallow arbitrary commands', () => {
		expect(mightBeAlias(entries, '请打开我的自')).toBe(true)
		expect(mightBeAlias(entries, 'take me to office')).toBe(true)
		expect(aliasTarget(entries, 'Show me OFFICE hours!')).toEqual({page: 'calendar'})
		expect(aliasTarget(entries, '我在我的自习室')).toBeUndefined()
		expect(aliasTarget(entries, '打开我的自习室的笔记')).toBeUndefined()
		expect(aliasTarget(entries, '不要打开我的自习室')).toBeUndefined()
	})
	it.each(['', 'a', '  a  ', 'a'.repeat(49), '取消', '停止语音控制', '是的', '第一个',
		'去删掉本周任务', 'Open https://example.invalid/', 'return to /notes/1', 'go back', 'yes'])(
		'reserves %s for the normal safety and confirmation checks', phrase => {
			expect(validPhrase(phrase)).toBe(false)
		},
	)
	it('lets users rename a newly reserved shortcut without breaking other commands', () => {
		const shortcut: SpokenAlias = {page: 'calendar', phrase: '第一个'}
		expect(safeAlias(shortcut)).toBe(true)
		expect(aliasTarget([shortcut], '打开第一个')).toBeUndefined()
		expect(aliasTarget([shortcut, ...entries], '我的自习室')).toHaveProperty('page', 'board')
	})
	it('rejects arbitrary addresses including model-like targets and non-numeric resource links', () => {
		expect(safeAlias({page: 'drive', phrase: '工作文件'})).toBe(true)
		expect(safeAlias({page: 'task.detail', phrase: 'space bar'})).toBe(false)
		expect(safeAlias({page: 'project', phrase: 'space bar'})).toBe(false)
		expect(safeAlias({page: 'note', phrase: 'space bar', resource_id: -1})).toBe(false)
		expect(safeAlias({page: 'drive', phrase: 'word up', resource_id: 1})).toBe(false)
	})
	it('keeps only sanctioned resource numbers and never uses underlying project data in overlays', () => {
		const route = {name: 'task.detail', params: {id: '23', projectId: '44'}, query: {q: 'private'}}
		expect(currentBookmark(route, 'board')).toEqual({page: 'task', resource_id: 23})
		expect(currentBookmark({...route, name: 'project.view'}, 'board')).toEqual({page: 'board', resource_id: 44})
		for (const kind of ['list', 'table', 'gantt'] as const) {
			expect(currentBookmark({...route, name: 'project.view'}, kind)).toEqual({page: kind, resource_id: 44})
		}
		expect(currentBookmark({...route, name: 'project.settings.delete'})).toBeUndefined()
		expect(currentBookmark({name: 'compass.space', query: {kind: 'note'}, params: {spaceId: '2'}}))
			.toEqual({page: 'journal', resource_id: 2})
	})
	it('rechecks a spoken shortcut after losing access instead of opening the stored resource', async () => {
		const words = '打开我的自习室'
		expect(parseCommand(words, '2026-04-04').kind).not.toBe('blocked')
		const result = await resolveTarget(aliasTarget(entries, words)!, {
			projects: async () => [],
			views: async () => [],
			documents: async () => ({items: [], more: false}),
			spaces: async () => [],
		})
		expect(result.choices).toHaveLength(0)
	})
})
