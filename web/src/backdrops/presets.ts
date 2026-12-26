/** The six v81 cover palettes, with new contour lines and survey marks.
 * Small tiles and full assets share one figure, and never start a render loop. */
export const plates = [
	{ id: 'aurora', label: ['极光', 'Aurora'], colors: ['#0f766e', '#67e8f9'], pattern: 'waves' },
	{ id: 'sunset', label: ['落日', 'Sunset'], colors: ['#be185d', '#fdba74'], pattern: 'waves' },
	{ id: 'night', label: ['夜空', 'Night'], colors: ['#312e81', '#a78bfa'], pattern: 'dots' },
	{ id: 'forest', label: ['林地', 'Forest'], colors: ['#14532d', '#a3e635'], pattern: 'circles' },
	{ id: 'ocean', label: ['海岸', 'Ocean'], colors: ['#075985', '#38bdf8'], pattern: 'grid' },
	{ id: 'sand', label: ['沙丘', 'Sand'], colors: ['#92400e', '#fde68a'], pattern: 'circles' },
] as const
export type Plate = (typeof plates)[number]

export function draw(canvas: HTMLCanvasElement, item: Plate, w = 272) {
	canvas.width = w
	canvas.height = (w * 9) / 16
	const g = canvas.getContext('2d')
	if (!g) return false
	const num = plates.indexOf(item)
	const mirror = num % 2 === 1
	g.scale(w / 1600, w / 1600)
	const tone = g.createLinearGradient(80, 40, 1520, 820)
	tone.addColorStop(0, item.colors[0])
	tone.addColorStop(1, item.colors[1])
	g.fillStyle = tone
	g.fillRect(0, 0, 1600, 900)
	const line = (x: number, y: number, u: number, v: number) => {
		g.moveTo(x, y)
		g.lineTo(u, v)
	}
	const arc = (x: number, y: number, r: number) => {
		g.moveTo(x + r, y)
		g.arc(x, y, r, 0, 2 * Math.PI)
	}
	g.save()
	if (mirror) {
		g.translate(1600, 0)
		g.scale(-1, 1)
	}
	g.fillStyle = '#fffbec'
	if (item.pattern === 'waves') {
		g.globalAlpha = 0.64
		g.beginPath()
		arc(1108, 413, 227)
		g.fill()
		g.globalAlpha = 1
		for (let i = 0; i < 36; i++) {
			const start = i * 36 - 140
			g.beginPath()
			g.moveTo(-20, start)
			g.bezierCurveTo(470, 500 - start * 0.15, 1124, 1.1 * start - 300, 1680, start)
			g.lineTo(1680, 1050)
			g.lineTo(-20, 1050)
			g.closePath()
			if (i % 5 === 3) {
				g.fillStyle = 'rgba(20,16,30,.09)'
				g.fill()
			}
			g.strokeStyle = i % 4 === 0 ? '#fff9' : '#fff4'
			g.lineWidth = i % 4 === 0 ? 2.8 : 1.2
			g.stroke()
		}
	} else if (item.pattern === 'circles') {
		for (let i = 0; i < 4; i++) {
			const x = 230 + i * 430,
				y = i % 2 === 0 ? 160 : 693
			g.beginPath()
			arc(x, y, 202)
			g.fillStyle = '#fff3'
			g.fill()
			for (let r = 1; r < 24; r++) {
				g.beginPath()
				g.lineWidth = r % 5 === 0 ? 2.6 : 1
				g.strokeStyle = '#fffa'
				g.ellipse(x, y, 38 + r * 13, 55 + r * 8, (Math.PI * r) / 41, 0, 2 * Math.PI)
				g.stroke()
			}
		}
	} else {
		g.fillStyle = '#fff7'
		g.strokeStyle = '#fff4'
		for (let x = 0; x < 1600; x += 44)
			for (let y = 0; y < 900; y += 44) {
				if (item.pattern === 'grid') g.strokeRect(x, y, 44, 44)
				else {
					g.beginPath()
					arc(x, y, 1 + 1.5 * (1 + Math.cos(Math.sqrt(x * x + y * y) / 100)))
					g.fill()
				}
			}
		g.beginPath()
		arc(920, 560, 308)
		g.fillStyle = '#fff3'
		g.fill()
		g.translate(920, 560)
		for (let i = 0; i < 30; i++) {
			g.beginPath()
			g.ellipse(0, 0, 730, 180 + i * 5, (-Math.PI * i) / 132, 0, 2 * Math.PI)
			g.strokeStyle = i % 6 === 0 ? '#fffa' : '#fffcfa66'
			g.lineWidth = i % 6 === 0 ? 2.5 : 1
			g.stroke()
		}
	}
	g.restore()
	g.strokeStyle = '#fffc'
	g.lineWidth = 2
	g.beginPath()
	for (let i = 0; i < 9; i++)
		for (let j = 0; j < 5; j++) {
			const x = 80 + i * 180,
				y = 90 + j * 180
			line(x - 7, y, x + 7, y)
			line(x, y - 7, x, y + 7)
		}
	g.stroke()
	return true
}
export async function preset(item: Plate) {
	const canvas = document.createElement('canvas')
	try {
		if (!draw(canvas, item, 1600)) throw Error('Missing canvas')
		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
		if (!blob) throw Error('Unable to prepare artwork')
		return new File([blob], 'astering-cover-' + item.id + '.png', { type: 'image/png' })
	} finally {
		canvas.width = 1
		canvas.height = 1
	}
}
