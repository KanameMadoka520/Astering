import { afterEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/svelte-query'
import { observeChanges, packet, retryDelay } from './events'

const ok = { action: 'auth.success', success: true }
const changed = { event: 'ai.connections.changed', data: { user_id: 42 } }
const notify = { event: 'notification.created', data: { id: 5 } }
const timer = { event: 'timer.updated', data: { id: 14, user_id: 42 } }
const taskNotice = (notice: number, task: unknown, name = 'task.comment') => ({
	...notify,
	data: { id: notice, name, notification: { task: { id: task, title: 'socket text' } } },
})

class Device {
	static sockets: Device[] = []
	static OPEN = 1
	readyState = 0
	messages: { action: string; event?: string; token?: string }[] = []
	onopen?: () => void
	onclose?: (e: { code: number }) => void
	onmessage?: (e: { data: string }) => void
	constructor(readonly url: string) {
		Device.sockets.push(this)
	}
	open() {
		this.readyState = 1
		this.onopen?.()
	}
	send(raw: string) {
		this.messages.push(JSON.parse(raw))
	}
	notify(data: unknown) {
		this.onmessage?.({ data: JSON.stringify(data) })
	}
	close(code = 1000) {
		this.readyState = 3
		this.onclose?.({ code })
	}
}

function fixture(tracking = false, preferences?: () => void) {
	vi.useFakeTimers()
	Device.sockets = []
	const document = Object.assign(new EventTarget(), { hidden: false })
	const window = Object.assign(new EventTarget(), { setTimeout })
	const nav = { onLine: true }
	vi.stubGlobal('navigator', nav)
	vi.stubGlobal('location', new URL('https://events.example.test/ai?chat=never'))
	vi.stubGlobal('document', document)
	vi.stubGlobal('window', window)
	vi.stubGlobal('WebSocket', Device)
	const stop = new AbortController()
	const cache = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
	if (tracking) cache.setQueryData(['settings', 'capabilities'], { astering_modules: ['time_tracking'] })
	const invalid: string[] = []
	cache.getQueryCache().subscribe((event) => {
		if (event.type === 'updated' && event.action.type === 'invalidate')
			invalid.push(event.query.queryKey.join('.'))
	})
	const labels = () => invalid
	let generation = 0
	const online = vi.fn(),
		changed = vi.fn(),
		checkDirectory = vi.fn()
	const rotate = observeChanges({
		user: 42,
		cache,
		signal: stop.signal,
		online,
		changed,
		checkDirectory,
		preferences,
		token: () => 'v' + ++generation,
	})
	return { stop, online, changed, checkDirectory, rotate, labels, document, window, nav, cache }
}

function watch(
	f: ReturnType<typeof fixture>,
	queryKey: readonly unknown[],
	read = async () => 'authorized read',
) {
	const queryFn = vi.fn(read)
	const observer = new QueryObserver(f.cache, {
		queryKey,
		initialData: 'initial read',
		queryFn,
		staleTime: Infinity,
	})
	return { queryFn, observer, release: observer.subscribe(() => {}) }
}

function first(ms = 900) {
	vi.advanceTimersByTime(ms)
	const socket = Device.sockets.at(-1)!
	socket.open()
	return socket
}

afterEach(() => {
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

it('忽略畸形、过大、跨用户和未支持的帧', () => {
	for (const data of [
		null,
		4,
		false,
		{},
		[],
		{ action: 'auth.success', success: 1 },
		{ event: 'unknown' },
		{ ...changed, data: { user_id: 1 } },
		{ ...timer, data: { id: 9, user_id: 3 } },
		{ ...notify, data: { id: 0 } },
	])
		expect(packet(JSON.stringify(data), 42)).toBeUndefined()
	expect(packet('{', 42)).toBeUndefined()
	expect(packet(JSON.stringify({ ...notify, x: 'x'.repeat(262145) }), 42)).toBeUndefined()
	expect(packet(JSON.stringify(notify), 42)).toEqual({ kind: 'notifications', id: 5 })
	expect(packet(JSON.stringify(taskNotice(5, 6)), 42)).toEqual({
		kind: 'notifications',
		id: 5,
		task: 6,
		comments: true,
	})
	expect(packet(JSON.stringify(taskNotice(5, '6')), 42)).toEqual({ kind: 'notifications', id: 5 })
	expect(packet(JSON.stringify(taskNotice(5, 6, 'task.unknown')), 42)).toEqual({
		kind: 'notifications',
		id: 5,
	})
	expect(packet(JSON.stringify(changed), 42)).toEqual({ kind: 'connections' })
})

const initial = ['notification.created', 'ai.connections.changed']

it('偏好通知仅接受本账号的更新信号，重新加载时不打断录音', async () => {
	const refresh = vi.fn()
	const f = fixture(false, refresh)
	const ws = first()
	expect(ws.messages[0]).toMatchObject({ watch_preferences: true })
	ws.notify({ ...ok, subscribed: [...initial, 'user.preferences.changed', 'ai.preferences.changed'] })
	expect(refresh).toHaveBeenCalledTimes(1)
	const models = watch(f, ['arona', 'settings'])
	const wellness = watch(f, ['wellness', 'settings'])
	for (const event of ['user.preferences.changed', 'ai.preferences.changed']) {
		for (const data of [{ user_id: 43 }, { user_id: '42' }, { user_id: 42, data: 'ignored' }, {}])
			expect(packet(JSON.stringify({ event, data }), 42)).toBeUndefined()
		ws.notify({ event, data: { user_id: 42 } })
	}
	expect(refresh).toHaveBeenCalledTimes(2)
	await vi.advanceTimersByTimeAsync(1800)
	expect(f.changed).not.toHaveBeenCalled()
	expect(f.checkDirectory).toHaveBeenCalledOnce()
	expect(models.queryFn).toHaveBeenCalledOnce()
	expect(wellness.queryFn).toHaveBeenCalledOnce()
	f.stop.abort()
	models.release()
	wellness.release()
})

it.each([42, 43])('首帧确认时只复查有共享项目的已读目录（所有人 %i）', async (owner) => {
	const f = fixture()
	const directory = watch(f, ['projects'])
	const board = watch(f, ['board', 5])
	f.cache.setQueryData(['projects'], [{ id: 5, owner: { id: owner } }, { id: -1 }])
	const ws = first()
	ws.notify({ ...ok, subscribed: [...initial, 'project.access.changed'] })
	await vi.advanceTimersByTimeAsync(200)
	expect(directory.queryFn).toHaveBeenCalledTimes(owner === 42 ? 0 : 1)
	expect(board.queryFn).not.toHaveBeenCalled()
	f.stop.abort()
	board.release()
	directory.release()
})

it('撤销分享只触发接收账号的项目与任务重读，合并突发信号并延迟未打开页面', async () => {
	const f = fixture()
	const open = [['projects'], ['board', 5], ['task', 8], ['calendar-tasks'], ['backdrop', 5]].map((key) =>
		watch(f, key),
	)
	const idle = watch(f, ['comments', 11])
	idle.release()
	const unrelated = watch(f, ['arona', 'chats'])
	const ws = first()
	const event = 'project.access.changed'
	ws.notify({ ...ok, subscribed: [...initial, event] })
	ws.notify({ event, data: { user_id: 3 } })
	ws.notify({ event, data: { user_id: 42, title: 'ignore' } })
	await vi.advanceTimersByTimeAsync(200)
	for (const item of open) expect(item.queryFn).not.toHaveBeenCalled()
	for (let i = 0; i < 10; ++i) ws.notify({ event, data: { user_id: 42 } })
	await vi.advanceTimersByTimeAsync(70)
	for (const item of open) expect(item.queryFn).toHaveBeenCalledOnce()
	ws.notify(notify)
	ws.notify({ event, data: { user_id: 42 } })
	await vi.advanceTimersByTimeAsync(260)
	for (const item of open) expect(item.queryFn).toHaveBeenCalledTimes(2)
	expect(idle.queryFn).not.toHaveBeenCalled()
	expect(f.cache.getQueryState(['comments', 11])?.isInvalidated).toBe(true)
	expect(unrelated.queryFn).not.toHaveBeenCalled()
	expect(f.changed).not.toHaveBeenCalled()
	f.stop.abort()
	for (const item of [...open, unrelated]) item.release()
})

it('一次认证确认两个初始订阅，立即接收变更并保留续期行为', () => {
	const f = fixture()
	const ws = first()
	expect(ws.messages).toEqual([
		{ action: 'auth', token: 'v1', initial_events: initial, watch_project_access: true },
	])
	ws.notify({ ...ok, subscribed: [...initial].reverse() })
	expect(ws.messages).toHaveLength(1)
	ws.notify(changed)
	vi.advanceTimersByTime(200)
	expect(f.changed).toHaveBeenCalledOnce()
	f.rotate?.()
	expect(ws.messages.at(-1)).toEqual({ action: 'auth', token: 'v2' })
	ws.notify(ok)
	expect(ws.messages).toHaveLength(2)
	f.stop.abort()
})

it('没有完整首帧确认时仍按旧协议订阅', () => {
	for (const incomplete of [initial.join(','), [initial[0]], false]) {
		const f = fixture()
		const ws = first()
		ws.notify({ ...ok, subscribed: incomplete })
		expect(ws.messages.slice(1).map((m) => m.event)).toEqual(initial)
		f.stop.abort()
	}
})

it('订阅前不收数据，丢弃重复编号，合并刷新且不写入事件正文', () => {
	const f = fixture()
	const ws = first()
	expect(ws.url).toBe('wss://events.example.test/api/v2/ws')
	expect(ws.messages).toEqual([
		{ action: 'auth', token: 'v1', initial_events: initial, watch_project_access: true },
	])
	ws.notify(changed)
	vi.advanceTimersByTime(2000)
	expect(f.labels()).toEqual([])
	ws.notify(ok)
	expect(f.online).toHaveBeenLastCalledWith(true)
	expect(ws.messages.slice(1).map((x) => x.event)).toEqual(['notification.created', 'ai.connections.changed'])
	for (const key of [
		['notifications'],
		['arona', 'settings'],
		['notes', 'models'],
		['notes', 'live-connections'],
	])
		f.cache.setQueryData(key, 'authorized cache')
	for (let i = 0; i < 50; i++) {
		ws.notify(notify)
		ws.notify(changed)
		ws.notify(timer)
	}
	vi.advanceTimersByTime(200)
	expect(f.labels()).toEqual(['notifications', 'arona.settings', 'notes.models', 'notes.live-connections'])
	expect(f.changed).toHaveBeenCalledOnce()
	expect(f.cache.getQueryData(['notifications', 1])).toBeUndefined()
	ws.notify(notify)
	vi.advanceTimersByTime(2000)
	expect(f.labels()).toHaveLength(4)
	f.stop.abort()
	expect(ws.readyState).toBe(3)
})

it('连发的任务通知只复核已打开的任务和评论，退出丢弃排队复核', async () => {
	const f = fixture()
	const task = watch(f, ['task', 12])
	const comments = watch(f, ['comments', 12, 1])
	const other = watch(f, ['task', 13])
	const closed = watch(f, ['task', 15])
	const ws = first()
	ws.notify(ok)
	f.cache.setQueryData(['notifications'], 'authorized cache')
	for (let i = 20; i < 40; i++) ws.notify(taskNotice(i, 12))
	ws.notify(taskNotice(40, 14))
	ws.notify(taskNotice(41, 15))
	ws.notify(taskNotice(42, 13, 'task.reminder'))
	closed.release()
	await vi.advanceTimersByTimeAsync(200)
	expect(task.queryFn).toHaveBeenCalledOnce()
	expect(comments.queryFn).toHaveBeenCalledOnce()
	expect(other.queryFn).not.toHaveBeenCalled()
	expect(closed.queryFn).not.toHaveBeenCalled()
	expect(f.cache.getQueryState(['task', 14])).toBeUndefined()
	expect(f.cache.getQueryData(['task', 12])).toBe('authorized read')
	ws.notify(taskNotice(43, 12, 'task.assigned'))
	f.stop.abort()
	await vi.advanceTimersByTimeAsync(2000)
	expect(f.labels()).toEqual(['notifications', 'task.12', 'comments.12.1', 'task.15'])
	expect(task.queryFn).toHaveBeenCalledOnce()
	task.release()
	comments.release()
	other.release()
})

it('旧读取结束后只补读一次，期间由其他入口启动的新读取可以接手', async () => {
	const f = fixture()
	let complete: (result: string) => void = () => {}
	const delayed = new Promise<string>((resolve) => (complete = resolve))
	const comments = watch(f, ['comments', 12, 1])
	comments.queryFn.mockImplementationOnce(() => delayed)
	const ws = first()
	ws.notify(ok)
	ws.notify(taskNotice(10, 12))
	await vi.advanceTimersByTimeAsync(200)
	expect(comments.queryFn).toHaveBeenCalledOnce()
	for (let i = 20; i < 40; i++) ws.notify(taskNotice(i, 12))
	await vi.advanceTimersByTimeAsync(2000)
	expect(comments.queryFn).toHaveBeenCalledOnce()
	complete('earlier response')
	await vi.advanceTimersByTimeAsync(1600)
	expect(comments.queryFn).toHaveBeenCalledTimes(2)
	expect(f.cache.getQueryData(['comments', 12, 1])).toBe('authorized read')
	ws.notify(taskNotice(50, 12))
	await comments.observer.refetch()
	await vi.advanceTimersByTimeAsync(2000)
	expect(comments.queryFn).toHaveBeenCalledTimes(3)
	f.stop.abort()
	comments.release()
})

it('团队邀请刷新项目列表，重连只刷新已打开的任务与评论', async () => {
	const f = fixture()
	const projects = watch(f, ['projects'])
	const task = watch(f, ['task', 12])
	const comments = watch(f, ['comments', 12, 1])
	const closed = watch(f, ['comments', 13, 1])
	closed.release()
	const ws = first()
	ws.notify(ok)
	ws.notify({ ...notify, data: { id: 1, name: 'team.member.added' } })
	await vi.advanceTimersByTimeAsync(200)
	expect(projects.queryFn).toHaveBeenCalledOnce()
	expect(comments.queryFn).not.toHaveBeenCalled()
	ws.close(1013)
	first(4000).notify(ok)
	await vi.advanceTimersByTimeAsync(200)
	expect(projects.queryFn).toHaveBeenCalledTimes(2)
	expect(task.queryFn).toHaveBeenCalledOnce()
	expect(comments.queryFn).toHaveBeenCalledOnce()
	expect(closed.queryFn).not.toHaveBeenCalled()
	f.stop.abort()
	projects.release()
	task.release()
	comments.release()
})

it('计时订阅遵守站点模块，令牌续期不重复订阅', () => {
	const f = fixture(true),
		ws = first()
	const timerQuery = watch(f, ['time-entries'])
	ws.notify(ok)
	ws.notify(timer)
	f.rotate?.()
	f.rotate?.()
	expect(ws.messages.at(-1)).toEqual({ action: 'auth', token: 'v2' })
	ws.notify(ok)
	expect(ws.messages.at(-1)).toEqual({ action: 'auth', token: 'v3' })
	ws.notify(ok)
	expect(ws.messages.filter((x) => x.action === 'subscribe')).toHaveLength(5)
	vi.advanceTimersByTime(200)
	expect(f.labels()).toEqual(['time-entries'])
	f.stop.abort()
	timerQuery.release()
})

it('模块信息晚于连接时补订阅，关闭后取消订阅及待刷新事件', () => {
	const f = fixture()
	const ws = first()
	const key = ['settings', 'capabilities']
	const timerQuery = watch(f, ['time-entries'])
	ws.notify(ok)
	f.cache.setQueryData(key, { enabled_pro_features: ['time_tracking'] })
	expect(ws.messages).toHaveLength(3)
	f.cache.setQueryData(key, { astering_modules: ['time_tracking'] })
	expect(ws.messages.slice(-3).map((m) => m.action)).toEqual(Array(3).fill('subscribe'))
	ws.notify(timer)
	f.cache.setQueryData(key, { astering_modules: [] })
	expect(ws.messages.slice(-3).map((m) => m.action)).toEqual(Array(3).fill('unsubscribe'))
	vi.advanceTimersByTime(200)
	expect(f.labels()).toEqual([])
	f.stop.abort()
	timerQuery.release()
})

it('离线、后台和退出不保活，恢复时按账户补拉', () => {
	const f = fixture(),
		ws = first()
	ws.notify(ok)
	f.cache.setQueryData(['notifications'], 'authorized cache')
	f.document.hidden = true
	f.document.dispatchEvent(new Event('visibilitychange'))
	ws.notify(changed)
	vi.advanceTimersByTime(300000)
	expect(Device.sockets).toHaveLength(1)
	expect(f.labels()).toEqual([])
	f.document.hidden = false
	f.document.dispatchEvent(new Event('visibilitychange'))
	const active = first(500)
	expect(active).not.toBe(ws)
	active.notify(ok)
	vi.advanceTimersByTime(250)
	expect(f.labels()).toContain('notifications')
	expect(f.changed).toHaveBeenCalledOnce()
	f.nav.onLine = false
	f.window.dispatchEvent(new Event('offline'))
	vi.advanceTimersByTime(300000)
	expect(Device.sockets).toHaveLength(2)
	f.stop.abort()
	f.nav.onLine = true
	f.window.dispatchEvent(new Event('online'))
	vi.advanceTimersByTime(300000)
	expect(Device.sockets).toHaveLength(2)
})

it('首次订阅复核此前已取得的模型目录，未使用模型的页面无需读取', async () => {
	const f = fixture()
	const models = watch(f, ['arona', 'settings'])
	first().notify(ok)
	await vi.advanceTimersByTimeAsync(200)
	expect(models.queryFn).toHaveBeenCalledOnce()
	expect(f.checkDirectory).toHaveBeenCalledOnce()
	expect(f.changed).not.toHaveBeenCalled()
	f.stop.abort()
	models.release()

	const clean = fixture()
	first().notify(ok)
	await vi.advanceTimersByTimeAsync(200)
	expect(clean.changed).not.toHaveBeenCalled()
	expect(clean.checkDirectory).not.toHaveBeenCalled()
	expect(clean.labels()).toEqual([])
	clean.stop.abort()
})

it('首连补读与真实授权事件重叠时只通知实际变更', async () => {
	const f = fixture()
	const models = watch(f, ['arona', 'settings'])
	const ws = first()
	ws.notify(ok)
	ws.notify(changed)
	await vi.advanceTimersByTimeAsync(200)
	expect(models.queryFn).toHaveBeenCalledOnce()
	expect(f.checkDirectory).not.toHaveBeenCalled()
	expect(f.changed).toHaveBeenCalledOnce()
	f.stop.abort()
	models.release()
})

it('首次订阅等待已有的模型目录读取结束，退出后不补读', async () => {
	for (const leave of [false, true]) {
		const f = fixture()
		const key = ['arona', 'settings']
		let release = (_value: string) => {}
		const firstRead = new Promise<string>((resolve) => (release = resolve))
		const read = vi.fn(async () => 'current settings').mockImplementationOnce(() => firstRead)
		const observer = new QueryObserver(f.cache, { queryKey: key, queryFn: read })
		const unsubscribe = observer.subscribe(() => {})
		first().notify(ok)
		await vi.advanceTimersByTimeAsync(200)
		expect(read).toHaveBeenCalledOnce()
		if (leave) f.stop.abort()
		release('settings read before the first subscription')
		await vi.advanceTimersByTimeAsync(1700)
		expect(read).toHaveBeenCalledTimes(leave ? 1 : 2)
		if (!leave) expect(f.cache.getQueryData(key)).toBe('current settings')
		unsubscribe()
		f.stop.abort()
	}
})

it('鉴权失败停止重连，只有新令牌触发重试', () => {
	const f = fixture(),
		ws = first()
	ws.notify({ error: 'invalid_token' })
	vi.advanceTimersByTime(900000)
	expect(Device.sockets).toHaveLength(1)
	f.rotate?.()
	const again = first(350)
	expect(again.messages[0]).toEqual({
		action: 'auth',
		token: 'v2',
		initial_events: initial,
		watch_project_access: true,
	})
	again.notify(ok)
	again.close(1008)
	vi.advanceTimersByTime(900000)
	expect(Device.sockets).toHaveLength(2)
	f.stop.abort()
})

it('旧站未启用时只做有限探测，已连接的可在网络故障后恢复', () => {
	const f = fixture()
	vi.advanceTimersByTime(900000)
	expect(Device.sockets).toHaveLength(3)
	expect(f.online).not.toHaveBeenCalledWith(true)
	f.window.dispatchEvent(new Event('online'))
	const again = first(400)
	again.notify(ok)
	again.close(1013)
	const next = first(3900)
	expect(next).not.toBe(again)
	next.notify(ok)
	expect(f.online).toHaveBeenLastCalledWith(true)
	f.stop.abort()
	expect(retryDelay(0, 0)).toBe(2250)
	expect(retryDelay(30, 1)).toBe(150000)
})

it('握手被服务端拒绝后，重复切换标签不能绕过退避窗口', () => {
	const f = fixture()
	first().close(1006)
	for (let n = 0; n < 40; n++) {
		f.document.hidden = true
		f.document.dispatchEvent(new Event('visibilitychange'))
		f.document.hidden = false
		f.document.dispatchEvent(new Event('visibilitychange'))
		vi.advanceTimersByTime(600)
	}
	expect(Device.sockets).toHaveLength(1)
	vi.advanceTimersByTime(40000)
	expect(Device.sockets).toHaveLength(2)
	f.stop.abort()
})
