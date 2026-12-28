import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { readEntry, followEntry, nativeTarget, begin, receive, receiveDenial, providerReturn } from './entry'
const origin = 'https://astering.example.test'
const parse = (s: string) => readEntry(new URL(s, origin))
const credential = 'abcd'.repeat(16)
describe('mail and native sign-in entry', () => {
	for (const [name, kind] of [
		['userEmailConfirm', 'confirm'],
		['userPasswordReset', 'reset'],
		['accountDeletionConfirm', 'remove'],
	]) {
		it('handles a fresh and a legacy ' + kind + ' link', () => {
			for (const delimiter of ['#', '?'])
				expect(parse('/' + delimiter + name + '=' + credential)).toEqual({ kind, token: credential })
			expect(parse('/?' + name + '=' + credential + '#' + name + '=' + credential)).toEqual({
				kind: 'invalid',
			})
		})
	}
	it('goes to sign-in when the old reset path has no link and rejects a malformed credential', () => {
		expect(parse('/password-reset')).toEqual({ kind: 'login' })
		expect(parse('/password-reset/#userPasswordReset=')).toEqual({ kind: 'invalid' })
		expect(parse('/password-reset?userPasswordReset=malformed!')).toEqual({ kind: 'invalid' })
		expect(parse('/password-reset#userPasswordReset=' + credential)).toEqual({
			kind: 'reset',
			token: credential,
		})
	})
	it('does not treat a public share as an invitation', () => {
		expect(parse('/register#invite-link=' + credential)).toEqual({ kind: 'register', invitation: credential })
		expect(parse('/#invite-link=' + credential)?.kind).toBe('invalid')
		expect(parse('/#share-auth-token=' + credential)).toBeUndefined()
	})
	it('only accepts a second scrubbed fragment on the mounted invitation form', () => {
		const current = parse('/register#invite-link=' + credential)
		const next = new URL('/#invite-link=' + credential + '2', origin)
		expect(followEntry(next, current)).toEqual({ kind: 'register', invitation: credential + '2' })
		expect(next.pathname).toBe('/')
		for (const entry of [undefined, parse('/register'), parse('/login'), { kind: 'invalid' } as const])
			expect(followEntry(next, entry)?.kind).toBe('invalid')
		for (const path of ['/?q=1', '/login', '/p/friend'])
			expect(followEntry(new URL(path + next.hash, origin), current)?.kind).toBe('invalid')
		expect(followEntry(new URL(next.href + '&invite-link=' + credential, origin), current)?.kind).toBe(
			'invalid',
		)
	})
	for (const unsafe of [
		'https://example.test/x',
		'https://127.0.0.1:42',
		'javascript:void(0)',
		'http://127.1:42',
		'http://127.0.0.1.test',
		'http://user@localhost',
		'http://localhost:20/?state=other',
		'http://localhost:3/?code=old',
		'http://127.0.0.1/#foo',
		'astering-login://cb?error=fake',
	]) {
		it('declines callback ' + unsafe, () => expect(nativeTarget(unsafe)).toBeUndefined())
	}
	for (const safe of [
		'astering-phone://native',
		'vikunja-cli://login',
		'http://[::1]:8000/callback',
		'http://localhost/',
		'http://127.0.0.1:24/callback',
	]) {
		it('accepts ' + safe, () => {
			const query = new URLSearchParams({
				response_type: 'code',
				client_id: 'app',
				redirect_uri: safe,
				state: 'a+b@c',
				code_challenge: 'a'.repeat(43),
				code_challenge_method: 'S256',
			})
			const url = '/oauth/authorize?' + query.toString()
			const action = parse(url)
			expect(action).toEqual({ kind: 'authorize', body: Object.fromEntries(query) })
			expect(parse('/login#redirect=' + encodeURIComponent(url))).toEqual(action)
			expect(parse(url + '&state=other')?.kind).toBe('invalid')
		})
	}
	it('never sends a login to a copied external destination', () => {
		expect(parse('/login#redirect=https://example.test')?.kind).toBe('invalid')
	})
})
describe('provider handoff', () => {
	beforeEach(() => vi.stubGlobal('location', { origin }))
	afterEach(() => vi.unstubAllGlobals())
	function flow() {
		const mem = new Map<string, string>()
		const storage = {
			getItem: (k: string) => mem.get(k) ?? null,
			setItem: (k: string, v: string) => mem.set(k, v),
			removeItem: (k: string) => mem.delete(k),
		}
		const login = new URL(
			begin(
				{ key: 'lab', client_id: 'client', auth_url: 'https://id.example.test/login' },
				true,
				'/calendar',
				storage,
			),
		)
		const callback = parse('/auth/openid/lab?code=test&state=' + login.searchParams.get('state'))
		if (callback?.kind !== 'openid') throw Error()
		return { storage, login, callback }
	}
	it('matches issuer and state once, preserving nonce without a password', () => {
		const { login, storage, callback } = flow()
		expect(receive(callback, storage)).toEqual({
			body: {
				code: 'test',
				nonce: login.searchParams.get('nonce'),
				redirect_url: origin + '/auth/openid/lab',
			},
			provider: 'lab',
			factor: true,
			target: '/calendar',
		})
		expect(receive(callback, storage)).toBeUndefined()
	})
	it('refuses another issuer, an altered state or an expired link', () => {
		for (const change of [{ state: 'other' }, { provider: 'else' }]) {
			const { storage, callback } = flow()
			expect(receive({ ...callback, ...change }, storage)).toBeUndefined()
		}
		const { storage, callback } = flow()
		const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 610000)
		try {
			expect(receive(callback, storage)).toBeUndefined()
		} finally {
			time.mockRestore()
		}
	})
	it('uses a matching decline once and discards all provider-supplied descriptions and destinations', () => {
		const { storage, callback } = flow()
		const declined = parse(
			'/auth/openid/lab?error=access_denied&state=' +
				callback.state +
				'&error_description=malicious&redirect=https://untrusted.invalid&userPasswordReset=' +
				credential,
		)
		expect(declined).toEqual({ kind: 'openid-denied', provider: 'lab', state: callback.state })
		if (declined?.kind !== 'openid-denied') throw Error()
		expect(receiveDenial(declined, storage)).toEqual({ provider: 'lab', factor: true, target: '/calendar' })
		expect(receiveDenial(declined, storage)).toBeUndefined()
		expect(receive(callback, storage)).toBeUndefined()
	})
	it('declines malformed, mismatched and expired refusal callbacks', () => {
		for (const query of [
			'error=access_denied',
			'error=access_denied&state=state&state=second',
			'error=access_denied&error=access_denied&state=state',
			'error=access_denied&state=state&code=code',
			'error=other&state=state',
		])
			expect(parse('/auth/openid/lab?' + query)).toEqual({ kind: 'invalid' })
		for (const change of [{ state: 'other' }, { provider: 'else' }]) {
			const { storage, callback } = flow()
			expect(receiveDenial({ ...callback, kind: 'openid-denied', ...change }, storage)).toBeUndefined()
		}
		const { storage, callback } = flow()
		const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 610000)
		try {
			expect(receiveDenial({ ...callback, kind: 'openid-denied' }, storage)).toBeUndefined()
		} finally {
			time.mockRestore()
		}
	})
	it('keeps safe workspace state and strips credentials from the return address', () => {
		const target = '/calendar?date=2026-02-11&view=day'
		expect(
			providerReturn(
				target + '&code=basic&STATE=private&access_token%5B%5D=value#userPasswordReset=secret',
				origin,
			),
		).toBe(target)
		expect(providerReturn('/projects/9/64?task=4#comment-21', origin)).toBe(
			'/projects/9/64?task=4#comment-21',
		)
		for (const unsafe of [
			'//example.invalid/calendar',
			'/\\example.invalid/calendar',
			'/%5cexample.invalid/calendar',
			'https://example.invalid/calendar',
			'/calendar/../auth/openid/fixture?code=private',
		]) {
			expect(providerReturn(unsafe, origin)).toBe('/')
		}
		const storage = flow().storage
		const provider = { key: 'lab', client_id: 'client', auth_url: 'https://id.example.test/login' }
		const outward = new URL(begin(provider, false, target + '&code=private&state=private', storage))
		const pending = storage.getItem('astering.openid.pending') ?? ''
		expect(pending).not.toContain('private')
		expect(outward.href).not.toContain('2026-02-11')
		expect(outward.href).not.toContain('private')
	})
})
