import { sandPads, snowPads } from './landforms'
import {
	Miniature,
	dark,
	dishMini,
	glass,
	metal,
	observatoryMini,
	spireMini,
	white,
	yellow,
} from './miniature.js'

type Ground = (x: number, z: number) => number
type Point = readonly [x: number, z: number]

function route(d: Miniature, ground: Ground, path: readonly Point[], halfWidth: number, material: number) {
	for (let i = 1; i < path.length; i++) {
		const [ax, az] = path[i - 1]
		const [bx, bz] = path[i]
		const dx = bx - ax
		const dz = bz - az
		const length = Math.hypot(dx, dz)
		const nx = (halfWidth * dz) / length
		const nz = (-halfWidth * dx) / length
		const divisions = Math.ceil(length / 0.008)
		const edge = (step: number, side: number): [number, number, number] => {
			const x = ax + (step * dx) / divisions + side * nx
			const z = az + (step * dz) / divisions + side * nz
			return [x, ground(x, z) + 0.009, z]
		}
		for (let j = 0; j < divisions; j++)
			d.face(material, edge(j, -1), edge(j, 1), edge(j + 1, 1), edge(j + 1, -1))
	}
}

export function coastLandmarks(d: Miniature) {
	// West terminal mezzanine, exterior glazing and stepped loading apron.
	d.block(-0.57, 0.202, -0.18, 0.278, 0.022, 0.153, white, metal)
	d.block(-0.57, 0.223, -0.193, 0.235, 0.066, 0.093, white, dark)
	d.block(-0.57, 0.243, -0.145, 0.204, 0.032, 0.006, glass)
	d.block(-0.57, 0.285, -0.181, 0.258, 0.012, 0.133, white, metal)
	d.block(-0.57, 0.249, -0.114, 0.258, 0.01, 0.028, white, yellow)
	for (const x of [-0.637, -0.571, -0.505]) {
		d.block(x, 0.297, -0.187, 0.037, 0.009, 0.064, metal, dark)
		d.block(x, 0.306, -0.187, 0.031, 0.004, 0.054, glass, metal)
	}
	for (let i = 0; i < 6; i++) d.block(-0.674 + 0.041 * i, 0.224, -0.113, 0.008, 0.034, 0.008, metal, white)
	for (let i = 0; i < 3; i++)
		d.block(-0.47, 0.202 + i * 0.005, -0.105 - i * 0.006, 0.075, 0.01, 0.02, white, metal)

	// Service tower, maintenance landing and steel lantern over the headland.
	d.round(0.58, 0.148, -0.216, 0.085, 0.019, white, 0.07, 12)
	d.round(0.58, 0.167, -0.216, 0.048, 0.123, metal, 0.039, 10)
	d.round(0.58, 0.176, -0.216, 0.053, 0.02, white, 0.051, 10)
	d.round(0.58, 0.27, -0.216, 0.049, 0.016, yellow, 0.049, 12)
	d.round(0.58, 0.286, -0.216, 0.052, 0.01, dark, 0.045, 12)
	d.round(0.58, 0.297, -0.216, 0.035, 0.025, glass, 0.035, 12)
	d.round(0.58, 0.322, -0.216, 0.045, 0.021, white, 0.013, 12)
	d.round(0.58, 0.342, -0.216, 0.004, 0.031, metal, 0.003, 8)
	for (const x of [0.549, 0.611]) {
		d.beam([x, 0.199, -0.178], [x, 0.28, -0.178], 0.004, metal)
		for (let rung = 0; rung < 6; rung++) {
			const y = 0.204 + 0.013 * rung
			d.beam([x, y, -0.177], [x + 0.013, y, -0.174], 0.002, yellow)
		}
	}
	d.block(0.69, 0.15, -0.227, 0.08, 0.04, 0.078, white, metal)
	d.block(0.69, 0.192, -0.227, 0.091, 0.008, 0.087, white, dark)
}

export function snowLandmarks(d: Miniature, ground: Ground, fine: boolean) {
	const [[lx, lz, ly], [cx, cz, cy], [rx, rz, ry]] = snowPads
	d.block(lx, ly, lz, 0.246, 0.02, 0.137, white, metal)
	d.block(lx - 0.04, ly + 0.02, lz, 0.14, 0.048, 0.081, white, metal)
	d.block(lx - 0.04, ly + 0.044, lz + 0.042, 0.114, 0.017, 0.006, glass)
	d.block(lx - 0.04, ly + 0.068, lz, 0.151, 0.009, 0.094, white, dark)
	spireMini(d, lx + 0.061, ly + 0.02, lz, 0.0092, fine)

	d.block(cx, cy, cz, 0.256, 0.031, 0.128, white, metal)
	d.block(cx - 0.05, cy + 0.031, cz, 0.135, 0.057, 0.081, white, dark)
	d.block(cx - 0.05, cy + 0.076, cz, 0.152, 0.012, 0.106, white, metal)
	d.block(cx - 0.05, cy + 0.045, cz + 0.042, 0.09, 0.018, 0.008, glass)
	d.block(cx + 0.074, cy + 0.03, cz - 0.014, 0.056, 0.029, 0.048, yellow, metal)

	d.block(rx, ry - 0.014, rz, 0.399, 0.025, 0.157, metal)
	d.block(rx, ry + 0.009, rz, 0.416, 0.015, 0.187, white, metal)
	observatoryMini(
		new Miniature(
			(x, y, z) => [rx + (x + 0.95) * 0.048, ry + 0.044 + y * 0.048, rz + (z + 0.46) * 0.048],
			d.vertices,
			d.indices,
		),
	)
	for (const x of [rx - 0.143, rx - 0.058, rx + 0.028, rx + 0.115]) {
		d.block(x, ry - 0.04, rz + 0.064, 0.017, 0.065, 0.018, metal, dark)
		d.block(x, ry + 0.023, rz + 0.093, 0.006, 0.03, 0.009, metal)
	}
	d.beam([rx - 0.188, ry + 0.051, rz + 0.093], [rx + 0.151, ry + 0.051, rz + 0.093], 0.005, metal)
	route(
		d,
		ground,
		[
			[lx, -0.061],
			[-0.46, 0.01],
			[-0.33, 0.169],
			[-0.16, 0.23],
			[cx, cz - 0.03],
			[0.28, 0.18],
			[0.38, 0.04],
			[rx, rz + 0.077],
		],
		0.011,
		metal,
	)
}

export function sandLandmarks(d: Miniature, ground: Ground, fine: boolean) {
	const [[lx, lz, ly], [cx, cz, cy], ...array] = sandPads
	d.block(lx, ly, lz, 0.251, 0.017, 0.135, metal, dark)
	d.block(lx - 0.034, ly + 0.017, lz, 0.16, 0.05, 0.089, white, metal)
	d.block(lx - 0.034, ly + 0.066, lz, 0.178, 0.01, 0.106, metal, dark)
	for (const x of [lx - 0.08, lx - 0.018, lx + 0.045]) {
		d.block(x, ly + 0.029, lz + 0.046, 0.026, 0.025, 0.009, glass, dark)
		d.block(x, ly + 0.025, lz + 0.05, 0.027, 0.005, 0.01, yellow, metal)
	}

	d.block(cx, cy, cz, 0.257, 0.016, 0.135, metal, dark)
	for (const x of [-0.073, 0, 0.073]) {
		d.block(x, cy + 0.016, cz, 0.059, 0.045, 0.098, metal, dark)
		d.beam([x - 0.022, cy + 0.061, cz + 0.037], [x + 0.023, cy + 0.084, cz - 0.036], 0.013, white)
		d.block(x, cy + 0.035, cz + 0.05, 0.031, 0.011, 0.008, yellow, metal)
	}
	const backbone: Point = [0.24, 0.097]
	route(d, ground, [[lx + 0.1, lz], [-0.27, 0.035], [cx, cz - 0.062], backbone], 0.008, metal)
	for (const [i, [x, z, y]] of array.entries()) {
		const size = [0.044, 0.021, 0.024, 0.021][i]
		d.block(x, y, z, 4.7 * size, 0.012, 4.5 * size, white, metal)
		d.block(x - 1.6 * size, y + 0.012, z + 1.5 * size, 0.91 * size, 0.012, 0.86 * size, yellow, dark)
		dishMini(d, x, y + 0.012, z, size, i < 2, fine && i === 0)
		route(d, ground, [backbone, [x - 0.065, 0.066], [x, z]], 0.0045, metal)
	}
}
