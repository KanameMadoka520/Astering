import { describe, expect, it } from 'vitest'
import { blocks } from './markdown'
import { simpleParagraph } from './paragraph'

describe('text-only response path', () => {
	it.each([
		'The survey is complete.',
		'明天下午 3:00 已安排好。',
		'他说：“Ready!” – Aster, Dec 29.',
		'A-10 / B-20 (3.4% done)',
		'🌠 下午去查收',
		'Part 1: a, b and c',
		'3.14',
	])('has the same text as one ordinary Markdown paragraph: %s', (text) => {
		expect(simpleParagraph(text)).toBe(true)
		const parts = blocks(text)
		expect([...parts]).toMatchObject([{ type: 'paragraph', tokens: [{ type: 'text', raw: text }] }])
	})

	it.each([
		'',
		' ',
		'\n',
		' title',
		'title ',
		'intro\n===',
		'# header',
		'1) List',
		'999999999. Item',
		'**bold**',
		'a\\*b',
		'one\rtwo',
		'x\ty',
		'---',
		'✓ &amp; done',
		'a | b',
		'www.example.org',
		'ftp://example.org',
		'https://example.org',
		'Visit WWW.EXAMPLE.COM',
		'name@example.test',
		'<https://example.org>',
		'[A](/projects)',
		'![art](https://example.org/a.png)',
		'one\ntwo',
		'a \u0000 b',
		'a ~b~ c',
		'<i>Text</i>',
		'`code`',
		'_emphasis_',
		'a'.repeat(4097),
	])('preserves the full renderer for ambiguous text %#', (text) => {
		expect(simpleParagraph(text)).toBe(false)
	})
})
