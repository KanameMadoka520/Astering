import { afterEach, describe, expect, it, vi } from 'vitest'
import { ratio, percent, meters, bytes, duration, measured } from './metric'
import { newer, published } from './release'

afterEach(() => vi.unstubAllGlobals())
describe('status metrics', () => {
	it('distinguishes idle, not sampled and multi-core use', () => {
		expect(percent(0)).toBe('0.0%')
		expect(percent(175)).toBe('175.0%')
		expect(percent(null)).toBe('—')
		expect(percent(Infinity)).toBe('—')
		expect(percent(0.06)).toBe('<0.1%')
		expect(ratio(0, 0)).toBe(null)
		expect(ratio(0, 100)).toBe(0)
	})
	it('does not silently replace the host CPU and RAM with container usage', () => {
		const data = {
			host_metrics_available: false,
			disk_total: 100,
			disk_used: 75,
			application: { cpu_percent: 90, memory_used: 10, memory_limit: 20 },
		}
		expect(meters(data, 'zh-CN').map((r) => r.value)).toEqual([null, null, 75])
		expect(
			meters(
				{ ...data, host_metrics_available: true, cpu_percent: 36, memory_used: 3, memory_total: 12 },
				'en',
			).map((r) => r.value),
		).toEqual([36, 25, 75])
	})
	it('keeps elapsed time and storage sampling distinct', () => {
		expect(bytes(1024 ** 3)).toBe('1.0 GiB')
		expect(bytes(undefined)).toBe('—')
		expect(duration(3600 * 25, 'zh-CN')).toBe('1 天 1 小时 0 分钟')
		expect(duration(0, 'en')).toBe('0m')
		expect(measured('n/a', 'zh-CN')).toBe('—')
	})
})
describe('version marker', () => {
	it('rejects equal, older, development, invalid and unsafe metadata', () => {
		for (const value of [
			'v3.0.0',
			'3.0.0',
			'2.7.1-aster.81',
			'3.0.1-dev',
			'3.0.1-beta.3',
			'<p>3.3.8</p>',
			{},
			null,
		])
			expect(newer('3.0.0', value)).toBe(false)
		expect(newer('2.7.1-tcymc.81', '2.7.1-aster.81')).toBe(false)
		expect(newer('2.7.1-aster.81', '2.7.1-aster.82')).toBe(true)
		expect(newer('3.0.0-dev', '3.0.0')).toBe(true)
		expect(newer('3.0.0', 'v3.0.1')).toBe(true)
	})
	it('reads only a bounded JSON response at the public fixed path without credentials', async () => {
		const signal = new AbortController().signal
		const send = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ version: 'v3.0.3' }))
			.mockResolvedValueOnce(Response.json({ version: 'v3.0.3', pad: 'a'.repeat(2048) }))
			.mockResolvedValueOnce(new Response('{"version":"4.0.0"}'))
		vi.stubGlobal('fetch', send)
		expect(await published('3.0.0', signal)).toBe('v3.0.3')
		expect(send).toHaveBeenCalledWith(
			'/web-version.json',
			expect.objectContaining({
				cache: 'no-store',
				credentials: 'omit',
				redirect: 'error',
				referrerPolicy: 'no-referrer',
			}),
		)
		expect(await published('3.0.0', signal)).toBeUndefined()
		expect(await published('3.0.0', signal)).toBeUndefined()
	})
})
