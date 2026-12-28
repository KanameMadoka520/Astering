import { describe, expect, it } from 'vitest'
import { commands, matchEmoji, token } from './suggestions'

describe('editor suggestions', () => {
	it('detects an inline project member only at a word boundary', () => {
		expect(token('@')).toBe('@')
		expect(token('Hi @john.doe_2')).toBe('@john.doe_2')
		expect(token('联系 @林-星')).toBe('@林-星')
		for (const value of ['mail@example', 'https://a/@user', '@alice ', '@@', '@' + 'a'.repeat(251)])
			expect(token(value)).toBeUndefined()
	})
	it('only offers shortcodes after a word boundary', () => {
		expect(token(':smi')).toBe(':smi')
		expect(token('nav\t:Smi')).toBe(':Smi')
		for (const text of ['https://site', 'A:smi', '9:14', '句子:smi', ':', ':smile:', ':a!', '\ufffc:x'])
			expect(token(text)).toBeUndefined()
	})
	it('prefers shortcode prefixes, accepts tags and caps the results', () => {
		const index = Array.from({ length: 20 }, (_, i) => ({ glyph: '😀', key: 'smiling' + i, search: 'face' }))
		const extra = { glyph: '⭐', key: 'star', search: 'smiling' }
		expect(matchEmoji([extra, ...index], 'SMI')).toEqual(index.slice(0, 15))
		expect(matchEmoji([extra, index[0]], 'face')).toEqual([index[0]])
		expect(matchEmoji(index, '')).toEqual([])
	})
	it('supports both languages and keeps task-only commands out of plain editors', () => {
		expect(token('/head')).toBe('/head')
		expect(token('标题 /标题')).toBe('/标题')
		expect(token('A/B')).toBeUndefined()
		expect(commands('head', true, true).map((item) => item.label)).toEqual(['标题 1', '标题 2', '标题 3'])
		expect(commands('标题', false, true).map((item) => item.label)).toEqual([
			'Heading 1',
			'Heading 2',
			'Heading 3',
		])
		expect(commands('check', false, false)).toEqual([])
		expect(commands('check', false, true)).toHaveLength(1)
	})
})
