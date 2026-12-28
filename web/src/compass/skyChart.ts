import { CanvasTexture, SRGBColorSpace } from 'three'

// A decorative sky chart, generated once per live globe. The grid and stars
// don't encode entries. Only the five mechanical satellites are selectable.
export function skyChart(eco: boolean) {
	const sheet = document.createElement('canvas')
	sheet.width = eco ? 256 : 512
	sheet.height = sheet.width / 2
	const c = sheet.getContext('2d', { alpha: false })
	if (!c) return
	c.scale(sheet.width / 512, sheet.width / 512)
	const sky = c.createLinearGradient(0, 0, 0, 256)
	sky.addColorStop(0, '#136685')
	sky.addColorStop(0.26, '#155477')
	sky.addColorStop(0.64, '#103654')
	sky.addColorStop(1, '#0e293d')
	c.fillStyle = sky
	c.fillRect(0, 0, 512, 256)
	c.beginPath()
	for (let x = 0; x < 512; x += 32) {
		c.moveTo(x, 0)
		c.lineTo(x, 256)
	}
	for (let y = 16; y < 256; y += 16) {
		c.moveTo(0, y)
		c.lineTo(512, y)
	}
	c.strokeStyle = '#e2f1e28f'
	c.lineWidth = 0.9
	c.stroke()
	c.beginPath()
	for (let x = 0; x <= 512; x++) {
		c.lineTo(x, 128 - 45 * Math.sin((Math.PI * x) / 256))
	}
	c.strokeStyle = '#eac78b'
	c.lineWidth = 1.6
	c.stroke()
	c.fillStyle = '#ffefc7'
	for (let i = 0; i < 200; i++) {
		const x = (i * 89.19) % 512
		const y = 24 + ((37 * i * i + 71 * i + 11) % 208)
		c.fillRect(x, y, 1.3, 1.3)
	}
	const star = [
		[-28, 8],
		[-14, -8],
		[3, -12],
		[14, 2],
		[24, -3],
		[31, 8],
		[16, 21],
		[14, 2],
	]
	for (let i = 0; i < 6; i++) {
		c.save()
		c.translate(42 + i * 85, 136 + Math.sin(i * 3.9) * 58)
		c.rotate(i * 0.79)
		c.strokeStyle = '#cfdfdc'
		c.lineWidth = 1
		c.beginPath()
		for (const [x, y] of star) c.lineTo(x, y)
		c.stroke()
		for (const [x, y] of star) {
			c.beginPath()
			c.arc(x, y, 2.1, 0, Math.PI * 2)
			c.fill()
		}
		c.restore()
	}
	const map = new CanvasTexture(sheet)
	map.colorSpace = SRGBColorSpace
	return map
}
