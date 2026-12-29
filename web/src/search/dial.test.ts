import { describe, expect, it } from 'vitest'
import { bearings, blades, closest, delta, direction, point } from './dial'
import { route } from '../core/navigation.svelte'
import { locationOf, recordVisit, stations, type Station } from './stations'

describe('workspace dial', () => {
	it('maps each label in the drawing to the same station by pointer and keyboard', () => {
		expect(blades).toHaveLength(stations.length)
		expect(new Set(stations.map(([name]) => name))).toHaveLength(stations.length)
		for (const [index, section] of stations.entries()) {
			const [x, y] = point(310, bearings[index])
			expect(closest(direction(x, y))).toBe(index)
			expect(closest(720 + bearings[index] + 16)).toBe(index)
			expect(closest(-720 + bearings[index] - 16)).toBe(index)
			expect(blades[index].style).not.toMatch(/NaN|Infinity/)
			expect(locationOf(route(new URL(section[1], 'https://example.test')).name)).toBe(section[0])
		}
	})
	it('crosses north by the nearest angular distance even after many turns', () => {
		expect(delta(330, 30)).toBe(60)
		expect(delta(30, 330)).toBe(-60)
		expect(delta(330 + 360 * 99, -330)).toBe(60)
		expect(delta(350 - 360 * 8, 350)).toBe(0)
		expect(closest(-1)).toBe(7)
		expect(closest(1)).toBe(0)
		for (let angle = -720; angle <= 720; angle++)
			expect(Math.abs(delta(angle, bearings[closest(angle)]))).toBeLessThanOrEqual(30)
	})
	it('maps nested and linked pages without preserving resource locations', () => {
		for (const [path, name] of [
			['/projects/2/settings/background', 'projects'],
			['/projects/2/versions', 'projects'],
			['/projects/1/5?task=4', 'projects'],
			['/projects/history', 'projects'],
			['/tasks/by/upcoming', 'calendar'],
			['/user/settings/ai?tab=transcription', 'ai'],
			['/user/settings/storage', 'drive'],
			['/notes/42', 'notes'],
			['/compass/entries/8', 'compass'],
			['/ai?chat=private', 'ai'],
			['/admin', undefined],
			['/user/settings/sessions', undefined],
			['/unknown', undefined],
		] as const) {
			expect(locationOf(route(new URL(path, 'https://example.test')).name), path).toBe(name)
		}
	})
	it('limits recents, preserves order on unrelated views and clears disabled history', () => {
		let visits: Station[] = []
		for (const [id] of stations) visits = recordVisit(visits, id, true)
		expect(visits).toEqual(['automations', 'drive', 'ai', 'compass', 'notes'])
		expect(recordVisit(visits, 'automations', true)).toBe(visits)
		expect(recordVisit(visits, undefined, true)).toBe(visits)
		expect(recordVisit(visits, 'notes', true)).toEqual(['notes', 'automations', 'drive', 'ai', 'compass'])
		expect(recordVisit(visits, 'notes', false)).toEqual([])
	})
})
