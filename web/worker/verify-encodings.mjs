// Release build check on the final files, after all Vite plugins have run.
// Do not extract data from untrusted archives or execute generated code.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'

const assets = join(process.argv[2] ?? 'dist', 'assets')
const files = new Set(readdirSync(assets))
const read = (file) => readFileSync(join(assets, file))
let count = 0,
	plain = 0,
	gzip = 0,
	brotli = 0
for (const name of files) {
	if (!/\.(?:gz|br)$/.test(name)) continue
	const original = name.slice(0, -3)
	assert.match(original, /^[a-zA-Z0-9_][\w.-]*-[\w-]{8}\.(css|js)$/)
	assert.ok(files.has(original) && files.has(original + '.gz') && files.has(original + '.br'), name)
	if (!name.endsWith('.br')) continue
	const bytes = read(original)
	const br = read(name)
	const gz = read(original + '.gz')
	assert.ok(bytes.length >= 1536 && Math.max(gz.length, br.length) < bytes.length)
	const options = { maxOutputLength: bytes.length }
	assert.ok(gunzipSync(gz, options).equals(bytes), original)
	assert.ok(brotliDecompressSync(br, options).equals(bytes), original)
	count++
	plain += bytes.length
	gzip += gz.length
	brotli += br.length
}
assert.ok(count > 0, 'No production encodings')
for (const name of files) {
	if (/^index-[\w-]{8}\.js$/.test(name)) assert.ok(files.has(name + '.br'), 'Missing initial bundle encoding')
}
console.log('Verified encoded assets', { count, plain, gzip, brotli })
