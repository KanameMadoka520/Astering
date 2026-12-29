import type { Site } from './types'

const { abs, cos, exp, floor, max, min, sin } = Math
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (height: number) => max(0, min(0.55, height))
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
	return mix(mix(hash(a, b), hash(a + 1, b), u), mix(hash(a, b + 1), hash(a + 1, b + 1), u), v)
}

function ridges(x: number, z: number, weight: number, octaves: number) {
	let height = 0
	for (let octave = 0, scale = 5; octave < octaves; octave++, scale *= 2.17, weight *= 0.5)
		height += weight * (0.5 - abs(noise(scale * x, scale * z)))
	return height
}

function pad(
	x: number,
	z: number,
	height: number,
	[cx, cz, level, halfWidth, halfDepth]: readonly [number, number, number, number, number],
) {
	const distance = max(abs(x - cx) / halfWidth, abs(z - cz) / halfDepth)
	return mix(level, height, smooth((distance - 0.87) / 0.95))
}

export function coastRail(x: number) {
	const u = abs(x)
	return 0.148 - 0.237 * smooth((u - 0.15) / 0.36) - 0.064 * smooth((u - 0.69) / 0.23)
}

function coast(x: number, z: number) {
	const ridgeX = x + 0.106 * noise(x * 5 + 4, z * 3)
	const ridgeZ = z + 0.086 * noise(x * 4 - 5, z * 5 + 1)
	let height = ridges(ridgeX, ridgeZ, 0.166, 6)
	height += 0.176 - 0.34 * z + 0.022 * noise(x * 31, z * 21)
	height -= 0.28 * exp(-15 * x * x) * (1.24 - 0.27 * cos(z * 11))
	height = pad(x, z, height, [-0.57, -0.18, 0.203, 0.145, 0.083])
	height = pad(x, z, height, [0.575, -0.219, 0.152, 0.14, 0.089])
	const distance = abs(z - coastRail(x))
	const bank = mix(0.008, 0.113, smooth((abs(x) - 0.162) / 0.22))
	height = mix(bank, height, smooth((distance - 0.026) / 0.105))
	if (z > coastRail(x)) height = min(height, 0.109 + distance * 0.62)
	if (z > 0.18) height -= 0.058 * smooth((z - 0.18) / 0.1)
	return clamp(height)
}

export const snowPads = [
	[-0.6, -0.151, 0.196, 0.13, 0.1],
	[0, 0.233, 0.104, 0.16, 0.08],
	[0.559, -0.222, 0.249, 0.24, 0.117],
] as const

function snow(x: number, z: number) {
	const crest = z + 0.55 + 0.138 * sin(x * 4 - 0.8)
	const slope = exp(-12 * crest * crest)
	const flank = exp(-2.2 * (x + 0.11) ** 2)
	const jagged = ridges(x * 1.1 + 6, z * 0.83 - 9 + 0.11 * noise(x * 6, z * 5), 0.125 + 0.065 * slope, 5)
	const fissures = abs(noise(x * 8 + z * 9 + 3, z * 4 - 8))
	let height = 0.06 + 0.116 * flank + slope * (0.215 + 0.112 * flank) + jagged - 0.09 * fissures
	height -= 0.085 * exp(-21 * (z - 0.23 - 0.22 * sin(x * 4)) ** 2)
	for (const station of snowPads) height = pad(x, z, height, station)
	return min(0.53, max(0.023, height))
}

export const sandPads = [
	[-0.59, -0.15, 0.101, 0.141, 0.085],
	[0, 0.21, 0.074, 0.158, 0.083],
	[0.507, -0.153, 0.085, 0.19, 0.124],
	[0.26, -0.475, 0.118, 0.093, 0.082],
	[0.69, -0.468, 0.105, 0.092, 0.076],
	[0.845, 0.147, 0.085, 0.086, 0.094],
] as const

function red(x: number, z: number) {
	const wind = z * 0.77 - x * 0.62 + 0.078 * noise(x * 4 + 30, z * 3)
	const dunes = (0.5 + 0.5 * sin(wind * 16)) ** 2.1
	const shelf = exp(-7 * (z + 0.62 + x * 0.2) ** 2)
	const apron = exp(-5.4 * (x - 0.25) ** 2 - 4.8 * (z - 0.02) ** 2)
	const ripples = 0.01 * sin(wind * 58 + 2 * noise(x * 3, z * 2))
	let height = 0.05 + shelf * 0.12 + (1 - 0.75 * apron) * (0.11 * dunes + ripples)
	height += ridges(x * 0.8 - 13, z * 0.8 + 7, 0.107, 3) - 0.02 * apron
	for (const station of sandPads) height = pad(x, z, height, station)
	return min(0.34, max(0.026, height))
}

export const landforms: Record<Site, (x: number, z: number) => number> = { coast, snow, red }
