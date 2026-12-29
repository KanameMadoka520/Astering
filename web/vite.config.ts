import { application } from './worker/build.ts'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { fileURLToPath } from 'node:url'
import metadata from './package.json' with { type: 'json' }

const sdk = fileURLToPath(new URL('../frontend/src/client/generated', import.meta.url))
const locales = fileURLToPath(new URL('../frontend/src/i18n/lang', import.meta.url))
const api = 'http://127.0.0.1:13457'
const creditsPath = process.env.ASTERING_CREDITS_MODULES
const credits = creditsPath ? collectCredits(creditsPath) : undefined

function collectCredits(destination: string) {
	if (!isAbsolute(destination)) throw new Error('ASTERING_CREDITS_MODULES must be an absolute sidecar path')
	const root = process.cwd()
	const chunks = new Map<string, { id: string; rendered: number }[]>()
	let outDir: string | undefined
	return (main: boolean): Plugin => ({
		name: 'astering-distribution-credits',
		apply: 'build',
		enforce: 'post',
		generateBundle(_, bundle) {
			for (const entry of Object.values(bundle)) {
				if (entry.type === 'asset') {
					const source = entry.fileName === 'sw.js'
						? 'worker/sw.ts'
						: /^assets\/livePcmCapture-[\w-]{8}\.js$/.test(entry.fileName)
							? 'src/notes/livePcmCapture.js'
							: undefined
					if (source) chunks.set(entry.fileName, [{ id: source, rendered: 1 }])
					continue
				}
				const modules = Object.entries(entry.modules).map(([id, info]) => {
					const path = id.replace(/^\0+/, '').split('?', 1)[0]
					return { id: isAbsolute(path) ? relative(root, path) : path, rendered: info.renderedLength }
				})
				chunks.set(entry.fileName, modules.sort((a, b) => a.id.localeCompare(b.id, 'en')))
			}
		},
		writeBundle(output) {
			if (main) outDir = output.dir
		},
		closeBundle() {
			if (!main || !outDir) return
			const directory = resolve(root, outDir)
			if (!relative(directory, destination).startsWith('..' + sep))
				throw new Error('Credits sidecar must sit outside the web output directory')
			const records = Object.fromEntries([...chunks.keys()].sort().map((name) => {
				const sha256 = createHash('sha256').update(readFileSync(resolve(directory, name))).digest('hex')
				return [name, { modules: chunks.get(name), sha256 }]
			}))
			writeFileSync(destination, JSON.stringify({ schema: 'astering.web-modules.1', chunks: records }) + '\n', {
				flag: 'wx',
				mode: 0o600,
			})
		},
	})
}

export default defineConfig({
	plugins: [
		svelte(),
		application(metadata.version),
		...(credits ? [credits(true)] : []),
		{
			name: 'astering-web-version',
			generateBundle() {
				this.emitFile({
					type: 'asset',
					fileName: 'web-version.json',
					source: JSON.stringify({ version: metadata.version }),
				})
			},
		},
	],
	worker: credits ? { plugins: () => [credits(false)] } : undefined,
	optimizeDeps: {
		include: [
			'three',
			'dompurify',
			'marked',
			'@tiptap/core',
			'@tiptap/extension-table',
			'@tiptap/extension-highlight',
			'@tiptap/extension-subscript',
			'@tiptap/extension-superscript',
			'@tiptap/starter-kit',
			'@tiptap/pm/state',
			'@tanstack/virtual-core',
		],
	},
	resolve: { alias: { '@sdk': sdk } },
	server: {
		host: '127.0.0.1',
		fs: { allow: [searchForWorkspaceRoot(process.cwd()), sdk, locales] },
		proxy: { '/api/': api },
	},
	build: {
		target: 'es2022',
		manifest: true,
		rolldownOptions: {
			output: {
				codeSplitting: {
					groups: [
						// Keep every symbol already needed by the initial screen in that
						// entry. Share only the other icons used by multiple lazy routes.
						{ name: 'primary', tags: ['$initial'], priority: 20 },
						{ name: 'symbols', test: /\/@lucide\/svelte\/dist\/icons\//, minShareCount: 2 },
					],
				},
			},
		},
	},
})
