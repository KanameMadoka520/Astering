import type { DetectionResult, Status, ColumnMapping } from '@sdk/types.gen'
import { epoch } from '../views/schedule'

export const providers = {
	csv: { name: 'CSV', kind: 'csv' },
	'vikunja-file': { name: 'Astering / Vikunja', kind: 'file' },
	ticktick: { name: 'TickTick', kind: 'file' },
	wekan: { name: 'WeKan', kind: 'file' },
	planka: { name: 'Planka', kind: 'credentials' },
	todoist: { name: 'Todoist', kind: 'oauth' },
	trello: { name: 'Trello', kind: 'oauth' },
	'microsoft-todo': { name: 'Microsoft To Do', kind: 'oauth' },
} as const
export type Provider = keyof typeof providers
type WithKind<K extends (typeof providers)[Provider]['kind']> = {
	[P in Provider]: (typeof providers)[P]['kind'] extends K ? P : never
}[Provider]
export type OAuth = WithKind<'oauth'>
export type Source = WithKind<'file'>
export function recognized(name: string): name is Provider {
	return Object.hasOwn(providers, name)
}
export function available(names?: string[] | null) {
	return [...new Set((names ?? []).filter(recognized))]
}
export function oauth(name: Provider): name is OAuth {
	return providers[name].kind === 'oauth'
}
export function upload(name: Provider): name is Source {
	return providers[name].kind === 'file'
}
const origins: Record<OAuth, string> = {
	'microsoft-todo': 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
	todoist: 'https://todoist.com/oauth/authorize',
	trello: 'https://trello.com/1/authorize',
}
export function authorize(provider: OAuth, raw?: string) {
	if (!raw || /[\s\\#]/.test(raw)) return ''
	try {
		const url = new URL(raw)
		const path = url.origin + url.pathname
		const todoist = provider === 'todoist' && path === 'https://app.todoist.com/oauth/authorize'
		if (url.username || url.password || (!todoist && path !== origins[provider])) return ''
		return url.href
	} catch {
		return ''
	}
}
export function endpoint(raw: string) {
	if (!raw || raw.length > 4096 || /[\s\\?#]/.test(raw)) return ''
	try {
		const u = new URL(raw)
		return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''
	} catch {
		return ''
	}
}
export function receipt(row?: Status) {
	if (row?.error_kind || row?.error_message) return 'error'
	if (epoch(row?.finished_at) !== undefined) return 'done'
	if (epoch(row?.started_at) !== undefined) return 'busy'
	return 'empty'
}
export function stamp(row?: Status) {
	return [row?.id, row?.started_at, row?.finished_at, row?.error_kind].join('|')
}
export const fields = {
	title: ['标题', 'Title'],
	description: ['描述', 'Description'],
	due_date: ['截止日期', 'Due date'],
	start_date: ['开始日期', 'Start date'],
	end_date: ['结束日期', 'End date'],
	done: ['已完成', 'Done'],
	priority: ['优先级', 'Priority'],
	labels: ['标签', 'Labels'],
	project: ['项目', 'Project'],
	reminder: ['提醒', 'Reminder'],
	ignore: ['忽略', 'Ignore'],
} satisfies Record<NonNullable<ColumnMapping['attribute']>, string[]>
export const formats = [
	['2006-01-02', '2026-03-19'],
	['2006-01-02T15:04:05', '2026-03-19T13:45:00'],
	['2006-01-02T15:04:05Z07:00', '2026-03-19T13:45:00+08:00'],
	['2006-01-02T15:04:05-0700', '2026-03-19T13:45:00+0800'],
	['02/01/2006', '19/03/2026'],
	['01/02/2006', '03/19/2026'],
	['02-01-2006', '19-03-2026'],
	['01-02-2006', '03-19-2026'],
	['Jan 2, 2006', 'Mar 19, 2026'],
	['2 Jan 2006', '19 Mar 2026'],
	['02/01/2006 15:04', '19/03/2026 13:45'],
	['01/02/2006 15:04', '03/19/2026 13:45'],
	['2006-01-02 15:04:05', '2026-03-19 13:45:00'],
	['2006-01-02 15:04', '2026-03-19 13:45'],
	['Mon, 02 Jan 2006 15:04:05 -0700', 'Thu, 19 Mar 2026 13:45:00 +0800'],
	['02 Jan 06 15:04 -0700', '19 Mar 26 13:45 +0800'],
	['Mon Jan _2 15:04:05 2006', 'Thu Mar 19 13:45:00 2026'],
	['Mon Jan _2 15:04:05 MST 2006', 'Thu Mar 19 13:45:00 UTC 2026'],
	['Monday, 02-Jan-06 15:04:05 MST', 'Thursday, 19-Mar-26 13:45:00 UTC'],
	['Mon, 02 Jan 2006 15:04:05 MST', 'Thu, 19 Mar 2026 13:45:00 UTC'],
	['02 Jan 06 15:04 MST', '19 Mar 26 13:45 UTC'],
	['2006/01/02', '2026/03/19'],
	['02.01.2006', '19.03.2026'],
	['02.01.2006 15:04', '19.03.2026 13:45'],
]
export function draft(result: DetectionResult) {
	const choices = new Map((result.suggested_mapping ?? []).map((item) => [item.column_index, item.attribute]))
	const mapping = (result.columns ?? []).map((column_name, column_index) => {
		const raw = choices.get(column_index)
		const attribute = raw && Object.hasOwn(fields, raw) ? raw : 'ignore'
		return { column_name, column_index, attribute }
	})
	return {
		mapping,
		delimiter: result.delimiter || ',',
		quote_char: result.quote_char || '"',
		date_format: result.date_format || formats[0][0],
		skip_rows: 0,
	}
}
export type CsvDraft = ReturnType<typeof draft>
export function config(input: CsvDraft) {
	if (
		input.mapping.length > 512 ||
		!input.mapping.some((item) => item.attribute === 'title') ||
		input.mapping.some(
			(item, index) => item.column_index !== index || !Object.hasOwn(fields, item.attribute),
		) ||
		!Number.isSafeInteger(input.skip_rows) ||
		input.skip_rows < 0 ||
		!input.date_format ||
		![',', ';', '\t', '|'].includes(input.delimiter) ||
		!['\"', "'"].includes(input.quote_char) ||
		input.delimiter === input.quote_char
	)
		return ''
	return JSON.stringify(input)
}
export function archiveHead(chunk: Uint8Array) {
	return (
		chunk.length >= 4 &&
		chunk[0] === 0x50 &&
		chunk[1] === 0x4b &&
		((chunk[2] === 3 && chunk[3] === 4) || (chunk[2] === 5 && chunk[3] === 6))
	)
}
export type ReturnCode = { code: string; state: string }
export function extractOAuth(url: URL, provider: Provider) {
	if (!oauth(provider)) return undefined
	const code =
		provider === 'trello' ? new URLSearchParams(url.hash.slice(1)).get('token') : url.searchParams.get('code')
	const state = url.searchParams.get('state')
	if (!code || !state || code.length > 8192 || state.length > 2048 || /[\s\u0000-\u001f]/.test(code + state))
		return undefined
	return { code, state }
}
export const files = {
	'vikunja-file': { label: 'ZIP', accept: '.zip,application/zip' },
	wekan: { label: 'JSON', accept: '.json,application/json' },
	ticktick: { label: 'CSV', accept: '.csv,text/csv' },
}
export function issue(kind: string | undefined, zh: boolean) {
	switch (kind) {
		case 'credentials':
			return zh ? '验证失败，请重新授权或检查凭据。' : 'Check your credentials or authorize again.'
		case 'queue':
			return zh ? '未能加入队列，请稍后刷新状态。' : 'Unable to queue the import. Refresh later.'
		case 'interrupted':
			return zh
				? '上次导入中断。请先核对项目中已有的数据。'
				: 'Import interrupted. Check existing projects before trying again.'
		case 'upload':
			return zh ? '上传失败，请检查文件类型和大小。' : 'Upload failed. Check the file format and size.'
		default:
			return zh
				? '请检查来源数据，并核对是否有部分内容已导入。'
				: 'Check the source data and look for partially imported items.'
	}
}

/** Detect a cut-off ZIP even on chunked downloads where Content-Length is missing.
 * At most one EOCD record and its maximum-length comment are retained. The
 * archive itself may be streamed directly to disk. Not a contents/CRC check. */
export class ArchiveEnd {
	private readonly bytes = new Uint8Array(22 + 65535)
	private cursor = 0
	private used = 0
	append(input: Uint8Array) {
		const n = this.bytes.length
		if (input.length >= n) {
			this.bytes.set(input.subarray(-n))
			this.cursor = 0
			this.used = n
			return
		}
		const split = Math.min(n - this.cursor, input.length)
		this.bytes.set(input.subarray(0, split), this.cursor)
		this.bytes.set(input.subarray(split))
		this.cursor = (this.cursor + input.length) % n
		this.used = Math.min(this.used + input.length, n)
	}
	complete() {
		const n = this.bytes.length
		for (let distance = 22; distance <= this.used; distance++) {
			const i = (this.cursor + n - distance) % n
			if (
				this.bytes[i] !== 0x50 ||
				this.bytes[(i + 1) % n] !== 0x4b ||
				this.bytes[(i + 2) % n] !== 5 ||
				this.bytes[(i + 3) % n] !== 6
			)
				continue
			const comment = this.bytes[(i + 20) % n] + 256 * this.bytes[(i + 21) % n]
			if (comment + 22 === distance) return true
		}
		return false
	}
}
