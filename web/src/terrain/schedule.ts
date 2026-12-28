import type { Detail, Quality } from './types'

type Hardware = {
	deviceMemory?: number
	hardwareConcurrency?: number
	connection?: { saveData?: boolean; effectiveType?: string }
}
export type Display = {
	width: number
	height: number
	reduced: boolean
	visible: boolean
	device: Hardware
}

/** Snapshot mutable browser signals. Reading navigator.connection in a derived
 * value alone won't notify a mounted scene when the network changes. */
export function observeDisplay(host: HTMLElement, update: (next: Display) => void) {
	const media = matchMedia('(prefers-reduced-motion: reduce)')
	const device: Hardware = navigator
	const connection = device.connection
	let width = 0,
		height = 0,
		visible = false
	function sync() {
		update({ width, height, visible: visible && !document.hidden, reduced: media.matches, device })
	}
	const viewport = new IntersectionObserver((entries) => {
		const last = entries.at(-1)
		visible = !!last?.isIntersecting
		sync()
	})
	const size = new ResizeObserver(([entry]) => {
		if (!entry) return
		width = entry.contentRect.width
		height = entry.contentRect.height
		sync()
	})
	media.addEventListener('change', sync)
	document.addEventListener('visibilitychange', sync)
	if (connection instanceof EventTarget) connection.addEventListener('change', sync)
	viewport.observe(host)
	size.observe(host)
	sync()
	return () => {
		viewport.disconnect()
		size.disconnect()
		media.removeEventListener('change', sync)
		document.removeEventListener('visibilitychange', sync)
		if (connection instanceof EventTarget) connection.removeEventListener('change', sync)
	}
}

// Count slow frames only within one continuous movement. Idle time between
// two separate clicks is not evidence that the renderer missed a frame.
export function slowFrames(threshold: number, limit: number) {
	let count = 0
	return (elapsed: number) => {
		// At less than ten frames per second a complete camera move can be
		// over before four samples arrive. Two such frames justify a drop.
		count = elapsed > threshold ? count + (elapsed > 100 ? 2 : 1) : 0
		if (count < limit) return false
		count = 0
		return true
	}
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

// A transient non-antialiased context can leave WebKit one frame behind
// (or blank until the second draw). Keep small eco views antialiased at
// DPR 1 and retain one colour buffer for larger eco views. No extra frames.
export function contextAttributes(detail: Detail, width: number, height: number): WebGLContextAttributes {
	const antialias = detail !== 'eco' || width * height <= 120_000
	return { alpha: true, antialias, preserveDrawingBuffer: !antialias, powerPreference: 'low-power' }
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
