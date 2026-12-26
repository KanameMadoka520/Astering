/** Run from web/ after pnpm build. Static imports of each entry once,
 * gzip level 6 per file. Does not represent browser transfer totals. */
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
const manifest = JSON.parse(readFileSync('dist/.vite/manifest.json'))
const sources = [
	'index.html',
	'src/workspace/Project.svelte',
	'src/views/Views.svelte',
	'src/calendar/Calendar.svelte',
	'src/notes/Notes.svelte',
	'src/conversations/Conversations.svelte',
]
for (const route of sources) {
	assert.ok(manifest[route], 'Missing production entry ' + route)
	const seen = new Set()
	function cost(id) {
		if (seen.has(id)) return 0
		seen.add(id)
		const node = manifest[id]
		const js = node.file.endsWith('.js')
			? gzipSync(readFileSync('dist/' + node.file), { level: 6 }).byteLength
			: 0
		return js + (node.imports ?? []).reduce((sum, imported) => sum + cost(imported), 0)
	}
	let bytes = cost('index.html') + cost(route)
	console.log(
		route.padEnd(40),
		String(bytes).padStart(7),
		'B',
		(bytes / 1024).toFixed(1),
		'KiB gzip',
		seen.size,
		'chunks',
	)
	if (route === 'index.html' || route === 'src/workspace/Project.svelte')
		assert.ok(bytes <= 250 * 1024, 'Initial bundle exceeded 250 KiB')
}
