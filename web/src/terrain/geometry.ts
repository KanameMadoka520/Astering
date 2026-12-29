import { coastRail, landforms } from './landforms'
import { Miniature, dark, glass, metal, pierMini, white, yellow } from './miniature.js'
import { coastLandmarks, sandLandmarks, snowLandmarks } from './station-models'
import { steps, surveySites } from './sites'
import type { Detail, Site, TerrainGeometry } from './types'

const { min, max, abs, sin, cos, hypot, floor } = Math
const span = 2.72
const length = 2.12

function surfaceHeight(vertices: readonly number[], width: number, height: number) {
	const at = (col: number, row: number) => vertices[(row * (width + 1) + col) * 4 + 1]
	return (x: number, z: number) => {
		const u = (x / span + 0.5) * width
		const v = (z / length + 0.5) * height
		const col = floor(u)
		const row = floor(v)
		const s = u - col
		const t = v - row
		const right = at(col + 1, row)
		const down = at(col, row + 1)
		if (s + t <= 1) return at(col, row) * (1 - s - t) + right * s + down * t
		return at(col + 1, row + 1) * (s + t - 1) + right * (1 - t) + down * (1 - s)
	}
}

function viaduct(d: Miniature, fine: boolean) {
	// Sample both rails along the curve normal, keeping a constant gauge even at the ramps.
	const point = (x: number, offset: number, y: number): [number, number, number] => {
		const angle = Math.atan2(coastRail(x + 0.0005) - coastRail(x - 0.0005), 0.001)
		return [x - sin(angle) * offset, y, coastRail(x) + cos(angle) * offset]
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
		pierMini(d, x, coastRail(x), 0.125, -0.003, 0.022)
		d.block(x, 0.103, coastRail(x), 0.04, 0.01, 0.055, metal)
	}
	for (const x of [-0.56, 0, 0.58]) {
		const z = coastRail(x) - 0.04
		d.block(x, 0.081, z, 0.128, 0.045, 0.033, white, metal)
		d.block(x, 0.126, z - 0.012, 0.116, 0.037, 0.006, glass)
		d.block(x, 0.162, z, 0.131, 0.009, 0.037, white, metal)
		d.block(x, 0.157, z + 0.018, 0.062, 0.007, 0.002, yellow)
		if (x === 0) continue
		const top = x < 0 ? 0.215 : 0.155
		d.block(x, 0.125, z - 0.021, 0.029, top - 0.125, 0.031, metal, dark)
		d.block(x, top - 0.01, z - 0.023, 0.033, 0.014, 0.053, yellow)
	}
	for (const x of [-0.928, 0.928]) d.block(x, 0.121, coastRail(x), 0.051, 0.042, 0.082, yellow, dark)
}

/** A directional shadow atlas, rasterised once in the worker. The GPU does no shadow passes per frame. */
function shadows(v: Float32Array, idx: Uint32Array, extent: number, site: Site) {
	const [sx, sy, sz] = surveySites[site].sun
	const slopeX = -sx / sy,
		slopeZ = -sz / sy
	const xy = new Float32Array(v.length / 2)
	const map = new Uint8Array(extent * extent)
	for (let i = 0; i < v.length; i += 4) {
		xy[i / 2] = ((v[i] + slopeX * v[i + 1]) / 3 + 0.5) * extent
		xy[i / 2 + 1] = ((v[i + 2] + slopeZ * v[i + 1]) / 3 + 0.5) * extent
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
	const ground = landforms[site]
	for (let i = 0; i <= height; i++) {
		const z = (i / height - 0.5) * length
		for (let j = 0; j <= width; j++) {
			const x = (j / width - 0.5) * span
			const index = i * stride + j
			d.vertices.push(x, ground(x, z), z, 0)
			if (i < height && j < width)
				d.indices.push(index, index + stride, index + 1, index + 1, index + stride, index + stride + 1)
		}
	}
	const fine = level === 'fine'
	if (site === 'coast') {
		viaduct(d, fine)
		coastLandmarks(d)
	} else {
		const groundOnMesh = surfaceHeight(d.vertices, width, height)
		if (site === 'snow') snowLandmarks(d, groundOnMesh, fine)
		else sandLandmarks(d, groundOnMesh, fine)
	}

	// Compact smooth normals remove triangulation from the relief. Building faces keep hard edges.
	const normals = new Int8Array((d.vertices.length / 4) * 3)
	const dx = span / width,
		dz = length / height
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
	return { vertices, indices, normals, extent, shadow: shadows(vertices, indices, extent, site) }
}
