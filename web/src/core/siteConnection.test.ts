import { describe, expect, it, vi } from 'vitest'
import { SiteConnection } from './siteConnection'

function start(hint = false) {
	const events = new EventTarget()
	const end = new AbortController()
	const site = new SiteConnection(end.signal, events, () => hint)
	const notify = vi.fn()
	const off = site.listen(notify)
	const network = (value: boolean) => {
		hint = value
		events.dispatchEvent(new Event(hint ? 'online' : 'offline'))
	}
	return { site, end, network, notify, off }
}

describe('availability of a self-hosted site', () => {
	it('accepts a current JSON read on a LAN even when the browser has no internet route', () => {
		const { site, notify, network, off } = start()
		expect(site.online).toBe(false)
		site.received(site.epoch, Response.json([]))
		expect(site.online).toBe(true)
		site.received(site.epoch, Response.json({}))
		network(true)
		expect(notify.mock.calls).toEqual([[true]])
		site.failed(site.epoch, new TypeError('one blocked request'))
		expect(site.online).toBe(true)
		off()
		network(false)
		expect(site.online).toBe(false)
		expect(notify).toHaveBeenCalledTimes(1)
	})
	it('ignores a prior connection, HTTP failure, redirects, file contents and empty responses', () => {
		const { site, network, notify } = start(true)
		const pending = site.epoch
		network(false)
		site.received(pending, Response.json({}))
		site.received(site.epoch, Response.json({}, { status: 403 }))
		site.received(site.epoch, new Response('network login'))
		site.received(site.epoch, new Response(null, { status: 204 }))
		const redirected = Response.json({})
		Object.defineProperty(redirected, 'redirected', { value: true })
		site.received(site.epoch, redirected)
		expect(site.online).toBe(false)
		expect(notify.mock.calls).toEqual([[false]])
	})
	it('releases a LAN override on a failed transport, never on a cancelled request', () => {
		const { site, notify } = start()
		const first = site.epoch
		site.received(first, Response.json({}))
		site.failed(first, new DOMException('Left page', 'AbortError'))
		expect(site.online).toBe(true)
		site.failed(first, new TypeError('failed transport'))
		site.received(first, Response.json({}))
		expect(site.online).toBe(false)
		site.received(
			site.epoch,
			new Response('[]', { headers: { 'Content-Type': 'application/json; charset=utf-8' } }),
		)
		expect(notify.mock.calls).toEqual([[true], [false], [true]])
	})
	it('discards late results and browser events after sign-out', () => {
		const { end, site, network, notify } = start()
		end.abort()
		network(true)
		site.received(site.epoch, Response.json({}))
		expect(site.online).toBe(false)
		expect(notify).not.toHaveBeenCalled()
	})
})
