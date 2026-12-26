import { describe, it, expect } from 'vitest'
import type { Automation, Settings } from '@sdk/types.gen'
import { draft, spec, makeRule, choices, templates, describe as label } from './model'
import { route } from '../core/navigation.svelte'
const source: Automation = {
	kind: 'reminder',
	timezone: 'America/New_York',
	title: '调度',
	prompt: '核对安排',
	schedule: { kind: 'once', at: '2027-11-07T06:30:45.123456Z' },
}
describe('private scheduled work', () => {
	it('round-trips an existing second occurrence, retaining seconds on pause', () => {
		const d = draft(source)
		expect(d.when).toEqual('2027-11-07T01:30')
		expect(d.fold).toBe(1)
		d.enabled = false
		expect(spec(d, source)?.schedule).toEqual(source.schedule)
		d.fold = 0
		expect(makeRule(d, source)?.at).toBe('2027-11-07T05:30:00.000Z')
		d.when = '2027-03-14T02:25'
		expect(spec(d)).toBeUndefined()
	})
	it('keeps reminder scope independent from assistant settings', () => {
		const d = draft(source)
		d.scenario.options.allow_delete = true
		d.scenario.options.write_project_ids = [1]
		d.scenario.options.mcp_server_ids = ['do-not-leak']
		expect(spec(d)).not.toHaveProperty('options')
	})
	it('includes exact policy and removes irrelevant fields with interval changes', () => {
		const d = draft(templates(true)[0], 'Asia/Shanghai')
		expect(spec(d)?.options).toMatchObject({
			approval: 'unattended',
			mode: 'read',
			allow_delete: false,
			write_project_ids: [],
			mcp_server_ids: [],
		})
		d.schedule = 'interval'
		d.interval = 0
		expect(spec(d)).toBeUndefined()
		d.interval = 1
		expect(spec(d)?.schedule).toEqual({ kind: 'interval', interval_minutes: 1 })
		d.zone = 'Missing/Zone'
		expect(spec(d)).toBeUndefined()
	})
	it('requires explicit valid weekdays and preserves leap days', () => {
		const d = draft(templates(true)[1], 'Asia/Shanghai')
		for (const days of [[], [7], [0, 0]]) {
			d.days = days
			expect(makeRule(d)).toBeUndefined()
		}
		d.days = [0, 5, 1]
		expect(makeRule(d)).toEqual({ kind: 'weekly', weekdays: [1, 5, 0], time: '17:00' })
		expect(label(spec(d)!, true)).toContain('一、五、日')
		d.schedule = 'yearly'
		d.month = 2
		d.day = 30
		expect(makeRule(d)).toBeUndefined()
		d.day = 29
		expect(makeRule(d)).toEqual({ kind: 'yearly', month: 2, day: 29, time: '17:00' })
		d.schedule = 'monthly'
		d.day = 31
		expect(makeRule(d)).toEqual({ kind: 'monthly', day: 31, time: '17:00' })
	})
	it('requires a separate background grant and does not infer it from chat access', () => {
		const models = choices({
			shared_connections: [
				{ kind: 'chat', id: 'shared-1', allow_automations: false },
				{ kind: 'chat', id: 'shared-2', allow_automations: true },
				{ kind: 'transcription', id: 'shared-3', allow_automations: true },
			],
		} as Settings)
		expect(models.map((m) => m.allowed)).toEqual([false, true])
	})
	it('routes directory and private deep links only', () => {
		for (const [path, name] of [
			['', 'automations'],
			['/32cd732b-14d0-491b-94af-a9dc0d4c256d', 'automations'],
			['/x', 'missing'],
			['/new', 'missing'],
		])
			expect(route(new URL('https://lab.invalid/automations' + path)).name).toBe(name)
	})
})
