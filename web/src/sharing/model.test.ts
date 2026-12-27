import { describe, expect, it } from 'vitest'
import {
	adminCounts,
	allowedMemberActions,
	label,
	inherited,
	parents,
	route,
	shareURL,
	validPassword,
	validTeamName,
	sameProfile,
	type Source,
} from './model'
describe('Team access and sharing', () => {
	const owner = { id: 1, admin: true }
	const participant = { id: 2, admin: false }
	const ordinary = { members: [owner, participant] }
	it('accepts only positive safe ids and named team routes', () => {
		expect(route('/teams/15/edit')).toBe(15)
		expect(route('/teams/new/')).toBe('new')
		for (const path of ['/teams/0/edit', '/teams/001/edit', '/teams/99999999999999999/edit', '/projects/2'])
			expect(route(path)).toBe('directory')
	})
	it('counts Unicode scalars for public team names and bytes for passwords', () => {
		expect(validTeamName('🙂'.repeat(250))).toBe(true)
		expect(validTeamName('🙂'.repeat(251))).toBe(false)
		expect(validTeamName('  ')).toBe(false)
		expect(validPassword('字'.repeat(24))).toBe(true)
		expect(validPassword('字'.repeat(24) + 'x')).toBe(false)
		expect(validPassword('日\0')).toBe(false)
	})
	it('prevents dropping the last admin or allowing a regular member to manage others', () => {
		expect(allowedMemberActions(ordinary, owner, 1, true)).toMatchObject({
			lastAdmin: true,
			remove: false,
			toggle: false,
		})
		expect(allowedMemberActions(ordinary, participant, 2, false)).toMatchObject({
			remove: true,
			toggle: false,
		})
		expect(allowedMemberActions(ordinary, owner, 2, false)).toMatchObject({ remove: false, toggle: false })
		expect(allowedMemberActions({ ...ordinary, external_id: 'external' }, participant, 1, true).remove).toBe(
			false,
		)
		expect(allowedMemberActions({ members: [owner, { id: 2, admin: true }] }, owner, 1, true)).toMatchObject({
			remove: true,
			toggle: true,
		})
	})
	it('keeps a human administrator and allows revocation of a bot owned by someone else', () => {
		const bot = { id: 3, admin: true, bot_owner_id: 2 }
		const team = { members: [owner, participant, bot] }
		const counts = adminCounts(team.members)
		expect(counts).toEqual({ total: 2, people: 1 })
		expect(allowedMemberActions(team, owner, 1, true, counts)).toMatchObject({
			lastAdmin: true,
			remove: false,
			toggle: false,
		})
		expect(allowedMemberActions(team, bot, 1, true)).toMatchObject({ remove: true, toggle: true })
		const unprivileged = { ...bot, admin: false }
		expect(allowedMemberActions(team, unprivileged, 1, true)).toMatchObject({ remove: true, toggle: false })
		expect(allowedMemberActions(team, unprivileged, 2, true).toggle).toBe(true)
	})
	it('does not expose email in labels or invent the names of hidden teams', () => {
		expect(label({ kind: 'team', item: { id: 3 } }, false)).toBe('Private team #3')
		expect(
			label({ kind: 'user', item: { id: 3, email: 'private@example.test', username: 'guest' } }, false),
		).toBe('guest')
	})
	it('stops at hidden parents and cycles', () => {
		const child = { id: 3, parent_project_id: 2 }
		const parent = { id: 2, parent_project_id: 1 }
		expect(parents(child, [parent])).toEqual({ list: [parent], incomplete: true })
		const root = { id: 1, parent_project_id: 0 }
		expect(parents(child, [root, parent])).toEqual({ list: [parent, root], incomplete: false })
		expect(parents(child, [{ id: 2, parent_project_id: 3 }]).incomplete).toBe(true)
	})
	it('honors inherited admin and otherwise the nearest grant, separating teams and user ids', () => {
		const list: Source[] = [0, 1, 2].map((permission, i) => ({
			project: { id: i + 1 },
			failed: false,
			entries: [{ kind: 'user', item: { id: 8, permission } }],
		}))
		const user = { kind: 'user', item: { id: 8 } } as const
		expect(inherited(list, user)?.level).toBe(2)
		expect(inherited(list.slice(0, 2), user)?.level).toBe(0)
		expect(inherited(list, { kind: 'team', item: { id: 8 } })).toBeUndefined()
		expect(
			inherited([{ project: { id: 1, owner: user.item }, failed: false, entries: [] }], user)?.level,
		).toBe(2)
		expect(inherited([{ ...list[2], failed: true }], user)).toBeUndefined()
	})
	it('puts share credentials in the fragment only and ignores invalid views and hashes', () => {
		const origin = 'https://example.test'
		const hash = 'sample_hash-12'
		const u = new URL(shareURL(origin, { hash }, 42))
		expect(u.href).toBe(origin + '/?view=42#share-auth-token=' + hash)
		expect(shareURL(origin, { hash }, -5)).toBe(origin + '/#share-auth-token=' + hash)
		for (const h of ['', 'extra&view=1', 'https://somewhere', 'user#foo'])
			expect(shareURL(origin, { hash: h })).toBe('')
	})
	it('treats a new visibility status or changed body as a concurrent profile change', () => {
		expect(sameProfile({ name: 'a' }, { name: 'a', is_public: false })).toBe(true)
		expect(sameProfile({ name: 'a' }, { name: 'a', is_public: true })).toBe(false)
		expect(sameProfile({ name: 'a' }, { name: 'a', description: 'new' })).toBe(false)
	})
})
