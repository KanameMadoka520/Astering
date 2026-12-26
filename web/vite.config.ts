import { defineConfig, searchForWorkspaceRoot } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { fileURLToPath } from 'node:url'

const sdk = fileURLToPath(new URL('../frontend/src/client/generated', import.meta.url))
const api = 'http://127.0.0.1:13457'
export default defineConfig({
	plugins: [svelte()],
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
	build: { target: 'es2022', manifest: true },
})
