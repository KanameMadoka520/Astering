// MIT. Unmodified geometry source and provenance in docs/rewrite/TERRAIN.md.
type Point = [number, number, number]
export const metal: 2, dark: 3, yellow: 4, white: 5, glass: 6
export class Miniature {
	constructor(place: (x: number, y: number, z: number) => Point, vertices?: number[], indices?: number[])
	vertices: number[]
	indices: number[]
	face(ink: number, ...points: Point[]): void
	solid(bottom: Point[], top: Point[], ink: number, side?: number): void
	beam(a: Point, b: Point, width: number, ink: number): void
	block(x: number, y: number, z: number, w: number, h: number, d: number, ink?: number, side?: number): void
	round(x: number, y: number, z: number, r: number, h: number, ink: number, top?: number, n?: number): void
}
export function observatoryMini(model: Miniature): void
export function dishMini(
	model: Miniature,
	x: number,
	y: number,
	z: number,
	k: number,
	detail?: boolean,
	braced?: boolean,
): void
export function pierMini(model: Miniature, x: number, z: number, top: number, bottom: number, r: number): void
export function spireMini(model: Miniature, x: number, y: number, z: number, k: number, full?: boolean): void
