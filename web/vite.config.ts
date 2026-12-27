import { application } from './worker/build.ts'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { fileURLToPath } from 'node:url'
import metadata from './package.json' with { type: 'json' }

const sdk = fileURLToPath(new URL('../frontend/src/client/generated', import.meta.url))
const api = 'http://127.0.0.1:13457'
export default defineConfig({
	plugins: [
		svelte(),
		application(metadata.version),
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
		fs: { allow: [searchForWorkspaceRoot(process.cwd()), sdk] },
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
