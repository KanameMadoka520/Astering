import {describe, expect, it} from 'vitest'

import {sessionDevice} from './sessionDevice'

describe('session labels', () => {
	it.each([
		['Mozilla/5.0 (Android 13; wv) Version/4.0 Chrome/121.0 Mobile Safari/537.36', 'Android · WebView 121'],
		['Mozilla/5.0 (Windows NT 10.0) Chrome/121.0 Safari/537.36 Edg/122', 'Windows · Edge 122'],
		['Mozilla/5.0 (Linux; Android) Chrome/121.0 Safari/537.36', 'Android · Chrome 121'],
		['Mozilla/5.0 (iPhone; CPU iPhone OS) Version/19.0 Mobile/15 Safari/604.1', 'iPhone · Safari 19'],
		['Mozilla/5.0 (X11; Linux x86_64) Firefox/126.5', 'Linux · Firefox 126'],
	])('identifies familiar clients in %s', (agent, expected) => {
		expect(sessionDevice(agent)).toBe(expected)
	})
	it.each(['Firefox on Linux', 'test tool', 'Mozilla/5.0 bot', undefined])('preserves custom device text %s', agent => {
		expect(sessionDevice(agent)).toBeUndefined()
	})
})
