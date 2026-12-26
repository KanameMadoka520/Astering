import type { ChatTurn, ChatAttachment, ModelStep } from '@sdk/types.gen'

export const isImage = (file: ChatAttachment) => /^image\/(png|gif|webp|jpeg)$/i.test(file.mime ?? '')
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

// Preserves the .81 outputSpeed helper's per-response timing convention.
export function speed(step?: ModelStep) {
	const usage = step?.usage
	if (
		!usage?.reported ||
		usage.partial ||
		!Number.isSafeInteger(usage.output) ||
		!step?.duration_ms ||
		step.duration_ms <= 0
	)
		return
	let n = usage.output!
	if (step.streaming === false)
		return n > 0 ? { rate: (n * 1000) / step.duration_ms, mode: 'request' } : undefined
	if (!step.streaming || step.tool_calls?.length) return
	let first = step.first_token_ms
	let mode = 'stream'
	if (usage.reasoning_reported) {
		if (!Number.isSafeInteger(usage.reasoning) || usage.reasoning! < 0 || usage.reasoning! > n) return
		if (usage.reasoning && !step.reasoning) {
			n -= usage.reasoning
			first = step.first_text_ms
			mode = 'visible'
		}
	}
	if (n <= 1 || first == null || first < 0 || first >= step.duration_ms) return
	return { rate: ((n - 1) * 1000) / (step.duration_ms - first), mode }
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
