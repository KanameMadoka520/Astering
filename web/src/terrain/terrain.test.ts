import { describe, it, expect } from 'vitest'
import { buildModel } from './geometry'
import { stations } from './stops'
import { qualityLevel, pixels, slowFrames } from './schedule'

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
		expect(mesh.vertices.every(Number.isFinite)).toBe(true)
		expect(mesh.normals.length).toBe(count * 3)
		expect(mesh.indices.every((n) => n < count)).toBe(true)
		expect(mesh.shadow.some((n) => n > 80)).toBe(true)
		expect(mesh.shadow.length).toBe(mesh.extent ** 2)
	})
})
