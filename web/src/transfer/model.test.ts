import { ArchiveEnd } from './model'
import { describe, it, expect } from 'vitest'
import {
	available,
	authorize,
	endpoint,
	receipt,
	stamp,
	archiveHead,
	config,
	draft,
	extractOAuth,
	issue,
} from './model'
import { route } from '../core/navigation.svelte'

const url = (path: string) => new URL(path, 'https://local.example.test')
describe('导入方式', () => {
	it('只展示服务器实际允许且客户端能处理的迁移方式', () => {
		expect(available(null)).toEqual([])
		expect(available(['__proto__', 'toString', 'trello', 'other', 'csv', 'csv', 'CSV'])).toEqual([
			'trello',
			'csv',
		])
	})
	it('只跳转到当前服务对应的 HTTPS 授权页', () => {
		expect(authorize('todoist', 'https://todoist.com/oauth/authorize?code=x')).toContain('code=x')
		expect(authorize('todoist', 'https://app.todoist.com/oauth/authorize?state=a')).toContain('state=a')
		expect(authorize('todoist', 'https://app.todoist.com.example/oauth/authorize')).toBe('')
		expect(authorize('todoist', 'https://trello.com/1/authorize')).toBe('')
		expect(authorize('trello', 'https://trello.com.evil.example/1/authorize')).toBe('')
		expect(authorize('trello', 'https://other@trello.com/1/authorize')).toBe('')
		expect(authorize('trello', 'https://trello.com/1/authorize#token=xyz')).toBe('')
		expect(authorize('trello', 'http://trello.com/1/authorize')).toBe('')
	})
	it('OAuth 要求一次性状态，Trello 从片段读取', () => {
		expect(extractOAuth(url('/migrate/todoist?code=a'), 'todoist')).toBeUndefined()
		expect(extractOAuth(url('/migrate/todoist?code=a&state=b'), 'todoist')).toEqual({ code: 'a', state: 'b' })
		expect(extractOAuth(url('/migrate/trello?code=a&state=b#token=c'), 'trello')).toEqual({
			code: 'c',
			state: 'b',
		})
		expect(extractOAuth(url('/migrate/trello?code=a&state=b'), 'trello')).toBeUndefined()
		expect(extractOAuth(url('/migrate/csv?code=a&state=b'), 'csv')).toBeUndefined()
	})
	it('凭据与迁移地址分开', () => {
		expect(endpoint('https://planka.example/app')).toBe('https://planka.example/app')
		for (const raw of [
			'http://planka.example',
			'https://user:pass@planka.example',
			'//other.example',
			'https://planka.example?token=bogus',
			'https://planka.example/#id',
		])
			expect(endpoint(raw)).toBe('')
	})
	it('不把旧回执或零日期当作本次成功', () => {
		const zero = '0001-01-01T00:00:00Z'
		const first = { id: 7, started_at: '2026-03-19T13:45:00Z' }
		expect(receipt()).toBe('empty')
		expect(receipt({ started_at: zero, finished_at: zero })).toBe('empty')
		expect(receipt({ ...first, finished_at: zero })).toBe('busy')
		expect(receipt({ ...first, finished_at: first.started_at })).toBe('done')
		expect(receipt({ ...first, finished_at: first.started_at, error_kind: 'queue' })).toBe('error')
		expect(issue('kind-with-credential-text', true)).not.toContain('credential')
		expect(stamp(first)).not.toBe(stamp({ ...first, id: 8 }))
	})
	it('旧链接和设置入口分别可达', () => {
		expect(route(url('/user/settings/data-export')).name).toBe('export')
		expect(route(url('/user/export/download')).name).toBe('exportDownload')
		expect(route(url('/user/settings/migrate')).name).toBe('migrate')
		expect(route(url('/migrate/csv')).name).toBe('migrate')
		expect(route(url('/migrate/csv/status')).name).toBe('missing')
	})
})
describe('表格映射与归档', () => {
	it('重复列名仍按索引对应，未匹配的列默认忽略', () => {
		const result = draft({
			columns: ['任务', '任务', '备注'],
			suggested_mapping: [{ column_index: 1, attribute: 'title' }],
		})
		expect(JSON.parse(config(result)).mapping.map((item: { attribute: string }) => item.attribute)).toEqual([
			'ignore',
			'title',
			'ignore',
		])
	})
	it('标题缺失或自相矛盾时禁止提交', () => {
		const plan = draft({ columns: ['title'] })
		expect(config(plan)).toBe('')
		plan.mapping[0].attribute = 'title'
		expect(config(plan)).not.toBe('')
		expect(config({ ...plan, skip_rows: -1 })).toBe('')
		expect(config({ ...plan, skip_rows: 1.5 })).toBe('')
		expect(config({ ...plan, quote_char: plan.delimiter })).toBe('')
		plan.mapping[0].column_index = 2
		expect(config(plan)).toBe('')
	})
	it('配置变化后不复用上次的任务预览', () => {
		const plan = draft({
			columns: ['title', 'tags'],
			suggested_mapping: [{ column_index: 0, attribute: 'title' }],
		})
		const key = config(plan)
		plan.mapping[1].attribute = 'labels'
		expect(key).not.toEqual(config(plan))
	})
	it('拒绝明显不是 ZIP 的下载结果', () => {
		expect(archiveHead(new Uint8Array([0x50, 0x4b, 3, 4]))).toBe(true)
		expect(archiveHead(new Uint8Array([0x50, 0x4b, 5, 6]))).toBe(true)
		expect(archiveHead(new TextEncoder().encode('<html>'))).toBe(false)
		expect(archiveHead(new Uint8Array(0))).toBe(false)
	})
})

describe('导出流结束检测', () => {
	const end = (comment = 0) => {
		const bytes = new Uint8Array(22 + comment)
		bytes.set([0x50, 0x4b, 5, 6])
		new DataView(bytes.buffer).setUint16(20, comment, true)
		return bytes
	}
	it.each([0, 5, 65535])('支持跨网络分片与长度为 %i 的 ZIP 注释', (comment) => {
		const tail = new ArchiveEnd()
		const e = end(comment)
		tail.append(new Uint8Array(65555))
		tail.append(e.subarray(0, 21))
		expect(tail.complete()).toBe(false)
		tail.append(e.subarray(21))
		expect(tail.complete()).toBe(true)
	})
	it('整块读取的长度可超过尾部缓冲区，缺失尾部时拒绝完成', () => {
		const tail = new ArchiveEnd()
		const chunk = new Uint8Array(120000)
		chunk.set(end(), chunk.length - 22)
		tail.append(chunk.subarray(0, chunk.length - 1))
		expect(tail.complete()).toBe(false)
		tail.append(chunk)
		expect(tail.complete()).toBe(true)
	})
})
