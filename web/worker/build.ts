import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { transformWithOxc, type Plugin } from 'vite'

const icons = [
	['android-chrome-192x192', '192x192', 'any'],
	['android-chrome-512x512', '512x512', 'any'],
	['icon-maskable', '1024x1024', 'maskable'],
]
const manifest = {
	name: 'Astering',
	short_name: 'Astering',
	id: '/',
	scope: '/',
	start_url: '/',
	display: 'standalone',
	theme_color: '#f5f5f3',
	background_color: '#f5f5f3',
	icons: icons.map(([name, sizes, purpose]) => ({
		src: '/images/icons/' + name + '.png',
		sizes,
		purpose,
		type: 'image/png',
	})),
	shortcuts: [
		['Overview', '/'],
		['Projects', '/projects'],
		['Next 7 days', '/tasks/by/upcoming?from=now&to=now%2B7d'],
		['Next 30 days', '/tasks/by/upcoming?from=now&to=now%2B30d'],
		['Teams', '/teams'],
	].map(([name, url]) => ({ name, url })),
}
export function application(version: string): Plugin {
	return {
		name: 'astering-installation',
		apply: 'build',
		enforce: 'post',
		async generateBundle(_, bundle) {
			const files = Object.keys(bundle)
				.filter((file) => file.startsWith('assets/') && !file.endsWith('.map'))
				.sort()
			if (!files.some((f) => f.endsWith('.js'))) this.error('Missing application assets')
			const file = new URL('./sw.ts', import.meta.url)
			const source = readFileSync(file, 'utf8')
			const id = createHash('sha256')
				.update(version)
				.update(source)
				.update(JSON.stringify(files))
				.digest('hex')
				.slice(0, 20)
			const raw = await transformWithOxc(source, file.pathname, { lang: 'ts', target: 'es2022' })
			const script = raw.code.replace('__BUILD__', () => JSON.stringify({ version, id, files }))
			if (raw.code === script || /\b__BUILD__\b|\b(?:import|export)\s/.test(script))
				this.error('Invalid worker output')
			this.emitFile({ type: 'asset', fileName: 'sw.js', source: script })
			this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: JSON.stringify(manifest) })
			const resources = [
				...icons.map((i) => i[0]),
				'apple-touch-icon',
				'apple-touch-icon-180x180',
				'badge-monochrome',
				'favicon-32x32',
				'favicon-16x16',
				'favicon-tracking-32x32',
			]
			for (const fileName of [
				'favicon.ico',
				'images/brand/logo-mono.svg',
				...resources.map((n) => 'images/icons/' + n + '.png'),
			]) {
				this.emitFile({
					type: 'asset',
					fileName,
					source: readFileSync(new URL('../../frontend/public/' + fileName, import.meta.url)),
				})
			}
		},
	}
}
