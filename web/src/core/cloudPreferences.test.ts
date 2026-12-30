import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import type { Session } from './session'
import {
	cloudValue,
	refreshCloud,
	saveAppearance,
	saveCloud,
	seedCloud,
	startCloud,
	syncStatus,
	watchCloud,
} from './cloudPreferences'

const { read, write } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('@sdk/sdk.gen', () => ({ userSettingsRead: read, patchUserSettingsRead: write }))
const saved = { response: { ok: true, status: 204 } }
const preferences = (values: Record<string, unknown> = {}) => ({
	frontend_settings: { astering_cloud_v1: values },
})
const settings = (data: Record<string, unknown> = {}) => ({ data: preferences(data) })
const advance = () => vi.advanceTimersByTimeAsync(150)
const sessions = new Set<AbortController>()
function fixture(initial = {}, id = 42, guest = false) {
	const stop = new AbortController()
	sessions.add(stop)
	let change: (online: boolean) => void = () => {}
	const cache = { invalidateQueries: vi.fn(), setQueryData: vi.fn() }
	const site = {
		online: true,
		listen(fn: typeof change) {
			change = fn
		},
	}
	const s = {
		user: { id, settings: preferences(initial) },
		signal: stop.signal,
		check: () => stop.signal.throwIfAborted(),
		realtime: true,
		guest,
		site,
		cache,
	} as unknown as Session
	startCloud(s)
	return {
		s,
		stop,
		cache,
		connect(online: boolean) {
			site.online = online
			change(online)
		},
	}
}

beforeEach(() => {
	vi.useFakeTimers()
	vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
	vi.stubGlobal('window', new EventTarget())
	write.mockReset().mockResolvedValue(saved)
	read.mockReset().mockResolvedValue(settings())
})
afterEach(() => {
	for (const stop of sessions) stop.abort()
	sessions.clear()
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

it('批量发送修改和清除，保留其他设备改动，旧数据只能补缺', async () => {
	const { s } = fixture({ board: { a: 10, b: 4 } })
	const update = vi.fn()
	const off = watchCloud(s, 'board', update)
	seedCloud(s, 'board', { a: 3, c: 6 })
	saveCloud(s, 'board', { a: 11 })
	saveCloud(s, 'board', { a: 12, b: null })
	saveCloud(s, 'calendar.view', 'week')
	expect(cloudValue(s, 'board')).toEqual({ a: 12, c: 6 })
	read.mockResolvedValue(settings({ board: { a: 12, c: 7 }, 'calendar.view': 'week' }))
	await advance()
	expect(write).toHaveBeenCalledTimes(2)
	expect(write.mock.calls[0][0].headers['X-Astering-Preferences-Seed']).toBe('1')
	expect(write.mock.calls[0][0].body).toEqual(preferences({ board: { c: 6 } }))
	expect(write.mock.calls[1][0].body).toEqual(
		preferences({ board: { a: 12, b: null }, 'calendar.view': 'week' }),
	)
	expect(read).toHaveBeenCalledTimes(1)
	expect(update).toHaveBeenLastCalledWith({ a: 12, c: 7 })
	expect(get(syncStatus(s))).toMatchObject({ phase: 'idle', pending: false })
	off()
	update.mockClear()
	saveCloud(s, 'board', null)
	expect(update).not.toHaveBeenCalled()
})

it('读取过程中新增的本机选择不会被慢响应覆盖，连续改动按顺序提交', async () => {
	const { s } = fixture()
	let release!: () => void
	read.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				release = () => resolve(settings({ layout: 'old', other: 42 }))
			}),
	)
	refreshCloud(s)
	await advance()
	saveCloud(s, 'layout', 'mine')
	release()
	await vi.advanceTimersByTimeAsync(1)
	expect(cloudValue(s, 'layout')).toBe('mine')
	expect(cloudValue(s, 'other')).toBe(42)
	read.mockResolvedValue(settings({ layout: 'mine', other: 42 }))
	await advance()
	expect(write.mock.calls[0][0].body).toEqual(preferences({ layout: 'mine' }))
	expect(cloudValue(s, 'layout')).toBe('mine')
})

it('切换账号取消排队提交和订阅，访客、无效账号不参与同步', async () => {
	const { s, stop } = fixture({ view: 'one' })
	const second = fixture({ view: 'two' }, 43)
	const invalid = fixture({}, -1)
	const guest = fixture({}, 42, true)
	for (const session of [s, invalid.s, guest.s]) saveCloud(session, 'view', 'secret')
	expect(cloudValue(second.s, 'view')).toBe('two')
	stop.abort()
	await advance()
	expect(cloudValue(s, 'view')).toBeUndefined()
	expect(write).not.toHaveBeenCalled()
	expect(read).not.toHaveBeenCalled()
})

it('本地暂存断网设置，恢复后只重试确定尚未发出的内容', async () => {
	const { s, connect } = fixture()
	connect(false)
	saveCloud(s, 'drive.layout', 'grid')
	await advance()
	expect(get(syncStatus(s))).toMatchObject({ phase: 'offline', pending: true })
	expect(write).not.toHaveBeenCalled()
	write.mockRejectedValueOnce(new TypeError())
	connect(true)
	await advance()
	expect(write).toHaveBeenCalledTimes(1)
	expect(get(syncStatus(s))).toMatchObject({ phase: 'error', pending: true })
	read.mockResolvedValue(settings({ 'drive.layout': 'list' }))
	refreshCloud(s)
	await advance()
	expect(write).toHaveBeenCalledTimes(1)
	expect(cloudValue(s, 'drive.layout')).toBe('grid')
	read.mockResolvedValue(settings({ 'drive.layout': 'grid' }))
	refreshCloud(s, true)
	await advance()
	expect(write).toHaveBeenCalledTimes(2)
	expect(get(syncStatus(s))).toMatchObject({ phase: 'idle', pending: false })
})

it('前后台切换立即落盘，小请求使用 keepalive，服务器没有变更时接受 304', async () => {
	const { s } = fixture()
	write.mockResolvedValue({ response: { ok: false, status: 304 } })
	saveAppearance(s, { language: 'en' })
	saveAppearance(s, { frontend_settings: { color_schema: 'dark' } })
	read.mockResolvedValue({ data: { language: 'en', frontend_settings: { color_schema: 'dark' } } })
	window.dispatchEvent(new Event('pagehide'))
	expect(write.mock.calls[0][0]).toMatchObject({
		keepalive: true,
		body: { language: 'en', frontend_settings: { color_schema: 'dark' } },
	})
	await advance()
	saveAppearance(s, { language: 'en' })
	await advance()
	expect(write).toHaveBeenCalledTimes(1)
	expect(get(syncStatus(s)).phase).toBe('idle')
})

it('退出后丢弃加载中的结果，不把旧会话数据写进当前缓存', async () => {
	const { s, stop, cache } = fixture()
	let release!: () => void
	read.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				release = () => resolve(settings({ layout: 'should-not-apply' }))
			}),
	)
	refreshCloud(s)
	await advance()
	stop.abort()
	release()
	await advance()
	expect(cache.setQueryData).not.toHaveBeenCalled()
	expect(cloudValue(s, 'layout')).toBeUndefined()
})

it('只接受显式选择的可序列化字段，忽略非法键与超大偏好', async () => {
	const { s } = fixture()
	for (const key of ['constructor', 'prototype', '__proto__', 'not a key']) saveCloud(s, key, true)
	saveCloud(s, 'huge', 'x'.repeat(32769))
	saveCloud(s, 'unsafe', undefined)
	const nested: Record<string, unknown> = {}
	nested.loop = nested
	saveCloud(s, 'loop', nested)
	await advance()
	expect(write).not.toHaveBeenCalled()
})
