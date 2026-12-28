/** A burst of lazy modules fails together. Use the actual built worker and a private origin. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium, firefox, webkit } from '@playwright/test'

const { A3_WEB: dir, BROWSER_PATH, ENGINE = 'chromium' } = process.env
const worker = readFileSync(join(dir, 'sw.js'))
const names = readdirSync(join(dir, 'assets')).filter((p) => /-[\w-]{8}\.js$/.test(p))
assert(names.length >= 76)
const site = createServer()
site.listen(0, '127.0.0.1')
await once(site, 'listening')
const host = 'http://127.0.0.1:' + site.address().port
const browser = await { chromium, firefox, webkit }[ENGINE].launch({ executablePath: BROWSER_PATH })
async function exercise(mode, count) {
	const urls = names.slice(0, count).map((p) => '/assets/' + p)
	const hits = Array(count).fill(0)
	let auth = 0
	let pages = 0
	const serve = (req, res) => {
		res.setHeader('Cache-Control', 'no-store')
		if (req.url === '/') {
			pages++
			res.setHeader('Content-Type', 'text/html')
			return res.end('<!doctype html><textarea></textarea>')
		}
		if (req.url === '/sw.js') {
			res.setHeader('Content-Type', 'text/javascript')
			return res.end(worker)
		}
		if (req.url === '/api/v2/user') {
			auth++
			res.statusCode = 503
			return res.end()
		}
		const index = urls.indexOf(req.url)
		if (index === -1) return res.writeHead(404).end()
		hits[index]++
		// Browser sockets must be released immediately to fan out the whole batch.
		if (hits[index] === 1 && mode === 'disconnect') return res.destroy()
		if (hits[index] === 1 || mode === 'outage') {
			res.statusCode = [502, 503, 504][index % 3]
			return res.end()
		}
		if (mode === 'gateway') {
			res.setHeader('Content-Type', 'text/html')
			return res.end('<!doctype html><title>Login</title>')
		}
		res.setHeader('Content-Type', 'application/javascript')
		res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
		res.end('export const index=' + index)
	}
	site.on('request', serve)
	const page = await browser.newPage()
	try {
		await page.goto(host)
		await page.evaluate(async () => {
			await navigator.serviceWorker.register('/sw.js')
			await navigator.serviceWorker.ready
		})
		await page.waitForFunction(() => !!navigator.serviceWorker.controller)
		await page.locator('textarea').fill('保留这段草稿')
		const result = await page.evaluate(async (paths) => {
			const results = await Promise.allSettled(paths.map((path) => import(path)))
			return results.map((r) => (r.status === 'fulfilled' ? r.value.index : -1))
		}, urls)
		const loaded = result.filter((n, i) => n === i).length
		const attempts = hits.reduce((a, b) => a + b, 0)
		console.log(mode, { loaded, count, attempts, pages })
		assert.equal(pages, 1)
		assert.equal(await page.locator('textarea').inputValue(), '保留这段草稿')
		assert(hits.every((n) => n > 0 && n <= 2))
		if (mode === 'resume' || mode === 'disconnect') {
			assert.equal(loaded, count)
			assert(hits.every((n) => n === 2))
		} else if (mode === 'outage' || mode === 'gateway') {
			assert.equal(loaded, 0)
			assert(attempts > count && attempts <= count + 3)
		} else {
			assert(loaded > 0 && loaded <= 72 && loaded < count)
			assert(attempts < 2 * count)
		}
		assert.equal(await page.evaluate(async () => (await fetch('/api/v2/user')).status), 503)
		assert.equal(auth, 1)
	} finally {
		await page.close()
		site.off('request', serve)
	}
}

try {
	await exercise('outage', 11)
	await exercise('resume', 11)
	await exercise('disconnect', 11)
	await exercise('gateway', 11)
	await exercise('outage', 35)
	await exercise('resume', 35)
	await exercise('overflow', 76)
	console.log('PASS grouped recovery without navigation or replaying private requests', ENGINE)
} finally {
	await browser.close()
	site.close()
}
