// The axis runs clockwise from twelve o'clock, in an 800-unit drawing.
// Wider gaps at north and south keep the two index marks clear.
export const bearings = [30, 70, 110, 150, 210, 250, 290, 330] as const
const rad = Math.PI / 180
const round = (n: number) => Number(n.toFixed(2))
const percent = (n: number) => round(n * 100) + '%'
export function point(radius: number, degrees: number) {
	return [round(Math.sin(degrees * rad) * radius), round(-Math.cos(degrees * rad) * radius)] as const
}
export function delta(from: number, to: number) {
	return ((((to - from) % 360) + 540) % 360) - 180
}
export function closest(degrees: number) {
	let best = 0
	for (let i = 1; i < bearings.length; i++)
		if (Math.abs(delta(degrees, bearings[i])) < Math.abs(delta(degrees, bearings[best]))) best = i
	return best
}
export function direction(x: number, y: number) {
	return Math.atan2(x, -y) / rad
}

// Estimate angular velocity from the final uninterrupted arc. Project at most
// one detent, never a full spin, and ignore flicks after a deliberate hold.
export class DialMotion {
	private at = -Infinity
	private last = 0
	private speed = 0
	private travel = 0

	reset() {
		this.at = -Infinity
		this.travel = this.speed = 0
	}

	add(angle: number, at: number) {
		const elapsed = at - this.at
		const distance = delta(this.last, angle)
		if (!distance && elapsed < 90) return
		if (elapsed > 90 || elapsed <= 0 || Math.abs(distance) > 60) this.reset()
		else {
			// Reverse direction without carrying the previous impulse through
			// the new gesture. Weight samples by time, not display refresh rate.
			if (distance * this.travel < 0) this.reset()
			const blend = 1 - Math.exp(-elapsed / 32)
			this.speed += (distance / elapsed - this.speed) * blend
			this.travel += distance
		}
		this.at = at
		this.last = angle
	}

	target(angle: number, at: number, reduced: boolean) {
		const nearest = closest(angle)
		const rest = at - this.at
		if (reduced || Math.abs(this.travel) < 14 || rest >= 90 || rest < 0) return nearest
		const speed = this.speed * Math.exp(-rest / 38)
		if (Math.abs(speed) < 0.21) return nearest
		// Respect a pointer released directly on a label.
		if (Math.abs(delta(angle, bearings[nearest])) < 8) return nearest
		return closest(angle + Math.max(-28, Math.min(28, speed * 52)))
	}
}

function blade(bearing: number) {
	const arc = (r: number, a: number, b: number) =>
		Array.from({ length: 18 }, (_, i) => point(r, bearing + a + ((b - a) * i) / 17))
	const edge = [
		...arc(377, -17.8, 17.8),
		point(368, bearing + 19.2),
		point(261, bearing + 19.2),
		...arc(249, 16.9, -16.9),
		point(261, bearing - 19.2),
		point(368, bearing - 19.2),
	]
	const xs = edge.map((p) => p[0]),
		ys = edge.map((p) => p[1])
	const x = Math.min(...xs),
		y = Math.min(...ys)
	const width = Math.max(...xs) - x,
		height = Math.max(...ys) - y
	const place = ([u, v]: readonly number[]) => [percent((u - x) / width), percent((v - y) / height)]
	const [cx, cy] = place(point(310, bearing))
	const [tx, ty] = point(1, bearing)
	const area = edge.map((p) => place(p).join(' ')).join(',')
	const shape = 'M' + edge.map((p) => p.join(' ')).join('L') + 'Z'
	const style =
		'left:' +
		percent((400 + x) / 800) +
		';top:' +
		percent((400 + y) / 800) +
		';width:' +
		percent(width / 800) +
		';height:' +
		percent(height / 800) +
		';clip-path:polygon(' +
		area +
		')' +
		';--cx:' +
		cx +
		';--cy:' +
		cy +
		';--tx:' +
		tx +
		';--ty:' +
		ty
	return { bearing, shape, style, viewBox: [x, y, width, height].join(' ') }
}
export const blades = bearings.map(blade)

export function scaleTicks(radius: number, n: number, large: number, small: number) {
	return Array.from({ length: n }, (_, i) => {
		const a = (i * 360) / n
		const length = i % 5 === 0 ? large : small
		return 'M' + point(radius, a).join(' ') + 'L' + point(radius - length, a).join(' ')
	}).join('')
}
export const ringMarks = scaleTicks(240, 180, 13, 5)
export const rimMarks = scaleTicks(395, 240, 10, 4)
export const encoder = scaleTicks(360, 120, 7, 3)
