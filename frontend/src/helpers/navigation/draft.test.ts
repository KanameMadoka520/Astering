import {describe, expect, it} from 'vitest'

import {draftReference, offerVoiceDraft} from './draft'
import {parseCommand} from './parse'

describe('optional transfer to a reviewed Arona draft', () => {
	it.each([
		'请把研究计划项目共享给同事', '给海港项目换个背景图',
		'帮我明天上午十点提醒开班会', '帮我整理一下今天的录音',
		'明天三点提醒我交作业', '把这条任务设成已完成', '问阿罗娜下周怎么安排更好',
		'明早帮我记一条任务', '帮我给项目建个看板', '安排一场周一的会议',
		'Please update my project', 'Ask Arona to outline the next steps',
		'create a task for 9am', 'remind me to read my notes tomorrow',
	])('keeps actionable speech out of page matching and remote interpretation: %s', input => {
		expect(parseCommand(input, '2026-03-08').kind).toBe('blocked')
		expect(offerVoiceDraft(input)).toBe(true)
	})

	it.each([
		'打开日历然后进入网盘', '不要创建任务', '不是，我说错了，删除任务', '谁能打开我的笔记？',
		'删除密码', '帮我创建任务，密 钥是测试', '帮我创建这个项目 https://example.test/abc',
		'打开设置', '删除abc@sample.invalid', '请帮我总结验证码', 'ask arona about my api key',
		'add user\tname', 'create a task with secret abc', 'do not change my project',
		'add a note with client secret abc', 'create a task with secret project', 'add secret: project',
		'帮我整理一段' + '很长'.repeat(140), '创建任务 sk-test-example-secret',
	])('offers no transfer for unsafe or ambiguous speech: %s', input => {
		expect(offerVoiceDraft(input)).toBe(false)
	})

	it.each(['打开阿罗娜', '打开星海项目共享设置', '明天什么安排', '打开今天创建的笔记', '最近的提醒在哪里',
		'Open the Secret project', 'Open my secret note', 'Show my secret tasks', 'Open project task-list'])(
		'leaves read-only navigation intact: %s', input => {
			expect(offerVoiceDraft(input)).toBe(false)
			expect(parseCommand(input, '2026-03-08').kind).not.toBe('blocked')
		})
})


describe('opt-in source link for a demonstrative', () => {
	it.each([
		['帮我整理这篇笔记', 'notes.detail', 'noteId', 'note'],
		['帮我把这个项目共享给同事', 'project.view', 'projectId', 'project'],
		['Summarize this task', 'task.detail', 'id', 'task'],
		['帮我整理当前空间的资料', 'compass.space', 'spaceId', 'compass'],
	] as const)('offers a visible ID without exposing other route parameters for %s', (words, name, key, page) => {
		const link = draftReference(words, {name, params: {[key]: '14', other: 'private'}})
		expect(link).toMatchObject({page, id: '14'})
		expect(link?.route.params).toEqual({[key]: '14'})
	})
	it('never inherits a hidden page, injects a query or binds a reference to a different target', () => {
		const words = '帮我总结这篇笔记'
		expect(draftReference(words, {name: 'notes.detail', params: {noteId: '4?other=1'}})).toBeUndefined()
		expect(draftReference(words, {name: 'task.detail', params: {noteId: '4'}})).toBeUndefined()
		expect(draftReference('帮我总结上一篇笔记', {name: 'notes.detail', params: {noteId: '4'}})).toBeUndefined()
	})
})
