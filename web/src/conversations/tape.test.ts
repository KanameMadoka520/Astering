import { describe, expect, it } from 'vitest'
import { blocks } from './markdown'
import { headerOf, openFence, TAIL_LIMIT } from './tape'

describe('streaming Markdown boundaries', () => {
	it('carries only a complete table header into the next lexer pass', () => {
		const header = '|地区|data|\n|---|----|\n'
		const payload = header + '|北京|1|\n'
		expect(headerOf(payload)).toBe(header)
		expect(headerOf(payload.trimEnd())).toBeUndefined()
		expect(headerOf('a | b\n---|---\n')).toBeUndefined()
		expect(blocks(header + '|武汉|**2**|\n')[0]).toMatchObject({ type: 'table' })
	})
	it('leaves nested and already closed blocks to Marked', () => {
		expect(openFence('    ~~~\n')).toBeUndefined()
		expect(openFence('~~~\n<iframe>\n~~~\n')).toBeUndefined()
		expect(openFence('```\n\n```   \n')).toBeUndefined()
		expect(openFence('~~~\npartial')).toBeUndefined()
	})
	it('recognizes only legal endings of an open fence, even across chunks', () => {
		const stop = openFence('~~~~ts\nconst x = 1\n')
		expect(stop?.test('~~~\n')).toBe(false)
		expect(stop?.test('    ~~~~\n')).toBe(false)
		expect(stop?.test(' ```` \n')).toBe(false)
		expect(stop?.test('~~~~in a line\n')).toBe(false)
		expect(stop?.exec('x\n   ~~~~~ \n[end]')?.index).toBe(2)
	})
	it('never advances offsets over normalizations or hidden reference definitions', () => {
		for (const text of ['<img src=x>\n\n# 标题 🐟\n', '[a][b]\n\n[b]: /notes/3\n']) {
			expect(
				blocks(text)
					.map((token) => token.raw)
					.join(''),
			).toBe(text)
		}
		expect(TAIL_LIMIT).toBeLessThanOrEqual(8192)
	})
})
