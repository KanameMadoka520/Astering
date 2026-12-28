import { describe, expect, it } from 'vitest'
import { sessionDevice } from './sessionDevice'

describe('session device labels', () => {
	it.each([
		['Mozilla/5.0 (Android 13; wv) Version/4.0 Chrome/121.0 Mobile Safari/537.36', 'Android · WebView 121'],
		['Mozilla/5.0 (Windows NT 10.0) Chrome/121.0 Safari/537.36 Edg/122', 'Windows · Edge 122'],
		['Mozilla/5.0 (Linux; Android) Chrome/121.0 Safari/537.36', 'Android · Chrome 121'],
		['Mozilla/5.0 (iPhone; CPU iPhone OS) Version/19.0 Mobile/15 Safari/604.1', 'iPhone · Safari 19'],
		['Mozilla/5.0 (X11; Linux x86_64) Firefox/126.5', 'Linux · Firefox 126'],
		['Mozilla/5.0 (iPad) CriOS/120.1 Safari/603', 'iPad · Chrome 120'],
		['Mozilla/5.0 (Android) SamsungBrowser/24.0 Chrome/120.0', 'Android · Samsung Internet 24'],
		['Mozilla/5.0 (CrOS) Chrome/145.0 OPR/133', 'ChromeOS · Opera 133'],
	])('keeps the most specific known browser for %s', (agent, expected) => {
		expect(sessionDevice(agent)).toBe(expected)
	})
	it.each([
		'Firefox on Linux',
		'test tool',
		'Mozilla/5.0 bot',
		undefined,
		'Mozilla/5.0 Chrome/123' + 'x'.repeat(2048),
	])('leaves custom and unrecognized labels alone', (agent) => expect(sessionDevice(agent)).toBeUndefined())
})
