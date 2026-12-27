import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountChanges, exclusive, refreshLock } from './accountChanges'

const marker = 'astering.session.change'
afterEach(() => vi.unstubAllGlobals())

function fixture({ channel = true, legacy = true, storage = true } = {}) {
	const data = new Map<string, string>()
	if (legacy) data.set('token', 'alice.1')
	const items = {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => data.set(key, value),
		removeItem: (key: string) => data.delete(key),
	}
	const post = vi.fn()
	const closed = vi.fn()
	let current: Port | undefined
	class Port {
		onmessage?: ({ data }: { data: unknown }) => void
		constructor(public name: string) {
			if (!channel) throw new DOMException('Denied')
			current = this
		}
		postMessage = post
		close = closed
	}
	const lost = vi.fn()
	const win = new EventTarget()
	const doc = new EventTarget()
	vi.stubGlobal('localStorage', storage ? items : undefined)
	vi.stubGlobal('window', win)
	vi.stubGlobal('document', doc)
	vi.stubGlobal('BroadcastChannel', Port)
	const changes = accountChanges(lost, (v) => v.startsWith('alice.'))
	return {
		changes,
		lost,
		data,
		post,
		closed,
		notify: (key: string | null, storageArea: unknown = items) =>
			win.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea })),
		restore: () => win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })),
		focus: () => doc.dispatchEvent(new Event('visibilitychange')),
		deliver: (data: unknown) => current?.onmessage?.({ data }),
	}
}

describe('mixed .81 and 3.0 browser sessions', () => {
	it('does not send a queued credential request after another account took the lock', async () => {
		const f = fixture()
		const login = vi.fn(async () => true)
		let release!: () => void
		const pending = new Promise<void>((resolve) => {
			release = resolve
		})
		vi.stubGlobal('navigator', {
			locks: {
				request: async (name: string, run: () => Promise<boolean>) => {
					expect(name).toBe(refreshLock)
					await pending
					return run()
				},
			},
		})
		const queued = exclusive(login)
		f.data.set(marker, 'switched')
		release()
		await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
		expect(login).not.toHaveBeenCalled()
		expect(await exclusive(login)).toBe(true)
	})
	it('drops an unmounted login even when the browser lacks a lock manager', async () => {
		fixture()
		vi.stubGlobal('navigator', {})
		const login = vi.fn(async () => true)
		await expect(async () => exclusive(login, AbortSignal.abort())).rejects.toMatchObject({
			name: 'AbortError',
		})
		expect(login).not.toHaveBeenCalled()
	})
	it('only persists a random change stamp and drops old credentials after a local change', () => {
		expect(refreshLock).toBe('vikunja-token-refresh')
		const f = fixture()
		f.data.set('desktopOAuthRefreshToken', 'refresh')
		f.changes.publish()
		const first = f.data.get(marker)
		expect(first).toMatch(/^[a-f0-9]{32}$/)
		expect([...f.data.keys()]).toEqual([marker])
		expect(f.post).toHaveBeenCalledWith({ stamp: first })
		f.changes.publish()
		expect(f.data.get(marker)).not.toBe(first)
		f.deliver({ stamp: first })
		f.notify('token')
		f.restore()
		expect(f.lost).not.toHaveBeenCalled()
	})
	it.each([true, false])('handles parallel notifications once, channel first=%s', (first) => {
		const f = fixture()
		f.data.set(marker, 'next')
		f.data.delete('token')
		if (first) f.deliver({ stamp: 'next' })
		f.notify(marker)
		f.notify('token')
		f.deliver({ stamp: 'next' })
		f.focus()
		expect(f.lost).toHaveBeenCalledTimes(1)
		f.changes.close()
		f.data.set(marker, 'third')
		f.notify(marker)
		f.restore()
		expect(f.lost).toHaveBeenCalledTimes(1)
		expect(f.closed).toHaveBeenCalledOnce()
	})
	it('detects missed changes after suspension without a live channel', () => {
		const f = fixture({ channel: false })
		f.restore()
		f.data.set(marker, 'first')
		f.restore()
		f.focus()
		f.data.set(marker, 'second')
		f.focus()
		f.notify(marker)
		expect(f.lost).toHaveBeenCalledTimes(2)
	})
	it('detects a legacy sign out during suspension even without a new stamp', () => {
		const f = fixture()
		f.data.delete('token')
		f.restore()
		f.notify('token')
		expect(f.lost).toHaveBeenCalledOnce()
	})
	it('recognizes session rotation but treats a change of login as revocation', () => {
		const f = fixture({ channel: false })
		f.data.set('token', 'alice.2')
		f.notify('token')
		f.restore()
		f.notify(null, {})
		expect(f.lost).not.toHaveBeenCalled()
		f.data.set('token', 'bob.1')
		f.notify('token')
		expect(f.lost).toHaveBeenCalledOnce()
	})
	it('keeps the live channel when storage is denied and clears a restored tab', () => {
		const f = fixture({ storage: false })
		f.changes.publish()
		expect(f.post).toHaveBeenCalledOnce()
		f.deliver({ stamp: 'other' })
		f.restore()
		expect(f.lost).toHaveBeenCalledTimes(2)
	})
})
