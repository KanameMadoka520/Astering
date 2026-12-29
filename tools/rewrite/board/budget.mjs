/** Run from web/ after pnpm build. Static imports of each entry once,
 * gzip level 6 per file. Does not represent browser transfer totals. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
const root = process.argv[2] ?? 'dist'
const manifest = JSON.parse(readFileSync(join(root, '.vite/manifest.json')))
const board = manifest['src/board/Board.svelte'] ? 'src/board/Board.svelte' : 'src/workspace/Project.svelte'
// These routes are usable without an on-demand editor, a printable export,
// microphone capture, the 3D atlas or a file preview. Count the application
// shell with every entry and the shared imports exactly once.
const routes = [
	'shell/Login',
	'workspace/Dashboard',
	'workspace/Library',
	'workspace/ProjectEntry',
	'calendar/Upcoming',
	'compass/Compass',
	'drive/Drive',
	'filters/Filters',
	'history/History',
	'settings/Settings',
	'conversations/Settings',
	'automations/Automations',
	'labels/Labels',
	'sharing/Teams',
	'management/Management',
	'notifications/Inbox',
	'showcase/Public',
	'speech/Panel',
	'storage/Storage',
	'versions/Versions',
]
const sources = [
	'index.html',
	board,
	'src/views/Views.svelte',
	'src/calendar/Calendar.svelte',
	'src/notes/Notes.svelte',
	'src/conversations/Conversations.svelte',
	...routes.map((path) => `src/${path}.svelte`),
]
for (const route of sources) {
	assert.ok(manifest[route], 'Missing production entry ' + route)
	const seen = new Set()
	function cost(id) {
		if (seen.has(id)) return 0
		seen.add(id)
		const node = manifest[id]
		const js = node.file.endsWith('.js')
			? gzipSync(readFileSync(join(root, node.file)), { level: 6 }).byteLength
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
	assert.ok(bytes <= 250 * 1024, `Initial bundle for ${route} exceeded 250 KiB`)
}
