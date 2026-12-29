import { describe, it, expect } from 'vitest'
import type { Automation, Settings } from '@sdk/types.gen'
import {
	draft,
	spec,
	makeRule,
	choices,
	templates,
	describe as label,
	estimate,
	runFailure,
	runFeedback,
	stamp,
	toggleSpec,
} from './model'
import { route } from '../core/navigation.svelte'
const source: Automation = {
	kind: 'reminder',
	timezone: 'America/New_York',
	title: '调度',
	prompt: '核对安排',
	schedule: { kind: 'once', at: '2027-11-07T06:30:45.123456Z' },
}
describe('private scheduled work', () => {
	it('keeps the original project restrictions and schedule when pausing', () => {
		const row: Automation = {
			...source,
			id: 'item',
			revision: 42,
			enabled: true,
			kind: 'agent',
			options: {
				write_project_ids: [8],
				mcp_server_ids: ['lab'],
				mode: 'write',
				approval: 'review',
				tool_modules: { notes: 'off', project_tasks: 'read' },
			},
		}
		const paused = toggleSpec(row)
		expect(paused.enabled).toBe(false)
		expect(paused).not.toHaveProperty('id')
		expect(paused).not.toHaveProperty('revision')
		expect(paused.options).toStrictEqual(row.options)
		expect(toggleSpec(paused).schedule).toStrictEqual(row.schedule)
	})
	it('uses the plan zone for weekdays and custom weeks, skipping spring gaps and the second folded slot', () => {
		const slot = (zone: string, after: string, schedule: Automation['schedule']) =>
			estimate(schedule!, zone, Date.parse(after))
		expect(slot('Asia/Shanghai', '2026-12-25T01:10:00Z', { kind: 'weekdays', time: '09:10' })).toBe(
			'2026-12-28T01:10:00.000Z',
		)
		expect(
			slot('Asia/Shanghai', '2026-12-25T01:10:00Z', { kind: 'weekly', weekdays: [0, 3], time: '00:00' }),
		).toBe('2026-12-26T16:00:00.000Z')
		expect(slot('America/New_York', '2027-03-14T01:00:00Z', { kind: 'daily', time: '02:25' })).toBe(
			'2027-03-15T06:25:00.000Z',
		)
		expect(slot('America/New_York', '2027-11-07T05:35:00Z', { kind: 'daily', time: '01:30' })).toBe(
			'2027-11-08T06:30:00.000Z',
		)
		expect(slot('America/New_York', '2027-11-07T05:35:00Z', source.schedule)).toBe(source.schedule!.at)
	})
	it('skips missing dates and keeps intervals in elapsed minutes', () => {
		expect(
			estimate({ kind: 'monthly', day: 31, time: '10:00' }, 'UTC', Date.parse('2027-01-31T10:00:00Z')),
		).toBe('2027-03-31T10:00:00.000Z')
		expect(
			estimate(
				{ kind: 'yearly', month: 2, day: 29, time: '10:00' },
				'UTC',
				Date.parse('2096-02-29T10:00:00Z'),
			),
		).toBe('2104-02-29T10:00:00.000Z')
		expect(
			estimate(
				{ kind: 'interval', interval_minutes: 90 },
				'America/New_York',
				Date.parse('2027-11-07T05:00:00Z'),
			),
		).toBe('2027-11-07T06:30:00.000Z')
	})
	it('does not silently replace an unsupported zone or translate raw server errors', () => {
		const original = { ...source, timezone: 'Missing/Zone' }
		expect(draft(original).zone).toBe(original.timezone)
		expect(spec(draft(original))).toBeUndefined()
		expect(stamp('2027-11-07T05:30:00Z', original.timezone, true)).toBe('—')
		expect(runFailure('MODEL_AUTOMATION_DENIED', true)).toContain('未授权')
		expect(runFailure('MODEL_NOT_CONFIGURED', false)).toContain('Choose a model')
		expect(runFailure('untrusted', true)).not.toContain('untrusted')
	})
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

describe('manual run receipt feedback', () => {
	it.each([
		['running', '执行中。可离开此页，执行会继续。', 'Run in progress. You can leave this page.'],
		['succeeded', '执行已完成。', 'Run completed.'],
		['failed', '执行失败。请查看执行记录。', 'Run failed. Check the run details.'],
		['interrupted', '执行已中断，结果可能不完整。', 'Run interrupted. The result may be incomplete.'],
		['canceled', '执行已停止。已完成的改动会保留。', 'Run stopped. Completed changes remain.'],
		['needs_attention', '执行需要处理。请查看执行记录。', 'Run needs attention. Check the run details.'],
	])('describes a %s receipt in both languages', (status, chinese, english) => {
		expect(runFeedback(status, true)).toBe(chinese)
		expect(runFeedback(status, false)).toBe(english)
	})

	it.each([undefined, '', 'queued', 'sent', 'constructor'])(
		'asks the user to verify the result when the execution status is %s',
		(status) => {
			expect(runFeedback(status, true)).toBe('已收到执行回执。请查看历史记录核对结果。')
			expect(runFeedback(status, false)).toBe('Run receipt received. Check the history for the outcome.')
		},
	)
})
