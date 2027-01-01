import type { ChatTurn, ChatAttachment, ModelStep } from '@sdk/types.gen'
import { keepAnimatedOriginal } from '../core/animatedImage'
import { tokenCount } from './report'

export const isImage = (file: ChatAttachment) => /^image\/(png|gif|webp|jpeg)$/i.test(file.mime ?? '')
export function canReadText(file: ChatAttachment) {
	const mime = file.mime?.split(';')[0].trim().toLowerCase() ?? ''
	return mime.startsWith('text/') || mime === 'application/json'
}
export const number = (n: number) => String(n).padStart(2, '0')
export const size = (n?: number) => {
	if (n === undefined) return '—'
	if (n < 1024) return n + ' B'
	return n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'
}
export const seconds = (n?: number | null) => (n == null ? '—' : (n / 1000).toFixed(2) + ' s')
export function stamp(value?: string, compact = false) {
	if (!value || value.startsWith('0001-01-01T00:00:00')) return ''
	const ms = Date.parse(value)
	if (!Number.isFinite(ms)) return ''
	const date = new Date(ms + 8 * 3600000).toISOString()
	return compact ? date.slice(5, 10) : date.slice(0, 10) + ' ' + date.slice(11, 19) + ' GMT+8'
}
export const activity = (status: ChatTurn['status'], zh: boolean) => {
	if (!status) return '—'
	const labels = {
		running: ['工作中', 'Working'],
		completed: ['已完成', 'Completed'],
		failed: ['执行失败', 'Failed'],
		interrupted: ['执行中断', 'Interrupted'],
		stopped: ['已停止', 'Stopped'],
		awaiting_input: ['等待回复', 'Needs input'],
		awaiting_approval: ['等待审核', 'Needs approval'],
		paused: ['已暂停', 'Paused'],
	}
	return labels[status]?.[zh ? 0 : 1] ?? status
}

type OutputSpeed =
	| { rate: number; mode: 'stream' | 'visible' | 'request'; tokens: number; durationMs: number }
	| { rate: null; reason: 'usage' | 'timing' | 'short' | 'tools' }

// Use the last model response's observed timing and provider-reported counts.
export function speed(step?: ModelStep): OutputSpeed {
	const usage = step?.usage
	let tokens = tokenCount(usage, 'output')
	if (!usage || usage.partial || tokens === undefined) return { rate: null, reason: 'usage' }
	const duration = step?.duration_ms
	if (!duration || !Number.isFinite(duration) || duration < 0) return { rate: null, reason: 'timing' }
	if (step?.tool_calls?.length) return { rate: null, reason: 'tools' }
	if (step?.streaming === false)
		return tokens > 0
			? { rate: (tokens * 1000) / duration, mode: 'request', tokens, durationMs: duration }
			: { rate: null, reason: 'short' }
	if (!step?.streaming) return { rate: null, reason: 'timing' }
	let first = step.first_token_ms
	let mode: 'stream' | 'visible' = 'stream'
	if (usage.reasoning_reported) {
		if (!Number.isSafeInteger(usage.reasoning) || usage.reasoning! < 0 || usage.reasoning! > tokens)
			return { rate: null, reason: 'usage' }
		if (usage.reasoning) {
			tokens -= usage.reasoning
			first = step.first_text_ms
			mode = 'visible'
		}
	}
	if (tokens <= 1) return { rate: null, reason: 'short' }
	if (first == null || !Number.isFinite(first) || first < 0 || first >= duration)
		return { rate: null, reason: 'timing' }
	const durationMs = duration - first
	return { rate: ((tokens - 1) * 1000) / durationMs, mode, tokens, durationMs }
}

export function safeLink(raw: string | undefined) {
	if (!raw?.trim()) return
	try {
		const url = new URL(raw, location.href)
		if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url
	} catch {
		/* Keep the human-readable label. */
	}
}

export async function asWebp(file: File) {
	if (await keepAnimatedOriginal(file)) return file
	const source = await createImageBitmap(file)
	const canvas = document.createElement('canvas')
	try {
		if (source.width * source.height > 50_000_000) throw new Error('large_image')
		canvas.width = source.width
		canvas.height = source.height
		const context = canvas.getContext('2d')
		if (!context) throw new Error('canvas_unavailable')
		context.drawImage(source, 0, 0)
		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.9))
		if (blob?.type !== 'image/webp') throw new Error('webp_unavailable')
		return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.webp', { type: 'image/webp' })
	} finally {
		source.close()
		canvas.width = canvas.height = 0
	}
}
