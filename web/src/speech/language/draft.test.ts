import { describe, it, expect } from 'vitest'
import { draftReference, offerVoiceDraft } from './draft'
import { declinesAction } from './negation'

const at = (route: string, text: string, zh = false) =>
	draftReference(text, new URL(route, 'https://example.test/'), zh)

describe('voice references in an unsent draft', () => {
	it.each(['我没打算删除项目', '别创建这个项目', '不必分享给他', 'No need to send that note.'])(
		'does not offer an explicitly declined action %s',
		(words) => {
			expect(declinesAction(words)).toBe(true)
			expect(offerVoiceDraft(words)).toBe(false)
		},
	)
	it.each(['打开笔记《我没打算去旅行》', '我想查看未完成任务', '去看别的项目', '不是第二个，是第一个'])(
		'does not confuse negation in a title or a filter with a command %s',
		(words) => {
			expect(declinesAction(words)).toBe(false)
		},
	)
	it.each([
		['/notes/42?search=secret#text', '帮我整理这篇笔记', '/notes/42', 'Note #42'],
		['/notes/8/', 'Summarize this transcript', '/notes/8', 'Note #8'],
		['/tasks/13?comment=21', 'Move this task to Monday', '/tasks/13', 'Task #13'],
		['/projects/7/35?sort=name&task=19#comment', '总结当前任务', '/tasks/19', 'Task #19'],
		['/projects/7/32?q=private', 'summarise this project', '/projects/7', 'Project #7'],
		['/projects/7/settings/share', '分析一下当前的项目', '/projects/7', 'Project #7'],
		['/projects/7/settings/background', 'Update this project', '/projects/7', 'Project #7'],
		['/compass/spaces/204?kind=principle', '总结这个星图空间', '/compass/spaces/204', 'Space #204'],
	])('reduces %s to a literal internal path', (route, words, path, label) => {
		expect(at(route, words)).toEqual({ path, label })
	})
	it('uses the interface language and accepts ASR token spaces', () => {
		expect(at('/notes/7?kind=private', '帮我 整 理 这 篇 笔 记', true)).toEqual({
			path: '/notes/7',
			label: '笔记 #7',
		})
	})
	it.each([
		['/notes/0', '总结这篇笔记'],
		['/notes/0007', '翻译当前笔记'],
		['/notes/-1', '总结这篇文章'],
		['/notes/9007199254740992', '总结这篇笔记'],
		['/notes/8/edit', '总结这篇笔记'],
		['/notes/8', '总结这篇笔记，验证码是 1234'],
		['/notes/8', '别帮我整理这篇笔记'],
		['/notes/8', '打开这篇笔记'],
		['/notes/8', '修改这个任务'],
		['/tasks/9?task=4', '修改这个任务'],
		['/projects/7/32?task=-9', '修改这个任务'],
		['/projects/7/32?task=9&task=1', '修改这个任务'],
		['/projects/7/32?task=9', '修改这个项目'],
		['/projects/7/history', '修改这个项目'],
		['/projects/7/32#chat', '创建一个任务'],
		['/compass/spaces/7/settings', '修改这个空间'],
		['/user/settings/ai?task=8', '修改这个任务'],
	])('will not borrow %s for %s', (route, words) => {
		expect(at(route, words)).toBeUndefined()
	})
})
