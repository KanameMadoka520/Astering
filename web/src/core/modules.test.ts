import { describe, expect, it } from 'vitest'
import { modules } from './modules'

describe('Astering native feature discovery', () => {
	it('discards unknown and repeated keys and a stale previous server response', () => {
		for (const item of [
			undefined,
			'',
			{},
			{ astering_modules: 'administration' },
			{ enabled_pro_features: ['admin_panel'] },
		])
			expect(modules(item)).toEqual([])
		expect(
			modules({ astering_modules: ['unknown', null, 'time_tracking', 'time_tracking', 'invitations'] }),
		).toEqual(['invitations', 'time_tracking'])
	})
})
