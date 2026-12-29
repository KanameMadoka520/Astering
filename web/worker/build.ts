import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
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
export function viewSourceId(sourceRoot: string, moduleId: string | null) {
	if (!moduleId || !isAbsolute(moduleId)) return
	return relative(sourceRoot, moduleId)
		.replaceAll('\\', '/')
		.match(/^([\w/-]+)\.svelte$/)?.[1]
}

export function application(version: string): Plugin {
	let sourceRoot: string
	return {
		name: 'astering-installation',
		apply: 'build',
		enforce: 'post',
		configResolved({ root }) {
			sourceRoot = resolve(root, 'src')
		},
		transformIndexHtml(_, context) {
			// Whitelist only component entries emitted in this build. This small
			// registry stays in the document and does not add a network lookup.
			const entries: string[] = []
			const components = new Set<string>()
			const files: string[] = []
			for (const row of Object.values(context.bundle ?? {})) {
				if (!/^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(row.fileName)) continue
				const name = row.fileName.slice(7)
				files.push(name)
				if (row.type !== 'chunk' || !row.isDynamicEntry) continue
				const id = viewSourceId(sourceRoot, row.facadeModuleId)
				if (id && /^[\w-]+-[\w-]{8}\.js$/.test(name)) {
					entries.push(id + '=' + name)
					components.add(name)
				}
			}
			entries.sort()
			if (!entries.length) this.error('Missing Svelte entry manifest')
			return [
				{ tag: 'meta', attrs: { name: 'astering:views', content: entries.join(' ') }, injectTo: 'head' },
				{
					tag: 'meta',
					attrs: {
						name: 'astering:view-assets',
						content: files
							.filter((name) => !components.has(name))
							.sort()
							.join(' '),
					},
					injectTo: 'head',
				},
			]
		},
		writeBundle(output, bundle) {
			// Vite may still prepend dependency maps after generateBundle.
			// Read the actual delivered bytes, including those final edits.
			if (!output.dir) this.error('Missing Vite output directory')
			// Precompute only public, content-addressed scripts and styles. The
			// worker and Vite clients still see a single URL per logical file.
			for (const name of Object.keys(bundle)) {
				if (!/^assets\/[a-zA-Z0-9_][\w.-]*-[\w-]{8}\.(css|js)$/.test(name)) continue
				const path = resolve(output.dir, name)
				const bytes = readFileSync(path)
				if (bytes.length < 1536) continue
				const brotli = brotliCompressSync(bytes, {
					params: {
						[constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
						[constants.BROTLI_PARAM_QUALITY]: 8,
					},
				})
				const gzip = gzipSync(bytes, { level: 9 })
				if (Math.max(brotli.length, gzip.length) >= bytes.length) continue
				writeFileSync(path + '.br', brotli)
				writeFileSync(path + '.gz', gzip)
			}
		},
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
