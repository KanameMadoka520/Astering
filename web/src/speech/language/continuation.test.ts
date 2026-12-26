// Adapted from Astering .81 frontend/src/helpers/navigation/continuation.test.ts.
import { describe, expect, it } from 'vitest'

import { completePart, unfinishedPart } from './continuation'
import { parseCommand } from './parse'

const today = '2026-03-05'

describe('repair a premature ASR endpoint', () => {
	it.each([
		['打开。', '笔记', { page: 'notes' }],
		['帮我打开', '星海项目的看板', { page: 'board', subject: '星海' }],
		['打开星海项目里的', '任务讲义', { page: 'task', subject: '讲义', inProject: '星海' }],
		['Please open the', 'drive', { page: 'drive' }],
		['open note named', 'Review', { page: 'note', subject: 'Review' }],
	])('treats %s and %s as a single request', (first, last, target) => {
		const part = unfinishedPart(first)
		expect(part).toBeTruthy()
		expect(parseCommand(completePart(part!, last, today), today)).toMatchObject({ kind: 'open', target })
	})
	it.each([
		'开',
		'不要打开',
		'删除以后打开',
		'第一个',
		'这是我的',
		'打开网盘',
		'刚才那篇',
		'第一',
		'明天看一下',
		'yes',
		'take me home',
		'please stop',
		'那就算了',
		'打开任务《到》',
	])('does not hold a complete, unsafe or unrelated utterance: %s', (words) => {
		expect(unfinishedPart(words)).toBeUndefined()
	})
	it.each([
		'取消',
		'停止语音控制',
		'不是',
		'别去',
		'再打开首页',
		'打开笔记',
		'回到刚才那篇',
		'删除任务',
		'第一个',
		'是的',
		'actually, I meant the drive',
		'https://example.test/a',
		'stop',
		'open drive',
	])('discards the partial for %s', (reply) => {
		expect(completePart('打开星海项目里的', reply, today)).toBe(reply)
	})
})
