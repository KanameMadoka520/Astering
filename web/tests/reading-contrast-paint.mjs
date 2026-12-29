// This function runs in Playwright’s browser context. Composite from the sample
// outwards so node opacity acts on the entire local paint before meeting its parent.
export function paint(element, part) {
	const canvas = document.createElement('canvas')
	canvas.width = canvas.height = 1
	const ctx = canvas.getContext('2d', { willReadFrequently: true })
	const transparent = [0, 0, 0, 0]
	function rgba(value) {
		ctx.clearRect(0, 0, 1, 1)
		ctx.fillStyle = '#010203'
		ctx.fillStyle = value
		if (ctx.fillStyle === '#010203' && value !== 'rgb(1, 2, 3)')
			throw new Error('Unsupported CSS colour: ' + value)
		ctx.fillRect(0, 0, 1, 1)
		const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data
		return [r, g, b, alpha / 255]
	}
	function over(top, below) {
		const a = top[3] + below[3] * (1 - top[3])
		if (!a) return [...transparent]
		return [0, 1, 2].map((i) => (top[i] * top[3] + below[i] * below[3] * (1 - top[3])) / a).concat(a)
	}
	const ancestry = []
	for (let node = element; node; node = node.parentElement) ancestry.push(getComputedStyle(node))
	const style = ancestry[0]
	const type = part === 'placeholder' ? getComputedStyle(element, '::placeholder') : style
	function render(ink, start = 0) {
		let color = ink
		for (const layer of ancestry.slice(start)) {
			if (layer.mixBlendMode !== 'normal' || layer.filter !== 'none') return undefined
			if (layer.backgroundImage !== 'none' && color[3] < 1) return undefined
			color = over(color, rgba(layer.backgroundColor))
			color[3] *= Number(layer.opacity)
		}
		return color[3] >= 0.999 ? color.slice(0, 3) : undefined
	}
	const background = render(transparent)
	const surrounding = render(transparent, 1)
	const ink = rgba(type.color)
	if (part === 'placeholder') ink[3] *= Number(type.opacity)
	const foreground = render(ink)
	const outlineVisible =
		parseFloat(style.outlineWidth) > 0 && !['none', 'hidden'].includes(style.outlineStyle)
	const outline = outlineVisible
		? render(rgba(style.outlineColor), parseFloat(style.outlineOffset) < 0 ? 0 : 1)
		: undefined
	const borders = ['Top', 'Right', 'Bottom', 'Left'].map((side) => ({
		width: parseFloat(style['border' + side + 'Width']),
		line: style['border' + side + 'Style'],
		color: style['border' + side + 'Color'],
		paint: render(rgba(style['border' + side + 'Color'])),
	}))
	const box = element.getBoundingClientRect()
	const outer = { top: 0, bottom: innerHeight, left: 0, right: innerWidth }
	for (let parent = element.parentElement; parent; parent = parent.parentElement) {
		const clip = parent.getBoundingClientRect()
		const css = getComputedStyle(parent)
		if (css.overflowY !== 'visible') {
			outer.top = Math.max(outer.top, clip.top)
			outer.bottom = Math.min(outer.bottom, clip.bottom)
		}
		if (css.overflowX !== 'visible') {
			outer.left = Math.max(outer.left, clip.left)
			outer.right = Math.min(outer.right, clip.right)
		}
	}
	const room = [
		box.top - outer.top,
		outer.right - box.right,
		outer.bottom - box.bottom,
		box.left - outer.left,
	]
	return {
		foreground,
		background,
		surrounding,
		outline,
		borders,
		font: parseFloat(type.fontSize),
		weight: Number(type.fontWeight),
		cssColor: type.color,
		cssBackground: style.backgroundColor,
		cssOutline: outlineVisible ? style.outline : '',
		shadow: style.boxShadow,
		outlineWidth: parseFloat(style.outlineWidth),
		outlineOffset: parseFloat(style.outlineOffset),
		focusVisible: element.matches(':focus-visible'),
		room,
	}
}

const luminance = (rgb) =>
	rgb
		.map((byte) => {
			const channel = byte / 255
			return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
		})
		.reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)

export function ratio(foreground, background) {
	if (!foreground || !background) return undefined
	const light = [luminance(foreground), luminance(background)]
	return (Math.max(...light) + 0.05) / (Math.min(...light) + 0.05)
}
