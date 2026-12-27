import { describe, it, expect } from 'vitest'
import { remaining, retryAt } from './retry'

describe('账户限流倒计时', () => {
	it('按秒递减，向上取整，回到前台直接校正', () => {
		const deadline = retryAt(new Headers({ 'retry-after': '32' }), 888)!
		expect(deadline).toBe(32888)
		expect(remaining(deadline, 1887)).toBe(32)
		expect(remaining(deadline, 1888)).toBe(31)
		expect(remaining(deadline, 32887)).toBe(1)
		expect(remaining(deadline, 32888)).toBe(0)
		expect(remaining(deadline, 99999)).toBe(0)
	})
	it('HTTP 日期和备用 Unix 秒优先采用服务器时钟', () => {
		const now = Date.parse('Sat, 26 Dec 2026 04:32:00 GMT')
		const date = 'Sun, 27 Dec 2026 04:32:00 GMT'
		expect(retryAt(new Headers({ date, 'retry-after': 'Sun, 27 Dec 2026 04:33:01 GMT' }), now)).toBe(
			now + 61000,
		)
		expect(
			retryAt(new Headers({ date, 'x-ratelimit-reset': String(Date.parse(date) / 1000 + 61) }), now),
		).toBe(now + 61000)
		expect(
			retryAt(
				new Headers({ date, 'retry-after': '15', 'x-ratelimit-reset': String(Date.parse(date) / 1000 + 61) }),
				now,
			),
		).toBe(now + 15000)
	})
	it.each(['', 'abc', '-1', '1.5', '2e5', '9007199254740991', '29 Oct 1986 00:01 GMT'])(
		'不伪造延迟 %s',
		(header) => {
			expect(retryAt(new Headers({ 'retry-after': header }))).toBeUndefined()
		},
	)
})
