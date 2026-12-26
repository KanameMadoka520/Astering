import type { Detail, Quality } from './types'

type Hardware = {
	deviceMemory?: number
	hardwareConcurrency?: number
	connection?: { saveData?: boolean; effectiveType?: string }
}
export function qualityLevel(
	mode: Quality,
	width: number,
	device: Hardware,
	reduced: boolean,
): Detail | 'static' {
	if (mode !== 'auto') return mode
	const data = device.connection
	if (
		data?.saveData ||
		reduced ||
		(data?.effectiveType && ['slow-2g', '2g', '3g'].includes(data.effectiveType)) ||
		(device.deviceMemory ?? 4) < 3 ||
		(device.hardwareConcurrency ?? 4) < 3
	)
		return 'static'
	return width < 610 || (device.deviceMemory ?? 8) < 5 ? 'eco' : 'standard'
}

export function pixels(level: Detail, width: number, height: number, ratio: number) {
	const limit = Math.min({ fine: 1.5, standard: 1.33, eco: 1 }[level], width < 550 ? 1.15 : 1.5)
	const budget = { fine: 1_260_000, standard: 820_000, eco: 380_000 }[level]
	return Math.min(ratio, limit, Math.sqrt(budget / Math.max(1, width * height)))
}

// Each active scene owns one render subscription. Repeated events share a frame.
const pending = new Set<FrameRequestCallback>()
let frame = 0
function paint(time: number) {
	frame = 0
	const jobs = [...pending]
	pending.clear()
	for (const task of jobs) task(time)
}
export function wake(render: FrameRequestCallback) {
	pending.add(render)
	if (!frame) frame = requestAnimationFrame(paint)
}
export function sleep(render: FrameRequestCallback) {
	pending.delete(render)
	if (frame && pending.size === 0) {
		cancelAnimationFrame(frame)
		frame = 0
	}
}
