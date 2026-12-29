/** Optional diagnostic run for the shared warm-navigation fixture. Only the
 * per-page and per-source aggregates leave the process. Hidden maps are read
 * by Node from the lab, never loaded in the page or copied into a release. */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { join } from 'node:path'

function attribution(nodes, maps, base) {
	const sources = new Map(),
		parents = new Map(),
		engine = new Map()
	for (const { id, children, callFrame } of nodes) {
		for (const child of children ?? []) parents.set(child, id)
		const { url, lineNumber, columnNumber, functionName } = callFrame
		if (functionName === '(idle)') engine.set(id, 'Idle')
		if (functionName === '(garbage collector)') engine.set(id, 'GC')
		if (!url.startsWith(base + '/assets/')) continue
		const path =
			maps.get(url.slice(base.length + 8))?.findEntry(lineNumber, columnNumber).originalSource ?? ''
		const module = /(?:^|\/)src\/([\w./-]+\.(?:svelte|ts))$/.exec(path)
		if (path.includes('/node_modules/')) engine.set(id, 'Dependencies')
		else if (module) sources.set(id, module[1])
	}
	assert.ok(sources.size > 0, 'No application locations matched the supplied maps')
	const cache = new Map()
	return (id) => {
		if (cache.has(id)) return cache.get(id)
		let source = engine.get(id)
		if (source !== 'Idle' && source !== 'GC') {
			let caller = id
			while (caller !== undefined && !sources.has(caller)) caller = parents.get(caller)
			if (caller !== undefined) source = sources.get(caller)
		}
		cache.set(id, source ?? 'Browser')
		return cache.get(id)
	}
}

export async function startProfile(cdp, base, dir) {
	const maps = new Map()
	for (const name of readdirSync(dir)) {
		if (!/^[\w.-]+-[\w-]{8}\.js\.map$/.test(name)) continue
		const payload = JSON.parse(readFileSync(join(dir, name), 'utf8'))
		maps.set(name.slice(0, -4), new SourceMap({ ...payload, sourcesContent: [] }))
	}
	await cdp.send('Performance.enable')
	await cdp.send('Profiler.enable')
	await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
	const metrics = async () =>
		Object.fromEntries(
			(await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]),
		)
	const before = await metrics()
	await cdp.send('Profiler.start')
	return async (rows) => {
		const { profile } = await cdp.send('Profiler.stop')
		const after = await metrics()
		await cdp.send('Profiler.disable')
		await cdp.send('Performance.disable')
		const source = attribution(profile.nodes, maps, base)
		let at = profile.startTime / 1000 - before.NavigationStart * 1000
		const counts = new Map()
		let index = 0,
			matched = 0
		for (const [i, sample] of profile.samples.entries()) {
			const begin = at
			at += profile.timeDeltas[i] / 1000
			while (index < rows.length && begin >= rows[index].at + rows[index].ms) index++
			if (index >= rows.length) break
			const row = rows[index]
			const ms = Math.min(at, row.at + row.ms) - Math.max(begin, row.at)
			if (ms <= 0) continue
			matched += ms
			const name = source(sample)
			if (!counts.has(row.path)) counts.set(row.path, new Map())
			const group = counts.get(row.path)
			group.set(name, (group.get(name) ?? 0) + ms)
		}
		assert.ok(matched > rows.reduce((sum, row) => sum + row.ms, 0) * 0.9)
		const mean = (v, n) => Math.round((v * 10) / n) / 10
		const wholeLoop = Object.fromEntries(
			[
				'LayoutDuration',
				'RecalcStyleDuration',
				'ScriptDuration',
				'TaskDuration',
				'LayoutCount',
				'RecalcStyleCount',
			].map((k) => [k, mean((after[k] - before[k]) * (k.endsWith('Duration') ? 1000 : 1), rows.length)]),
		)
		const paths = Object.fromEntries(
			[...counts].map(([path, total]) => {
				const n = rows.filter((row) => row.path === path).length
				return [
					path,
					Object.fromEntries([...total].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, mean(v, n)])),
				]
			}),
		)
		return { wholeLoop, paths }
	}
}
