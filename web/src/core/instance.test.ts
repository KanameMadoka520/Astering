import { describe, expect, it } from 'vitest'
import { legalLink } from './instance'
describe('public site links', () => {
	it.each(['https://legal.example/p', 'http://example.test/privacy'])('accepts web URLs %s', (url) => {
		expect(legalLink(url)).toBe(url)
	})
	it.each([
		undefined,
		'',
		'no',
		'data:text/plain,x',
		'javascript:alert(1)',
		'//site',
		'https://name:password@legal.example',
	])('ignores malformed or unsafe links %s', (url) => {
		expect(legalLink(url)).toBeUndefined()
	})
})
