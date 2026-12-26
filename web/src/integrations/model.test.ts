import { describe, it, expect, vi } from 'vitest'
import { username, botRow, sameBot, events, target, hookRow, origin, delivery } from './model'
vi.stubGlobal('location', { origin: 'http://127.0.0.1' })
const { list, create } = await import('../settings/tokens/service')
import type { Session } from '../core/session'
const bot = botRow({ bot_owner_id: 11, id: 101, name: 'Test', username: 'bot-a', status: 0 }, 11)!
describe('Webhook settings', () => {
	it('shows only a destination origin until explicit disclosure', () => {
		expect(origin('https://example.test/a/token?key=private')).toBe('https://example.test/…')
		expect(origin('http://example.test/')).toBe('http://example.test')
		expect(target('http://example.test/')?.secure).toBe(false)
	})
	it('refuses embedded credentials, escaped separators, script and URL fragments', () => {
		for (const bad of [
			'https://a:b@example.test/w',
			'https://foo#user',
			'http:evil',
			'https://foo\\@example.test',
			'javascript:alert(1)',
			'file:///s',
			'a b',
		])
			expect(target(bad)).toBeUndefined()
	})
	it('does not reintroduce secrets from old payloads', () => {
		const row = {
			id: 1,
			project_id: 7,
			secret: 'secret',
			basic_auth_user: 'hidden',
			basic_auth_password: 'hidden',
			created_by: { username: 'X', email: 'private' },
		}
		expect(hookRow(row, 7)).toEqual({ id: 1, events: [], url: '', author: 'X' })
		expect(hookRow(row)).toBeUndefined()
		expect(hookRow(row, 6)).toBeUndefined()
		expect(hookRow({ id: 1, project_id: 0 })).toBeDefined()
	})
	it('allows only events that are currently offered for that scope', () => {
		expect(events(['a', ' a', 'a', '', 'b'])).toEqual(['a', 'b'])
		expect(
			delivery(['task.moved', 'task.updated', 'task.updated', 'task.removed'], ['task.updated']),
		).toEqual(['task.updated'])
	})
})
describe('Bot account ownership', () => {
	it('normalizes names and caps Unicode scalar count after adding bot- prefix', () => {
		expect(username(' a ')).toBe('bot-a')
		expect(username('bot-a')).toBe('bot-a')
		expect(username('项目')).toBe('bot-项目')
		expect(username('中'.repeat(246))).not.toBe('')
		for (const invalid of ['bot-', '', 'a b', 'a\u200Bb', '中'.repeat(247)])
			expect(username(invalid)).toBe('')
	})
	it('refuses unrelated accounts, missing status and stale assignments', () => {
		expect(bot?.username).toBe('bot-a')
		expect(botRow(bot, 23)).toBeUndefined()
		expect(botRow({ ...bot, id: 11 }, 11)).toBeUndefined()
		expect(botRow({ ...bot, status: 1 }, 11)).toBeUndefined()
		expect(sameBot(bot, { ...bot, status: 2 })).toBe(false)
		expect(sameBot(bot, { ...bot, username: 'bot-2' })).toBe(false)
		expect(sameBot(bot, bot)).toBe(true)
	})
	it('never emits a bot token for a foreign bot, disabled owner or CalDAV', async () => {
		const s = { check() {}, user: { id: 11 } } as unknown as Session
		const stranger = { ...bot, bot_owner_id: 7 }
		const ctx = { signal: new AbortController().signal }
		await expect(create(s, {}, stranger)).rejects.toMatchObject({ status: 403 })
		await expect(create(s, {}, { ...bot, status: 2 })).rejects.toMatchObject({ status: 403 })
		await expect(create(s, undefined, bot)).rejects.toMatchObject({ status: 403 })
		await expect(list(s, false, 1, stranger).queryFn(ctx)).rejects.toMatchObject({ status: 403 })
		await expect(list(s, true, 1, bot).queryFn(ctx)).rejects.toMatchObject({ status: 403 })
		expect(list(s, false, 1).queryKey).not.toEqual(list(s, false, 1, bot).queryKey)
	})
})
