import { describe, expect, it } from 'vitest'
import { entries, time, alertFor, inherited, unreadCount } from './model'
import { validation, draftFrom, normalize } from './delivery'

const t = {
	task: { id: 5, title: '会面', identifier: '-7' },
	project: { id: 3, title: '测绘' },
	doer: { id: 4, name: '船员' },
}
function render(name: string, notification: unknown, lang: 'zh-CN' | 'en' = 'zh-CN') {
	return alertFor({ id: 9, name, notification }, 6, lang)
}
describe('Site notifications', () => {
	it('ignores malformed and duplicate rows', () => {
		expect(entries([{ id: 0 }, { id: 4 }, { id: NaN }, { id: 4 }, { id: 5 }]).map((n) => n.id)).toEqual([
			4, 5,
		])
		expect(time('0001-01-01T00:00:00Z')).toBeNull()
		expect(time('invalid')).toBeNull()
		expect(time('2026-04-04T05:30:00+08:00')).toBe(Date.UTC(2026, 3, 3, 21, 30))
	})
	it('keeps task links local and does not link a deleted task', () => {
		expect(render('task.created', t)).toMatchObject({ extra: '#7 · 测绘', target: '/tasks/5' })
		expect(render('task.deleted', t).target).toBeUndefined()
		expect(render('task.comment', { task: { id: '//foreign' } }).target).toBeUndefined()
		expect(render('project.created', t).target).toBe('/projects/3')
		expect(render('team.member.added', { team: { id: 3, name: 'ICE' }, member: { id: 6 } }).target).toBe(
			'/teams/3/edit',
		)
	})
	it('differentiates comments, mentions, reminders and assignments', () => {
		expect(render('task.comment', t).group).toBe('task')
		expect(render('task.comment', { ...t, mentioned: true }).group).toBe('mention')
		expect(render('task.mentioned', { ...t, is_new: true }).action).toContain('新任务')
		expect(render('task.reminder', t).group).toBe('reminder')
		expect(render('task.assigned', { ...t, assignee: { id: 6 } }, 'en').action).toContain(
			'assigned the task to you',
		)
	})
	it('links only a valid comment on the notification task', () => {
		const comment = { id: 8, task_id: t.task.id }
		expect(render('task.comment', { ...t, comment }).target).toBe('/tasks/5#comment-8')
		expect(render('task.comment', { ...t, comment, mentioned: true }, 'en').target).toBe('/tasks/5#comment-8')
		for (const invalid of [undefined, { id: 8 }, { ...comment, task_id: 4 }, { ...comment, id: '8' }])
			expect(render('task.comment', { ...t, comment: invalid }).target).toBe('/tasks/5')
	})
	it('routes automation results only to the local UUID path', () => {
		const automation_id = '49c12dcd-c4e9-4fe5-ac56-b4188f4a35a4'
		expect(render('ai.automation', { automation_id, status: 'failed' })).toMatchObject({
			target: '/automations/' + automation_id,
			action: '自动化 · 执行失败',
		})
		expect(
			render('ai.automation', { automation_id: '../../', kind: 'reminder', message: '停靠' }),
		).toMatchObject({ target: undefined, extra: '停靠' })
		expect(render('ai.automation', { status: 'toString' }).action).toBe('自动化')
	})
	it('displays no secrets for unknown notifications or token expiry', () => {
		for (const n of ['unknown', 'api_token.expiring.week', 'api_token.expiring.day']) {
			expect(
				JSON.stringify(
					render(n, { api_token: { token: 'hidden-value', title: 'Access' }, message: 'hidden-value' }),
				),
			).not.toContain('hidden-value')
		}
	})
	it('distinguishes partial counts and ACL-filtered server counts', () => {
		const rows = [{ id: 2 }, { id: 3, read_at: '2026-01-01T01:00:00Z' }]
		expect(unreadCount(null, 3, rows)).toEqual({ exact: false, count: 1 })
		expect(unreadCount('3', 4, rows)).toEqual({ exact: true, count: 3 })
		for (const v of ['0', '5', '+2', '-1', '1.2']) expect(unreadCount(v, 4, rows).exact).toBe(false)
		expect(unreadCount(null, 2, rows).exact).toBe(true)
	})
	it('explains inherited subscriptions', () => {
		const record = { entity: 'project', entity_id: 3 } as const
		expect(inherited(record, 'task', 3)).toBe(true)
		expect(inherited(record, 'project', 4)).toBe(true)
		expect(inherited(record, 'project', 3)).toBe(false)
		expect(inherited(null, 'task', 4)).toBe(false)
	})
})
describe('Mobile push settings', () => {
	const saved = { enabled: true, revision: 6, server_url: 'https://test.invalid', has_key: true }
	it('never restores server-supplied key material into the draft', () => {
		const invalid = { ...saved, device_key: 'redacted' }
		const draft = draftFrom(invalid, true)
		expect(draft.device_key).toBe('')
		expect(validation(draft, saved, true)).toBe('')
		expect(draft.revision).toBe(6)
	})
	it('requires an explicit key after switching servers', () => {
		const draft = { ...draftFrom(saved, false), server_url: 'https://other.invalid' }
		expect(validation(draft, saved, false)).not.toBe('')
		expect(validation({ ...draft, enabled: false }, saved, false)).toBe('')
		expect(validation({ ...draft, device_key: 'placeholder' }, saved, false)).toBe('')
		for (const device_key of ['https://test.invalid/path', 'x y', '?', '', '#', 'x'.repeat(301)])
			expect(validation({ ...draft, device_key }, saved, false)).not.toBe('')
	})
	it('excludes credentials, invalid protocols, ambiguous paths and query strings', () => {
		for (const url of [
			'http://test.invalid',
			'https://user:test@host',
			'https://test.invalid/%2e%2e/foo',
			'https://test.invalid/push/',
			'https://test.invalid?x',
			'https://test.invalid/%%',
			'https:///test.invalid',
		])
			expect(normalize(url)).toBe('')
		expect(normalize(' https://notify.invalid/base/ ')).toBe('https://notify.invalid/base')
	})
})
