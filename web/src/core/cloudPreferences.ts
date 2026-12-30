import { untrack } from 'svelte'
import { writable, type Readable } from 'svelte/store'
import { patchUserSettingsRead, userSettingsRead } from '@sdk/sdk.gen'
import type { JsonPatchOp, UserGeneralSettings } from '@sdk/types.gen'
import type { Session } from './session'

type Bag = Record<string, unknown>
type Appearance = { language?: string; frontend_settings?: { color_schema: string } }
type Listener = (value: unknown) => void
type Phase = 'idle' | 'saving' | 'offline' | 'error' | 'refreshing' | 'stale'
export type SyncStatus = { phase: Phase; pending: boolean; checked: number }
const field = 'astering_cloud_v1'
const initial = (): SyncStatus => ({ phase: 'idle', pending: false, checked: 0 })
const idle = writable(initial())
const channels = new WeakMap<Session, Channel>()
const safe = (key: string) => key !== 'constructor' && key !== '__proto__' && key !== 'prototype'
const valid = (key: string) => safe(key) && /^[a-zA-Z][a-zA-Z0-9._:-]{0,95}$/.test(key)
function object(value: unknown): value is Bag {
	return !!value && typeof value === 'object' && !Array.isArray(value)
}
function bag(value: unknown): Bag {
	return object(value) ? value : {}
}
const has = (values: Bag) => Object.keys(values).length > 0
const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

// Preserve deletion markers when folding queued merge patches. Never index
// inherited properties from a server response or a legacy storage entry.
function patch(original: Bag, changes: Bag, pending = false): Bag {
	const out = { ...original }
	for (const [k, value] of Object.entries(changes)) {
		if (!safe(k)) continue
		if (value === null && !pending) delete out[k]
		else if (object(value)) out[k] = patch(bag(Object.hasOwn(out, k) && out[k]), value, pending)
		else out[k] = value
	}
	return out
}
function snapshot(input: unknown) {
	const encoded = JSON.stringify(input, (k, v) => (safe(k) ? v : undefined))
	if (!encoded || new TextEncoder().encode(encoded).byteLength > 32768) throw Error()
	return JSON.parse(encoded) as unknown
}
function read(settings?: UserGeneralSettings) {
	return bag(bag(settings?.frontend_settings)[field])
}

class Channel {
	readonly status = writable(initial())
	readonly listeners = new Map<string, Set<Listener>>()
	values: Bag
	private changes: Bag = {}
	private seeds: Bag = {}
	private busy = false
	private connected = false
	private paused = false
	private stale = false
	private reread = false
	private timer?: ReturnType<typeof setTimeout>
	private checked = Date.now()
	private readonly session: Session

	constructor(session: Session) {
		this.session = session
		this.values = read(session.user.settings)
		session.signal.addEventListener(
			'abort',
			() => {
				clearTimeout(this.timer)
				this.listeners.clear()
				this.values = this.seeds = this.changes = {}
				this.status.set(initial())
				channels.delete(session)
			},
			{ once: true },
		)
	}
	get pending() {
		return has(this.changes) || has(this.seeds)
	}
	private phase(phase: Phase) {
		this.status.set({ phase, pending: this.pending, checked: this.checked })
	}
	private replace(next: Bag) {
		const previous = this.values
		this.values = next
		for (const [key, listeners] of this.listeners) {
			if (!equal(previous[key], next[key])) {
				for (const listener of [...listeners]) untrack(() => listener(next[key]))
			}
		}
	}
	start(legacy: Appearance) {
		if (this.connected) return
		this.connected = true
		if (has(legacy)) this.seeds = patch(this.seeds, legacy, true)
		const s = this.session
		const options = { signal: s.signal }
		const regain = () => {
			if (!document.hidden) {
				this.refresh()
				if (!s.realtime) this.checkModels()
			}
		}
		const finish = () => {
			if (!this.pending || this.busy || this.paused) return
			clearTimeout(this.timer)
			this.timer = undefined
			void this.flush()
		}
		document.addEventListener('visibilitychange', () => (document.hidden ? finish() : regain()), options)
		window.addEventListener('pagehide', finish, options)
		window.addEventListener('pageshow', regain, options)
		s.site?.listen((online) => {
			if (online) regain()
			else this.phase('offline')
		})
		// If a proxy blocks sockets, reconcile visible sessions without a hot poll.
		const fallback = setInterval(() => {
			if ((!s.realtime || this.stale) && Date.now() - this.checked >= 45000) regain()
		}, 60000)
		s.signal.addEventListener('abort', () => clearInterval(fallback), { once: true })
		if (this.pending) this.schedule()
	}
	change(key: string, value: unknown, seed: boolean) {
		if (!valid(key)) return
		const current = this.values[key]
		let update: unknown
		try {
			update = snapshot(value)
		} catch {
			return
		}
		if (seed && current !== undefined) {
			if (!object(current) || !object(update)) return
			update = Object.fromEntries(Object.entries(update).filter(([k]) => !Object.hasOwn(current, k)))
			if (!has(update as Bag)) return
		}
		const part = { [key]: update }
		const next = patch(this.values, part)
		if (equal(current, next[key])) return
		const envelope = { frontend_settings: { [field]: part } }
		if (seed) this.seeds = patch(this.seeds, envelope, true)
		else this.changes = patch(this.changes, envelope, true)
		this.replace(next)
		this.schedule()
	}
	appearance(value: Appearance) {
		if (this.session.signal.aborted) return
		const base = bag(this.session.user.settings)
		if (!this.busy && !this.pending && equal(base, patch(base, value))) return
		this.changes = patch(this.changes, value, true)
		this.schedule()
	}
	private checkModels() {
		for (const queryKey of [
			['arona', 'settings'],
			['notes', 'models'],
			['notes', 'live-connections'],
		])
			void this.session.cache.invalidateQueries({ queryKey }, { cancelRefetch: false })
	}
	refresh(retry = false) {
		if (retry && this.session.site?.online !== false) {
			this.checkModels()
			for (const queryKey of [
				['notes', 'preferences'],
				['wellness', 'settings'],
			])
				void this.session.cache.invalidateQueries({ queryKey }, { cancelRefetch: false })
			if (!this.pending) this.phase('refreshing')
		}
		if (retry && !this.busy) this.paused = false
		this.reread = true
		this.schedule()
	}
	private schedule() {
		if (this.session.signal.aborted || this.busy || !this.connected) return
		if (this.session.site?.online === false) {
			this.phase('offline')
			return
		}
		if (this.paused && !this.reread) return this.phase('error')
		if (this.pending && !this.paused) this.phase('saving')
		// A fixed upper bound prevents continuous changes from starving writes.
		this.timer ??= setTimeout(() => {
			this.timer = undefined
			void this.flush()
		}, 140)
	}
	private async send(seed: boolean) {
		const s = this.session
		const batch = seed ? this.seeds : this.changes
		if (!has(batch)) return
		if (seed) this.seeds = {}
		else this.changes = {}
		try {
			const { response, error } = await patchUserSettingsRead({
				client: s.client,
				throwOnError: false,
				headers: {
					'Content-Type': 'application/merge-patch+json',
					...(seed ? { 'X-Astering-Preferences-Seed': '1' } : {}),
				},
				body: batch as unknown as JsonPatchOp[],
				// Small edits can finish during a normal page navigation. The
				// session signal still cancels work on logout or account switch.
				keepalive: new TextEncoder().encode(JSON.stringify(batch)).byteLength <= 49152,
				signal: AbortSignal.any([s.signal, AbortSignal.timeout(16000)]),
			})
			s.check()
			if (response?.status !== 304 && (error || !response?.ok)) throw Error()
			this.reread = true
		} catch (error) {
			if (!s.signal.aborted) {
				if (seed) this.seeds = patch(batch, this.seeds, true)
				else this.changes = patch(batch, this.changes, true)
				// A transport timeout can occur after commit. Never replay a
				// possibly stale change over a newer device without user intent.
				this.paused = true
			}
			throw error
		}
	}
	private async pull() {
		const s = this.session
		const prior = s.user
		this.reread = false
		const { data } = await userSettingsRead({
			client: s.client,
			signal: AbortSignal.any([s.signal, AbortSignal.timeout(12000)]),
		})
		s.check()
		if (s.user !== prior || this.reread) {
			this.reread = true
			return
		}
		const old = prior.settings
		const merged = patch(patch(data as Bag, this.seeds), this.changes)
		this.replace(read(merged))
		if (!equal(old, data)) {
			s.user = { ...prior, name: data.name ?? prior.name, settings: data }
			s.cache.setQueryData(['settings', 'general'], data)
			if (old?.timezone !== data.timezone) {
				for (const key of ['calendar-tasks', 'upcoming', 'history', 'views', 'notes'])
					void s.cache.invalidateQueries({ queryKey: [key] })
			} else {
				const notes = (v?: UserGeneralSettings) =>
					Object.entries(bag(v?.frontend_settings)).filter(([key]) => key.startsWith('live_notes_'))
				if (!equal(notes(old), notes(data)))
					void s.cache.invalidateQueries({ queryKey: ['notes', 'preferences'] })
			}
		}
		this.stale = false
		this.checked = Date.now()
	}
	private offline() {
		return this.session.site?.online === false
	}
	private async flush() {
		const s = this.session
		if (s.signal.aborted || this.busy || this.offline()) return
		this.busy = true
		try {
			if (!this.paused) {
				if (has(this.seeds)) await this.send(true)
				s.check()
				if (has(this.changes)) await this.send(false)
			}
			s.check()
			if (this.reread && (!this.pending || this.paused)) {
				if (!this.pending) this.phase('refreshing')
				await this.pull()
			}
		} catch {
			this.stale = true
		} finally {
			this.busy = false
			if (!s.signal.aborted) {
				if (this.offline()) this.phase('offline')
				else {
					if (this.paused) this.phase('error')
					if (this.reread || (this.pending && !this.paused)) this.schedule()
					else if (!this.paused) this.phase(this.stale ? 'stale' : 'idle')
				}
			}
		}
	}
}

function channel(s?: Session) {
	if (!s || s.guest || !s.signal || s.signal.aborted) return
	return untrack(() => {
		const id = s.user?.id
		if (!id || id <= 0 || !Number.isSafeInteger(id)) return
		let item = channels.get(s)
		if (!item) {
			item = new Channel(s)
			channels.set(s, item)
		}
		return item
	})
}
export function startCloud(s: Session, legacy: Appearance = {}) {
	channel(s)?.start(legacy)
}
export function syncStatus(s?: Session): Readable<SyncStatus> {
	return channel(s)?.status ?? idle
}
export function refreshCloud(s: Session, retry = false) {
	channel(s)?.refresh(retry)
}
export function cloudValue(s: Session | undefined, key: string): unknown {
	const values = channel(s)?.values
	return values && valid(key) && Object.hasOwn(values, key) ? values[key] : undefined
}
export function watchCloud(s: Session | undefined, key: string, callback: Listener) {
	const c = channel(s)
	if (!c || !valid(key)) return () => {}
	const listeners = c.listeners.get(key) ?? new Set<Listener>()
	c.listeners.set(key, listeners)
	listeners.add(callback)
	return () => {
		listeners.delete(callback)
		if (!listeners.size && c.listeners.get(key) === listeners) c.listeners.delete(key)
	}
}
export function saveCloud(s: Session | undefined, key: string, value: unknown) {
	channel(s)?.change(key, value, false)
}
export function seedCloud(s: Session | undefined, key: string, value: unknown) {
	channel(s)?.change(key, value, true)
}
export function saveAppearance(s: Session | undefined, value: Appearance) {
	channel(s)?.appearance(value)
}
