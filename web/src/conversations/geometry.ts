// Ported geometry, keyboard behavior and storage key from the .81 floating panel.
export type PanelGeometry = {
	x: number
	y: number
	width: number
	height: number
}

export type PanelViewport = { left: number; top: number; width: number; height: number }

export type ResizeEdge = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'
export type Operation = 'move' | ResizeEdge

export const STORAGE_KEY = 'astering-floating-arona-layout:v1'
const MARGIN = 12
const MIN_WIDTH = 360
const MIN_HEIGHT = 320

function limits(viewport: PanelViewport) {
	const left = viewport.left + MARGIN
	const top = Math.max(64, viewport.top + MARGIN)
	return {
		left,
		top,
		right: Math.max(left + 1, viewport.left + viewport.width - MARGIN),
		bottom: Math.max(top + 1, viewport.top + viewport.height - MARGIN),
	}
}

export function clampPanelGeometry(value: PanelGeometry, viewport: PanelViewport): PanelGeometry {
	const bounds = limits(viewport)
	const width = Math.min(bounds.right - bounds.left, Math.max(MIN_WIDTH, value.width))
	const height = Math.min(bounds.bottom - bounds.top, Math.max(MIN_HEIGHT, value.height))
	return {
		x: Math.max(bounds.left, Math.min(value.x, bounds.right - width)),
		y: Math.max(bounds.top, Math.min(value.y, bounds.bottom - height)),
		width,
		height,
	}
}

export function defaultPanelGeometry(viewport: PanelViewport): PanelGeometry {
	return clampPanelGeometry(
		{
			x: viewport.left + viewport.width - 476,
			y: viewport.top + viewport.height - 796,
			width: 460,
			height: Math.min(720, viewport.height - 140),
		},
		viewport,
	)
}

export function changePanelGeometry(
	start: PanelGeometry,
	operation: Operation,
	dx: number,
	dy: number,
	viewport: PanelViewport,
): PanelGeometry {
	if (operation === 'move') {
		return clampPanelGeometry(
			{
				...start,
				x: start.x + dx,
				y: start.y + dy,
			},
			viewport,
		)
	}
	const bounds = limits(viewport)
	const minWidth = Math.min(MIN_WIDTH, bounds.right - bounds.left)
	const minHeight = Math.min(MIN_HEIGHT, bounds.bottom - bounds.top)
	let left = start.x
	let top = start.y
	let right = start.x + start.width
	let bottom = start.y + start.height
	if (operation.includes('w')) left = Math.max(bounds.left, Math.min(start.x + dx, right - minWidth))
	if (operation.includes('e')) right = Math.min(bounds.right, Math.max(right + dx, left + minWidth))
	if (operation.includes('n')) top = Math.max(bounds.top, Math.min(start.y + dy, bottom - minHeight))
	if (operation.includes('s')) bottom = Math.min(bounds.bottom, Math.max(bottom + dy, top + minHeight))
	return clampPanelGeometry(
		{
			x: left,
			y: top,
			width: right - left,
			height: bottom - top,
		},
		viewport,
	)
}

export function parseGeometry(raw: string | null): PanelGeometry | null {
	try {
		const value = JSON.parse(raw ?? 'null')
		if (
			!value ||
			!['x', 'y', 'width', 'height'].every(
				(key) =>
					typeof value[key] === 'number' && Number.isFinite(value[key]) && Math.abs(value[key]) < 100000,
			)
		)
			return null
		return {
			x: value.x,
			y: value.y,
			width: value.width,
			height: value.height,
		}
	} catch {
		return null
	}
}

export function currentViewport() {
	const v = window.visualViewport
	return {
		left: v?.offsetLeft || 0,
		top: v?.offsetTop || 0,
		width: v?.width || window.innerWidth,
		height: v?.height || window.innerHeight,
	}
}
export function readGeometry() {
	try {
		return parseGeometry(localStorage.getItem(STORAGE_KEY))
	} catch {
		return null
	}
}
export function rememberGeometry(value: PanelGeometry | null) {
	try {
		if (value) localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
		else localStorage.removeItem(STORAGE_KEY)
	} catch {
		/* Storage is optional. */
	}
}
