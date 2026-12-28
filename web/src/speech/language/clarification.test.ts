// Adapted from Astering .81 frontend/src/helpers/navigation/clarification.test.ts.
import { describe, expect, it } from 'vitest'

import { answerSelection, fitsRequest } from './clarification'
import type { Resolution } from './resolve'

const result: Resolution = {
	prompt: 'choose',
	choices: ['Blue school', 'Green school', 'Music class'].map((label) => ({
		page: 'note',
		label,
		target: { page: 'note', subject: label },
	})),
}

describe('one-turn clarification', () => {
	it('answers by exact title inside the offered set without assuming intent from a question', () => {
		expect(answerSelection('Green school', result, true)).toEqual({ kind: 'pick', index: 1 })
		expect(answerSelection('green SCHOOL?', result, true)).toEqual({ kind: 'clarify' })
		expect(answerSelection('Green school', { ...result, prompt: 'more' }, true)).toEqual({ kind: 'clarify' })
		expect(
			answerSelection('Green school', { ...result, choices: [...result.choices, result.choices[1]] }, true),
		).toMatchObject({ kind: 'subset', choices: [result.choices[1], result.choices[1]] })
		expect(answerSelection('Green school', result, false)).toBeUndefined()
	})
	it.each([
		['最后一个', 2],
		['倒数第二篇吧', 1],
		['选第一篇', 0],
		['last one', 2],
		['the second to last one', 1],
		['标题带 Green 的那篇', 1],
		['名字里有Music的那个', 2],
		['选有 Blue 的', 0],
		['the one with Green', 1],
		['不是第一个是第二个', 1],
		['第2篇', 1],
	] as const)('uses the visible choices for %s', (words, index) => {
		expect(answerSelection(words, result)).toEqual({ kind: 'pick', index })
	})

	it.each(['倒数第七个', '最后一个吗？', '第一篇还是第二篇', '带不存在的那个'])(
		'keeps the question open: %s',
		(input) => {
			expect(answerSelection(input, result)).toEqual({ kind: 'clarify' })
		},
	)

	it('preserves multiple matches, rejects a truncated last item, and lets new commands replace the question', () => {
		expect(answerSelection('名字带 school 的那篇', result)).toMatchObject({
			kind: 'subset',
			choices: result.choices.slice(0, 2),
		})
		expect(answerSelection('最后一个', { ...result, prompt: 'more' })).toEqual({ kind: 'clarify' })
		expect(answerSelection('选最后一个', undefined)).toBeUndefined()
		expect(answerSelection('打开笔记里的第三篇', result)).toBeUndefined()
		expect(answerSelection('换到日历', result)).toBeUndefined()
		expect(answerSelection('删除第二篇', result)).toBeUndefined()
	})

	it('a fallback cannot lose a spoken subject or task scope, or use a guessed project', () => {
		const subject = '实验方案'
		const request = { page: 'task', subject, inProject: '星海' } as const
		expect(fitsRequest({ page: 'task', subject }, request)).toBe(false)
		expect(fitsRequest({ page: 'task', subject, inProject: '星云' }, request)).toBe(false)
		expect(fitsRequest(request, request)).toBe(true)
		expect(fitsRequest({ page: 'notes' }, { page: 'note', subject })).toBe(false)
		expect(fitsRequest({ page: 'project', subject: '新' }, { page: 'project', subject: '同名' })).toBe(false)
		expect(fitsRequest({ page: 'drive' }, { page: 'note', subject })).toBe(false)
		expect(fitsRequest({ page: 'board' }, { page: 'board', subject: '星海' })).toBe(false)
		expect(fitsRequest({ page: 'board', subject: '星海' }, { page: 'board', subject: '哦星海的' })).toBe(true)
	})
})
