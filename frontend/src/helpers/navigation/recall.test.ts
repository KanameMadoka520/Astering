import {describe, expect, it} from 'vitest'

import {parseCommand} from './parse'
import {recallTarget, voiceLocation} from './recall'

describe('relative destinations within a voice session', () => {
	it.each([
		['回到刚刚那篇', 'note'],
		['回到刚才那篇笔记', 'note'],
		['请打开刚才我看过的那篇文章', 'note'],
		['回到刚打开的项目', 'project'],
		['刚才那个项目的看板', 'board'],
		['打开我刚才去过的那个项目', 'project'],
		['回到上次那个看板', 'board'],
		['上面那个项目的历史版本', 'versions'],
		['打开刚才那个任务', 'task'],
		['Go back to that note', 'note'],
		['Reopen the earlier project', 'project'],
	])('parses %s with no name or ID', (input, page) => {
		expect(parseCommand(input, '2026-12-20')).toEqual({kind: 'recall', page})
	})

	it('preserves explicit titles, relative steps, and the read-only boundary', () => {
		expect(parseCommand('打开笔记《刚才那个任务》', '2026-12-20')).toEqual({
			kind: 'open',
			target: {page: 'note', subject: '刚才那个任务'},
		})
		expect(parseCommand('不要打开刚才的文章', '2026-12-20').kind).toBe('blocked')
		expect(parseCommand('删除刚才那个项目', '2026-12-20').kind).toBe('blocked')
		expect(parseCommand('上一篇', '2026-12-20', 'notes').kind).toBe('noteStep')
	})

	it('binds only the requested type and never falls back to another slot', () => {
		const history = [
			voiceLocation('note', {noteId: '44'}),
			voiceLocation('versions', {projectId: '53'}),
			voiceLocation('note', {noteId: '74'}),
			voiceLocation('task', {id: '82', projectId: '53'}),
		]
		expect(recallTarget(history, 'note')).toEqual({page: 'note', subject: '#74'})
		expect(recallTarget(history, 'note', 1)).toEqual({page: 'note', subject: '#44'})
		expect(recallTarget(history, 'board', 2)).toEqual({page: 'board', subject: '#53'})
		expect(recallTarget(history, 'task', 4)).toEqual({page: 'task', subject: '#82'})
		expect(recallTarget(history, 'board', 4)).toBeUndefined()
		expect(recallTarget(history, 'drive')).toBeUndefined()
		for (const position of [0, -1, 1.1, 2, 4, 5, NaN, 44]) {
			expect(recallTarget(history, 'note', position)).toBeUndefined()
		}
		expect(voiceLocation('note', {noteId: ['74']})).toEqual({page: 'note'})
		expect(voiceLocation('note', {noteId: '../8'})).toEqual({page: 'note'})
		expect(voiceLocation('drive', {id: '82'})).toEqual({page: 'drive'})
	})
})
