import { describe, it, expect, vi, afterAll } from 'vitest'
vi.hoisted(() => vi.stubGlobal('location', new URL('https://example.test/')))
afterAll(() => vi.unstubAllGlobals())
import type { AccountManagementUser, InstanceUserUsage } from '@sdk/types.gen'
import { actions, mailDraft, validateMail, bytes, failure, readFailure, units } from './model'
import { scheduled, pageAt, destinations } from './access'
import { Failure } from '../core/session'
describe('deployment controls', () => {
	it('the three deployment grants are independent, with no administrative fallback', () => {
		const base = {
			id: 1,
			features: [],
			admin: true,
			mail: false,
			usage: false,
			accounts: false,
			deletion: false,
		}
		expect(destinations(true, base)).toEqual([])
		const site = { ...base, features: ['administration', 'time_tracking'] }
		const invite = { ...site, features: [...site.features, 'invitations'] }
		expect(destinations(true, site).map((d) => d.key)).toEqual(['overview', 'users', 'projects'])
		expect(destinations(false, invite).map((d) => d.key)).toEqual([
			'overview',
			'users',
			'projects',
			'invites',
		])
		expect(destinations(true, { ...invite, admin: false })).toEqual([])
		for (const key of ['mail', 'usage', 'accounts', 'deletion'])
			expect(destinations(false, { ...base, [key]: true }).map((d) => d.key)).toEqual([key])
		expect(pageAt(new URL('https://example.test/user/settings/deletion/#token'))).toEqual('deletion')
		expect(pageAt(new URL('https://example.test/admin/unknown'))).toBeUndefined()
	})
	it('has no account actions for metadata rows, the current user, privileged or managed accounts', () => {
		const row = {
			id: 15,
			status: 0,
			is_superadmin: false,
			can_change_status: true,
			can_revoke_access: true,
		} as AccountManagementUser
		expect(actions(row, 15)).toEqual([])
		expect(actions({ id: 15, status: 0 } as InstanceUserUsage, 9)).toEqual([])
		expect(actions(row, 9)).toEqual(['disable', 'revoke'])
		expect(actions({ ...row, status: 2 }, 9)).toEqual(['enable', 'revoke'])
		expect(actions({ ...row, status: 3 }, 9)).toEqual(['revoke'])
		for (const flag of ['is_bot', 'is_superadmin', 'is_protected', 'deletion_scheduled'])
			expect(actions({ ...row, [flag]: true }, 9)).toEqual([])
	})
	it('uses only editable mail fields, detects changes that need new credentials', () => {
		const saved = {
			enabled: true,
			host: 'smtp.example.org',
			username: 'mail',
			has_password: true,
			revision: 8,
			from_email: 'sender@example.org',
		}
		const draft = mailDraft(saved)
		expect(draft).not.toHaveProperty('password')
		expect(draft).not.toHaveProperty('has_password')
		expect(draft.revision).toBe(8)
		expect(validateMail(saved, draft, true)).toBe('')
		expect(validateMail(saved, { ...draft, host: 'other.example.org' }, true)).toContain('密码')
		expect(validateMail(saved, { ...draft, host: 'other.example.org', password: 'replacement' }, true)).toBe(
			'',
		)
		expect(validateMail(saved, { ...draft, clear_password: true }, true)).toContain('密码')
		expect(validateMail(saved, { ...draft, host: 'smtp.example.org:587' }, false)).toContain('port')
	})
	it('distinguishes a retryable snapshot failure from an uncertain write receipt', () => {
		for (const error of [new TypeError(), new Failure(503)]) {
			expect(readFailure(error, true)).toContain('读取数据')
			expect(readFailure(error, false)).not.toEqual(failure(error, false))
		}
		expect(readFailure(new Failure(403), false)).toContain('Access')
		expect(units(1, 'session')).toBe('1 session')
		expect(units(0, 'token')).toBe('0 tokens')
		expect(units(undefined, 'token')).toBe('— tokens')
	})
	it('never counts a zero timestamp as a pending deletion', () => {
		expect(scheduled('0001-01-01T00:00:00Z')).toBe(false)
		expect(scheduled(undefined)).toBe(false)
		expect(scheduled('2026-03-01T00:00:00Z')).toBe(true)
		expect(bytes(0)).toEqual('0 B')
		expect(bytes(1024)).toEqual('1.0 KiB')
		expect(failure(new Failure(409, 1051), true)).toContain('共享项目')
	})
})
