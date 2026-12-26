import {
	Miniature,
	dark,
	glass,
	metal,
	white,
	yellow,
	observatoryMini,
	dishMini,
	pierMini,
	spireMini,
} from './miniature.js'
import { steps } from './sites'
import type { Detail, Site, TerrainGeometry } from './types'

const { min, max, abs, sin, cos, hypot, floor, exp } = Math
const blend = (a: number, b: number, q: number) => a + (b - a) * q
const smooth = (x: number) => {
	const n = min(1, max(0, x))
	return n * n * (3 - 2 * n)
}
function hash(x: number, z: number) {
	let n = Math.imul(x, 73856093) ^ Math.imul(z, 19349663)
	n = Math.imul(n ^ (n >>> 16), 0x45d9f3b)
	return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1
}
function noise(x: number, z: number) {
	const a = floor(x),
		b = floor(z),
		u = smooth(x - a),
		v = smooth(z - b)
	return blend(blend(hash(a, b), hash(a + 1, b), u), blend(hash(a, b + 1), hash(a + 1, b + 1), u), v)
}

function rail(x: number) {
	const u = abs(x)
	return 0.148 - 0.237 * smooth((u - 0.15) / 0.36) - 0.064 * smooth((u - 0.69) / 0.23)
}

const antennae = [
	[0.58, -0.216, 0.024],
	[0.401, -0.291, 0.016],
	[0.357, -0.46, 0.01],
	[0.512, -0.455, 0.012],
	[0.67, -0.407, 0.012],
] as const

/** Domain-warped ridges and a graded corridor. A sea channel passes below the elevated centre section. */
function ground(x: number, z: number, site: Site) {
	const ridgeX = x + 0.106 * noise(x * 5 + 4, z * 3)
	const ridgeZ = z + 0.086 * noise(x * 4 - 5, z * 5 + 1)
	let height = 0
	for (let octave = 0, scale = 5, weight = 0.18; octave < 6; octave++, scale *= 2.17, weight *= 0.5) {
		height += weight * (0.5 - abs(noise(scale * ridgeX, scale * ridgeZ)))
	}
	const delta = site === 'snow' ? 0.062 : site === 'red' ? -0.025 : 0
	height += 0.177 + delta - 0.352 * z + 0.024 * noise(x * 31, z * 21)
	const gully = exp(-19 * x * x) * (1.26 - 0.29 * cos(z * 11))
	height -= 0.25 * gully
	// Ground the mounts before introducing the two banks of the rail bed.
	const west = max(abs(x + 0.57) / 0.116, abs(z + 0.18) / 0.067)
	height = blend(0.203, height, smooth((west - 0.87) / 0.97))
	const east = max(abs(x - 0.535) / 0.22, abs(z + 0.314) / 0.184)
	height = blend(0.146, height, smooth((east - 0.76) / 0.51))
	const dist = abs(z - rail(x))
	const embankment = blend(0.008, 0.113, smooth((abs(x) - 0.162) / 0.22))
	height = blend(embankment, height, smooth((dist - 0.026) / 0.105))
	if (z > rail(x)) height = min(height, 0.109 + dist * 0.62)
	if (z > 0.18) height -= 0.045 * smooth((z - 0.18) / 0.06)
	return max(0, min(0.55, height))
}

function structures(d: Miniature, site: Site, fine: boolean) {
	const m = new Miniature(
		(x, y, z) => [x * 0.035 - 0.556, y * 0.035 + 0.213, z * 0.035 - 0.165],
		d.vertices,
		d.indices,
	)
	observatoryMini(m)
	for (let i = 0; i < antennae.length; i++) {
		const [x, z, k] = antennae[i]
		dishMini(d, x, 0.147, z, k, i < 2, fine && i < 2)
		d.block(x + 0.047, 0.148, z + 0.013, 0.018, 0.012, 0.026, white, dark)
	}
	const nw = site === 'snow'
	for (const [x, z, k] of [
		[-0.063, -0.027, 0.016],
		[0.071, 0.015, 0.022],
		[0.116, 0.01, 0.009],
	]) {
		d.block(x, 0, z, 0.061, 0.043, 0.071, white, dark)
		spireMini(d, x, 0.043, z, k * (site === 'coast' ? 1 : 0.87))
	}
	if (nw) {
		d.block(-0.748, 0.11, -0.185, 0.059, 0.11, 0.061, white, metal)
		spireMini(d, -0.745, 0.218, -0.185, 0.024)
	}
	if (site === 'red') {
		d.block(0.22, 0.012, -0.176, 0.084, 0.114, 0.072, metal)
		dishMini(d, 0.22, 0.125, -0.176, 0.021, true, fine)
	}
	// Sample both rails along the curve normal, keeping a constant gauge even at the ramps.
	const point = (x: number, offset: number, y: number): [number, number, number] => {
		const angle = Math.atan2(rail(x + 0.0005) - rail(x - 0.0005), 0.001)
		return [x - sin(angle) * offset, y, rail(x) + cos(angle) * offset]
	}
	const segments = fine ? 204 : 132
	for (let i = 0; i < segments; i++) {
		const a = (i / segments - 0.5) * 1.95,
			b = ((i + 1) / segments - 0.5) * 1.95
		const strip = (left: number, right: number, height: number, ink: number) =>
			d.face(
				ink,
				point(a, left, height),
				point(b, left, height),
				point(b, right, height),
				point(a, right, height),
			)
		strip(-0.023, 0.023, 0.123, dark)
		strip(-0.004, 0.004, 0.124, yellow)
		for (const side of [-0.023, 0.023]) {
			d.face(
				metal,
				point(a, side, 0.109),
				point(b, side, 0.109),
				point(b, side, 0.123),
				point(a, side, 0.123),
			)
			strip(side * 0.61, side * 0.73, 0.125, white)
			if (i % 3 === 0) d.beam(point(a, side, 0.121), point(a, side, 0.135), 0.003, white)
		}
		if (i % 4 === 0) d.beam(point(a, -0.009, 0.1243), point(a, 0.009, 0.1243), 0.002, metal)
	}
	for (let i = -5; i <= 5; i++) {
		const x = i * 0.076
		pierMini(d, x, rail(x), 0.125, -0.003, 0.022)
		d.block(x, 0.103, rail(x), 0.04, 0.01, 0.055, metal)
	}
	for (const x of [-0.56, 0, 0.58]) {
		const z = rail(x) - 0.04
		d.block(x, 0.081, z, 0.128, 0.045, 0.033, white, metal)
		d.block(x, 0.126, z - 0.012, 0.116, 0.037, 0.006, glass)
		d.block(x, 0.162, z, 0.131, 0.009, 0.037, white, metal)
		d.block(x, 0.157, z + 0.018, 0.062, 0.007, 0.002, yellow)
		if (x === 0) continue
		const top = x < 0 ? 0.215 : 0.155
		d.block(x, 0.125, z - 0.021, 0.029, top - 0.125, 0.031, metal, dark)
		d.block(x, top - 0.01, z - 0.023, 0.033, 0.014, 0.053, yellow)
	}
	for (const x of [-0.928, 0.928]) d.block(x, 0.121, rail(x), 0.051, 0.042, 0.082, yellow, dark)
}

/** A directional shadow atlas, rasterised once in the worker. The GPU does no shadow passes per frame. */
function shadows(v: Float32Array, idx: Uint32Array, extent: number) {
	const xy = new Float32Array(v.length / 2)
	const map = new Uint8Array(extent * extent)
	for (let i = 0; i < v.length; i += 4) {
		xy[i / 2] = ((v[i] + 0.65 * v[i + 1]) / 3 + 0.5) * extent
		xy[i / 2 + 1] = ((v[i + 2] + 0.36 * v[i + 1]) / 3 + 0.5) * extent
	}
	for (let t = 0; t < idx.length; t += 3) {
		const a = idx[t] * 2,
			b = idx[t + 1] * 2,
			c = idx[t + 2] * 2
		const x = xy[a],
			y = xy[a + 1],
			bx = xy[b],
			by = xy[b + 1],
			cx = xy[c],
			cy = xy[c + 1]
		const u = bx - x,
			r = by - y,
			w = cx - x,
			s = cy - y,
			det = u * s - r * w
		if (abs(det) < 0.001) continue
		const bottom = max(0, floor(min(y, by, cy))),
			top = min(extent - 1, max(y, by, cy))
		const left = max(0, floor(min(x, bx, cx))),
			right = min(extent - 1, max(x, bx, cx))
		const y0 = v[a * 2 + 1],
			y1 = v[b * 2 + 1] - y0,
			y2 = v[c * 2 + 1] - y0
		for (let j = bottom; j <= top; j++) {
			const dy = j + 0.5 - y
			for (let i = left; i <= right; i++) {
				const dx = i + 0.5 - x
				const l = (dx * s - dy * w) / det,
					h = (u * dy - r * dx) / det
				if (l < 0 || h < 0 || l + h > 1) continue
				const k = j * extent + i
				map[k] = max(map[k], (y0 + l * y1 + h * y2) * 380)
			}
		}
	}
	return map
}

export function buildModel(site: Site, level: Detail): TerrainGeometry {
	const [width, height, extent] = steps[level]
	const d = new Miniature((x, y, z) => [x, y, z])
	const stride = width + 1
	for (let i = 0; i <= height; i++) {
		const z = (i / height - 0.5) * 2.12
		for (let j = 0; j <= width; j++) {
			const x = (j / width - 0.5) * 2.72
			const index = i * stride + j
			d.vertices.push(x, ground(x, z, site), z, 0)
			if (i < height && j < width)
				d.indices.push(index, index + stride, index + 1, index + 1, index + stride, index + stride + 1)
		}
	}
	structures(d, site, level === 'fine')

	// Compact smooth normals remove triangulation from the relief. Building faces keep hard edges.
	const normals = new Int8Array((d.vertices.length / 4) * 3)
	const dx = 2.72 / width,
		dz = 2.12 / height
	for (let i = 1; i < height; i++) {
		for (let j = 1; j < width; j++) {
			const k = i * stride + j
			const x = (d.vertices[(k - 1) * 4 + 1] - d.vertices[(k + 1) * 4 + 1]) / (2 * dx)
			const z = (d.vertices[(k - stride) * 4 + 1] - d.vertices[(k + stride) * 4 + 1]) / (2 * dz)
			const scale = 127 / hypot(x, 1, z)
			normals[k * 3] = x * scale
			normals[k * 3 + 1] = scale
			normals[k * 3 + 2] = z * scale
		}
	}
	const vertices = new Float32Array(d.vertices)
	const indices = new Uint32Array(d.indices)
	return { vertices, indices, normals, extent, shadow: shadows(vertices, indices, extent) }
}
