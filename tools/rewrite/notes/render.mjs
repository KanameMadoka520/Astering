// Run from web/, using a local trusted checkout of YHMX and its locked packages.
// Nothing from that checkout is included in the running editor or fetched by a user.
import { chromium } from '@playwright/test'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

assert.ok(process.env.YHMX_DIR)
const root = resolve(process.env.YHMX_DIR)
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
assert.equal(git('rev-parse', 'HEAD'), 'bf356537acc4a16eaa1f3c57a5946316db4f0755')
assert.equal(
	git('status', '--porcelain', '--', 'src', 'site.config.json', 'package-lock.json', 'package.json'),
	'',
)
const require = createRequire(resolve(root, 'package.json'))
const esbuild = require('esbuild')
assert.equal(esbuild.version, '0.28.2')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const lights = readFileSync(resolve(root, 'src/models/light-tent.bake'))
assert.equal(digest(lights), '41d22862c1c71ad3ee544e9c0cb57b661bfeb6f7c5f2e66ab4b2d3475f9158c9')
const source = {
	'models/recorder.js': '14a819302cf8a6d06e1b6493f6f596cf7fced3511d1a523e4a04c68cc3d85ae7',
	'models/paper-web.js': '56919cae9e16ce264d18568ef89326e6c24e1ca5f617ab49241854ae1de1a820',
	'recorder-render.js': '4b7021a88500756d337ce91ff59b093baa80db557fb8eb818fb46bdc2a5b1e39',
	'solids.js': '2a0a7bee4bc6fb998abd473c2d74a814ffbd21733871e8e836e5c421160720bf',
	'worklight.js': 'b061c16c82b74cf514439946ccf39a89a768cc2d7d6cfdbb8e03034de388ed4c',
}
for (const [file, hash] of Object.entries(source))
	assert.equal(digest(readFileSync(resolve(root, 'src', file))), hash)
const small = process.env.MOBILE === '1'
const { outputFiles } = await esbuild.build({
	absWorkingDir: root,
	stdin: {
		resolveDir: root,
		contents: `
import {createRecorder} from './src/recorder-render.js'
import lights from './src/models/light-tent.bake'
const canvas=document.createElement('canvas')
window.artwork=new Promise((resolve,reject)=>{
  const device=createRecorder(canvas, message=>{
    if(message==='lost')reject(Error('Lost WebGL context'))
    if(message==='ready'){
      resolve(canvas.toDataURL('image/webp',${small ? 0.86 : 0.91}))
      device.activate(false)
    }
  },lights)
  device.resize(${small ? '100,83,2.1' : '720,595,1.5'})
  device.setState({reduced:true})
  device.show(1)
  device.activate(true)
})`,
	},
	platform: 'browser',
	format: 'iife',
	bundle: true,
	write: false,
	loader: { '.bake': 'binary' },
	plugins: [
		{
			name: 'astering-inscription',
			setup(build) {
				build.onLoad({ filter: /site\.config\.json$/ }, () => ({
					contents: '{"name":"ASTERING"}',
					loader: 'json',
				}))
				build.onLoad({ filter: /models\/paper-web\.js$/ }, ({ path }) => ({
					contents: readFileSync(path, 'utf8')
						.replace('1000 72px Arial', '1000 64px Arial')
						.replace('siteConfig.name,43,2)', 'siteConfig.name,43,2,320)')
						.replace('i<12;i++)ctx.fillRect(309+12.55*i', 'i<6;i++)ctx.fillRect(387+12.55*i')
						.replace('stations[site].en,43,203', "'FIELD NOTES',43,203"),
				}))
				build.onLoad({ filter: /models\/recorder\.js$/ }, ({ path }) => ({
					contents: readFileSync(path, 'utf8')
						.replace("'LINE',32,221", "'LOG',32,221")
						.replace(
							/const path=t=>132[\s\S]+?(?=c\.fillStyle='#121a22a1')/,
							"c.font='900 134px monospace';c.fillText('NOTES',345,142);",
						),
				}))
			},
		},
	],
})
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
try {
	const page = await browser.newPage()
	const requests = []
	await page.route('**/*', (route) => {
		requests.push('unexpected')
		return route.abort()
	})
	page.on('pageerror', (e) => console.error(e.message))
	await page.addScriptTag({ content: outputFiles[0].text })
	const url = await page.evaluate(() =>
		Promise.race([
			window.artwork,
			new Promise((_, reject) => setTimeout(() => reject(Error('Render timeout')), 45000)),
		]),
	)
	assert.equal(requests.length, 0)
	assert.match(url, /^data:image\/webp;base64,/)
	const bytes = Buffer.from(url.split(',')[1], 'base64')
	assert.ok(bytes.length < (small ? 18 : 180) * 1024)
	writeFileSync(
		process.env.OUTPUT ?? (small ? 'src/notes/field-recorder-sm.webp' : 'src/notes/field-recorder.webp'),
		bytes,
	)
	console.log({ browser: browser.version(), bytes: bytes.length, sha256: digest(bytes) })
} finally {
	await browser.close()
}
