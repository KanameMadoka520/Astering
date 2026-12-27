import { describe, it, expect } from 'vitest'
import { allowPreparation } from './prepare'
describe('board resource preparation', () => {
	it('never speculates with a metered or very slow connection', () => {
		expect(allowPreparation({ saveData: true, effectiveType: '4g' })).toBe(false)
		expect(allowPreparation({ effectiveType: 'slow-2g' })).toBe(false)
		expect(allowPreparation({ effectiveType: '2g' })).toBe(false)
		expect(allowPreparation({ effectiveType: '3g' })).toBe(true)
		expect(allowPreparation(undefined)).toBe(true)
	})
})
