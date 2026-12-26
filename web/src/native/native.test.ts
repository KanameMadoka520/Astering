import { describe, it, expect } from 'vitest'
import { allowed, type NativeOfflineStatus, type NativeRecordingSnapshot } from './bridge'
import { applies, offline, pageValid, type Page } from './records'
import { accepts, destination, identity } from './routing'
import { holdMicrophone, microphoneInUse, speechChunks } from './playback'
const origin = 'https://native.example.test'
const api = origin + '/api/v2'
const sid = '00000000-0000-0000-0000-000000000033'
const who = { origin, id: 4, note: 1, sid }
const event = { event: 'openNotification' as const, user_id: 4, sid, server_origin: origin }
const body = { id: 4, sid, iat: 30, exp: 60 }
describe('Android 主框架和账户边界', () => {
	it('即使账户与会话一致，也不接收其他站点的录音通知', () => {
		const note = { ...event, event: 'openNote' as const, note_id: 5 }
		expect(destination(note, 4, sid, origin)).toBe('/notes/5?section=transcript')
		expect(
			destination({ ...note, server_origin: 'https://another.example.test' }, 4, sid, origin),
		).toBeUndefined()
	})
	it('只接受当前 HTTPS 站点的顶层页面和标准 API', () => {
		expect(allowed(origin + '/notes/1', origin, api, true)).toBe(true)
		expect(allowed(origin, origin, api, false)).toBe(false)
		expect(allowed(origin, origin, api + '/', true)).toBe(false)
		expect(allowed(origin, 'https://other.example.test', api, true)).toBe(false)
		expect(allowed('https://user@native.example.test', origin, api, true)).toBe(false)
		expect(allowed('http://local', 'http://local', 'http://local/api/v2', true)).toBe(false)
	})
	it('原生会话识别真人 SID 和有效的时间顺序，单靠解码不产生权限', () => {
		const sample = (p: object) => 'local.' + btoa(JSON.stringify({ type: 1, ...body, ...p })) + '.fixture'
		expect(identity(sample({}))).toEqual(body)
		for (const other of [{ type: 2 }, { id: 0 }, { sid: 'no' }, { exp: 30 }, { iat: 0 }])
			expect(identity(sample(other))).toBeUndefined()
		expect(identity(null)).toBeUndefined()
	})
	it('换号、旧 SID、倒退的签发时间或过期时间均拒绝', () => {
		expect(accepts(body, { ...body, exp: 61 })).toBe(true)
		for (const p of [{ id: 9 }, { sid: sid + 'a' }, { iat: 29 }, { exp: 58 }])
			expect(accepts(body, { ...body, ...p })).toBe(false)
	})
	it('只识别合法结构的本站操作', () => {
		for (const [kind, id, expected] of [
			['task', '55', '/tasks/55'],
			['project', '30', '/projects/30'],
			['notifications', '', '/notifications'],
			['automation', sid, '/automations/' + sid],
		]) {
			const click = { ...event, target: { kind, id } }
			expect(destination(click, 4, sid, origin)).toBe(expected)
			expect(destination(click, 4, sid + 'x', origin)).toBeUndefined()
			expect(destination(click, 2, sid, origin)).toBeUndefined()
			expect(destination(click, 4, sid, origin + 'x')).toBeUndefined()
		}
		expect(destination({ event: 'openNote', user_id: 4, sid, note_id: 1 }, 4, sid, origin)).toBe(
			'/notes/1?section=transcript',
		)
	})
	it('不接收任意目标、危险整数和查询参数', () => {
		for (const target of [
			'https://other.example',
			null,
			{ kind: 'task', id: '9007199254740993' },
			{ kind: 'project', id: '1?cheat' },
			{ kind: 'automation', id: './' },
		])
			expect(destination({ ...event, target }, 4, sid, origin)).toBeUndefined()
	})
})
describe('原生录音消息', () => {
	const row: NativeRecordingSnapshot = {
		user_id: 4,
		sid,
		note_id: 1,
		state: 'recording',
		sequence: 1,
		allow_background: false,
	}
	const status: NativeOfflineStatus = {
		available: true,
		ready: true,
		engine: 'local',
		model_id: 'test',
		model: 'Test',
		bytes: 12,
		pending_count: 1,
		pending_bytes: 100,
		max_pending_bytes: 12000,
		max_pending_count: 20,
		sample_rate: 16000,
		audio_persisted: false,
		user_id: 4,
	}
	it('只接收当前人、本篇笔记的递增序号', () => {
		expect(applies(row, who, 0)).toBe(true)
		for (const p of [
			{ user_id: 9 },
			{ sid: 'old' },
			{ note_id: 2 },
			{ server_origin: origin + 'x' },
			{ state: 'partial' },
			{ sequence: 0 },
		])
			expect(applies({ ...row, ...p }, who, 0)).toBe(false)
		expect(applies(row, who, 1)).toBe(false)
	})
	it('待同步只在原站点、已验证账户显示', () => {
		expect(offline(status, who)).toBe(true)
		for (const p of [
			{ user_id: 2 },
			{ ready: false },
			{ server_origin: origin + 'x' },
			{ sample_rate: 24000 },
			{ pending_count: 0.1 },
			{ pending_bytes: -1 },
		])
			expect(offline({ ...status, ...p }, who)).toBe(false)
	})
	it('待同步文字按不超过 50 条的分页读取，要求 UUID 与游标', () => {
		const one = { client_id: sid, note_id: 1, text: 'A' }
		const page: Page = { status, has_more: true, next_cursor: 'a', entries: [one] }
		expect(pageValid(page, who)).toBe(true)
		expect(pageValid({ ...page, entries: [{ ...one, client_id: 'na' }] }, who)).toBe(false)
		expect(pageValid({ ...page, next_cursor: undefined }, who)).toBe(false)
		expect(pageValid({ ...page, entries: Array(51).fill(one) }, who)).toBe(false)
	})
})
describe('本机朗读', () => {
	it('只朗读可见文字，不向 TTS 传代码块和链接地址', () => {
		const source =
			'## 读一读 [标签](https://example.test/a)\n~~~\nignored\n~~~\n![图](data:image/png;base64,abc)\n之后'
		const result = speechChunks(source).join('')
		expect(result).toContain('标签')
		expect(result).toContain('之后')
		expect(result).not.toMatch(/ignored|image|https:|abc/)
	})
	it('长文本按原生 200 UTF16 单位的上限拆分，保留完整字符', () => {
		const input = '夜空🌠'.repeat(232)
		const chunks = speechChunks(input)
		expect(chunks.every((part) => part.length <= 200)).toBe(true)
		expect(chunks.join('')).toEqual(input)
	})
})

it('同一设备的麦克风按使用者释放，重复释放不影响其他录音', () => {
	const first = holdMicrophone()
	const second = holdMicrophone()
	expect(microphoneInUse()).toBe(true)
	first()
	first()
	expect(microphoneInUse()).toBe(true)
	second()
	expect(microphoneInUse()).toBe(false)
})
