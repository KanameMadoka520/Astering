import { describe, it, expect } from 'vitest'
import { buildModel } from './geometry'
import { landforms } from './landforms'
import { stations } from './stops'
import { qualityLevel, pixels, slowFrames } from './schedule'
import { steps, surveySites } from './sites'

describe('Project map', () => {
	it('excludes virtual and archived projects without mutating the cache', () => {
		const stored = [
			{ id: 7 },
			{ id: 6, updated: '2026-01-03' },
			{ id: 1, is_archived: true },
			{ id: 6 },
			{ id: 2, is_favorite: true },
			{ id: 5, is_favorite: true, updated: '2026-03-01' },
			{ id: -1, is_favorite: true },
		]
		expect(stations(stored).map((p) => p.id)).toEqual([5, 2, 6])
		expect(stored[0].id).toBe(7)
		expect(stations([])).toEqual([])
	})
	it('retains a linked project without promoting hidden, archived or virtual projects', () => {
		const stored = [
			{ id: 8, updated: '2026-03-01' },
			{ id: 2, is_favorite: true },
			{ id: 4, is_favorite: true },
			{ id: 3, is_favorite: true },
			{ id: 1, is_archived: true },
			{ id: -1 },
		]
		const ids = (id: number | null) => stations(stored, id).map((p) => p.id)
		expect(ids(8)).toEqual([2, 4, 8])
		for (const id of [null, 4, 1, -1, 0, 100]) expect(ids(id)).toEqual([2, 4, 3])
		expect(stations(stored.slice(1), 8).map((p) => p.id)).toEqual([2, 4, 3])
		expect(stored.map((p) => p.id)).toEqual([8, 2, 4, 3, 1, -1])
	})
	it('keeps auto static on constrained devices, honours explicit quality and caps pixel cost', () => {
		expect(qualityLevel('auto', 380, { connection: { saveData: true } }, false)).toBe('static')
		expect(qualityLevel('auto', 1200, {}, true)).toBe('static')
		expect(qualityLevel('auto', 380, {}, false)).toBe('eco')
		expect(qualityLevel('auto', 1000, { hardwareConcurrency: 2 }, false)).toBe('static')
		expect(qualityLevel('fine', 1200, { deviceMemory: 2 }, false)).toBe('fine')
		expect(pixels('fine', 430, 220, 4)).toBeLessThan(1.25)
		expect(pixels('standard', 4000, 1600, 2) ** 2 * 4000 * 1600).toBeLessThanOrEqual(820000)
	})
	it('requires sustained slow rendering before lowering the pixel budget', () => {
		const slow = slowFrames(26, 4)
		for (const gap of [35, 29, 48, 16, 29, 34, 39, 16.67, 29, 39, 35]) expect(slow(gap)).toBe(false)
		expect(slow(152)).toBe(true)
		expect(slow(34)).toBe(false)
		expect(slow(16)).toBe(false)
		expect(slow(248)).toBe(false)
		expect(slow(179)).toBe(true)
	})
	it.each(['coast', 'red', 'snow'] as const)('builds valid geometry and shadows for %s', (site) => {
		const mesh = buildModel(site, 'eco')
		const count = mesh.vertices.length / 4
		const [width, height] = steps.eco
		const terrainVertices = (width + 1) * (height + 1)
		expect(mesh.vertices.every(Number.isFinite)).toBe(true)
		expect(count).toBeLessThan(terrainVertices + 15_000)
		expect(mesh.normals.length).toBe(count * 3)
		expect(mesh.indices.every((n) => n < count)).toBe(true)
		expect(mesh.shadow.some((n) => n > 80)).toBe(true)
		expect(mesh.shadow.length).toBe(mesh.extent ** 2)
		for (const [x, y, z] of surveySites[site].stations) {
			expect(y).toBeGreaterThan(landforms[site](x, z))
			let aligned = false
			for (let i = terrainVertices * 4; i < mesh.vertices.length && !aligned; i += 4) {
				aligned =
					Math.abs(mesh.vertices[i] - x) < 0.1 &&
					Math.abs(mesh.vertices[i + 1] - y) < 0.055 &&
					Math.abs(mesh.vertices[i + 2] - z) < 0.102
			}
			expect(aligned).toBe(true)
		}
	})
	it('keeps the tidal channel, alpine ridge and dry dune field distinct', () => {
		expect(landforms.coast(0, 0.4)).toBe(0)
		expect(landforms.snow(0, 0.4)).toBeGreaterThan(0.02)
		expect(landforms.red(0, 0.4)).toBeGreaterThan(0.02)
		expect(landforms.snow(0, -0.5)).toBeGreaterThan(landforms.red(0, -0.5) + 0.12)
		expect(surveySites.snow.sun[0]).toBeGreaterThan(0)
		expect(surveySites.coast.sun[0]).toBeLessThan(0)
		expect(surveySites.red.sun[2]).toBeGreaterThan(0)
	})
})
