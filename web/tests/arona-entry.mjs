/** Measure a cold editor and a saved reply using the shipped JS, real reads and a fresh cache. */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	base,
	login,
	name,
	index,
	folder,
	conversation,
	lazy,
	recent: warmRecent,
	slow,
	engine,
	retry,
	rich,
	saveData,
} = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.equal(process.env.DATABASE_URL, undefined)
const expect = baseExpect.configure({ timeout: 24000 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const results = []
const reply = 'The synthetic survey is complete.'
const modulePath = /\/assets\/RichMessage-[\w-]{8}\.js(?:[?#].*)?$/

async function exercise(width, kind) {
	const mobile = width < 600
	const viewport = { width, height: mobile ? 800 : 840 }
	const context = await browser.newContext({
		viewport,
		locale: 'en',
		hasTouch: mobile,
		isMobile: mobile && engine !== 'firefox',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const errors = [],
		outside = [],
		bodyReads = [],
		operations = []
	let attempts = 0,
		allow = false,
		navigations = 0,
		details = 0,
		directories = 0
	try {
		const signed = await context.request.post(base + '/api/v2/login', { data: login })
		assert.equal(signed.status(), 200)
		page.on('pageerror', (error) => errors.push(error.name))
		page.on('request', (req) => {
			const u = new URL(req.url())
			if (req.isNavigationRequest() && req.frame() === page.mainFrame()) navigations++
			if (['http:', 'https:'].includes(u.protocol) && u.origin !== base) outside.push(u.hostname)
			if (req.method() === 'GET') {
				if (u.pathname === '/api/v2/ai/conversations') directories++
				const body = /^\/api\/v2\/ai\/conversations\/([^/]+)(\/history-window)?$/.exec(u.pathname)
				if (body) {
					details++
					bodyReads.push(body[1] !== conversation ? 'unrelated' : body[2] ? 'window' : 'full')
				}
			}
			if (u.pathname.startsWith('/api/v2/ai/conversations') && !['GET', 'HEAD'].includes(req.method())) {
				operations.push([req.method(), u.pathname.endsWith('/read') ? 'read' : 'change'])
			}
		})
		if (saveData)
			await page.addInitScript(() =>
				Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } }),
			)
		if (slow) {
			const cdp = await context.newCDPSession(page)
			await cdp.send('Network.enable')
			await cdp.send('Network.emulateNetworkConditions', {
				offline: false,
				latency: 180,
				downloadThroughput: 768000 / 8,
				uploadThroughput: 384000 / 8,
			})
			if (mobile) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
		}
		if (retry)
			await page.route(modulePath, (route) => {
				attempts++
				console.log(
					'Format asset',
					attempts,
					'enabled',
					allow,
					new URL(route.request().url()).searchParams.get('resume') || 'base',
				)
				return allow
					? route.continue()
					: route.fulfill({ status: 503, contentType: 'text/plain', body: 'Temporary outage' })
			})
		await page.addInitScript(
			({ reply, rich }) => {
				performance.setResourceTimingBufferSize(1500)
				const log = (window.timings = {})
				const visible = (el) => {
					if (!el) return false
					const box = el.getBoundingClientRect()
					return box.height > 0 && box.width > 0 && box.top < innerHeight && box.bottom > 0
				}
				const mark = (label) => {
					if (log[label] !== undefined) return
					log[label] = null
					requestAnimationFrame(() => {
						log[label] = Math.round(performance.now())
					})
				}
				const start = performance.now()
				function sample() {
					const editor = document.querySelector('.ar-composer textarea')
					if (log.editor === undefined && visible(editor) && !editor.disabled) mark('editor')
					if (
						log.home === undefined &&
						visible(editor) &&
						!editor.disabled &&
						visible(document.querySelector('.ar-recent'))
					)
						mark('home')
					if (log.reply === undefined) {
						const p = [...document.querySelectorAll('.ar-content')].find((node) =>
							node.textContent.includes(reply),
						)
						const controls = p?.closest('article')?.querySelector('[aria-label="Copy response"]')
						if (visible(p) && controls && !controls.disabled && (!rich || p.querySelector('strong')))
							mark('reply')
					}
					if (log.reply === undefined && performance.now() - start < 60000) requestAnimationFrame(sample)
				}
				requestAnimationFrame(sample)
				document.addEventListener(
					'click',
					(event) => {
						if (event.target.closest('.ar-recent')) log.click = Math.round(performance.now())
					},
					true,
				)
			},
			{ reply, rich },
		)
		const snapshot = () =>
			page.evaluate(() => {
				const resources = performance.getEntriesByType('resource')
				const group = (match) => {
					const items = resources.filter((e) => match.test(new URL(e.name).pathname))
					const bytes = (key) => items.reduce((sum, item) => sum + item[key], 0)
					return { count: items.length, encoded: bytes('encodedBodySize'), decoded: bytes('decodedBodySize') }
				}
				const entries = resources.map((r) => new URL(r.name).pathname)
				return {
					...window.timings,
					js: group(/\.js$/),
					css: group(/\.css$/),
					fonts: group(/\.woff2?$/),
					art: group(/\.(png|svg|jpe?g|webp|avif)$/),
					api: group(/^\/api\//),
					reader: entries.filter((p) => /\/(RichMessage-|marked\.esm-|purify\.es-).*\.js$/.test(p)).length,
					timeline: resources.flatMap((r) => {
						const path = new URL(r.name).pathname
						const file = path.match(/^\/assets\/([\w.-]+)-[\w-]{8}\.js$/)?.[1]
						// No URL, model, content or account identifiers in the trace.
						return file || path.startsWith('/api/')
							? [[file ?? 'api', Math.round(r.startTime), Math.round(r.responseEnd), r.encodedBodySize]]
							: []
					}),
					other: entries.filter((p) => /\/(three|pdf|tiptap|Offline|sherpa)[^/]*\.js$/i.test(p)).length,
				}
			})
		const target = kind === 'direct' ? '/ai?chat=' + conversation : '/ai'
		const directory =
			kind === 'direct'
				? null
				: page.waitForResponse(
						(response) =>
							new URL(response.url()).pathname === '/api/v2/ai/conversations' && response.status() === 200,
					)
		await page.goto(base + target, { waitUntil: 'domcontentloaded' })
		const editor = page.locator('.ar-composer textarea')
		await expect(editor).toBeVisible()
		let home
		if (directory) {
			const response = await directory
			assert.ok((await response.json()).items?.length === (conversation ? 1 : 0))
		}
		if (kind === 'empty') {
			await editor.fill('Local unsent draft')
			await page.waitForLoadState('networkidle')
			await expect(editor).toHaveValue('Local unsent draft')
			await expect(page.locator('.ar-recent, .ar-content')).toHaveCount(0)
			const settled = await snapshot()
			assert.equal(settled.reader, 0)
			assert.equal(settled.other, 0)
			assert.equal(directories, 1)
			assert.equal(details, 0)
			assert.equal(navigations, 1)
			assert.deepEqual([...operations, ...outside, ...errors], [])
			results.push({ index, name, width, kind, directories, details, settled })
			console.log(name, width, kind, settled.js.encoded, directories, details)
			return
		}
		if (kind === 'home') {
			await page.waitForFunction(() => window.timings.home > 0, undefined, { timeout: 20000 })
			await editor.fill('Local unsent draft')
			home = await snapshot()
			assert.equal(details, 0, 'landing page must not fetch a private conversation from its listing')
			assert.equal(directories, 1, 'opening the landing page must share its directory request')
			if (!warmRecent || saveData) assert.equal(home.reader, lazy ? 0 : 2)
			assert.equal(home.other, 0)
			const recent = page.locator('.ar-recent').first()
			if (mobile) await recent.tap()
			else await recent.click()
		}
		if (retry) {
			const button = page.getByRole('button', { name: 'Retry loading message' })
			await expect(button).toBeVisible()
			await editor.fill('Keep this draft')
			await page.waitForTimeout(1000)
			assert.equal(operations.length, 0)
			await page.screenshot({ path: join(folder, `retry-${width}.png`) })
			assert(attempts > 0 && attempts < 5)
			allow = true
			await button.press('Enter')
			await expect(editor).toHaveValue('Keep this draft')
		}
		await page.waitForFunction(() => window.timings.reply > 0, undefined, { timeout: 20000 })
		await expect(page.getByText(reply, { exact: true }).first()).toBeVisible()
		const detail = await snapshot()
		assert.equal(details, 1, 'opening one selected chat must use one detail request')
		assert.ok(['window', 'full'].includes(bodyReads[0]), 'the only read must address the selected chat')
		if (!lazy) assert.equal(detail.reader, 2)
		else if (rich) assert.ok(detail.reader >= 3)
		else if (saveData) assert.equal(detail.reader, 0)
		const article = page.getByRole('article', { name: 'Turn 1', exact: true })
		await expect(article.getByRole('button', { name: 'Copy response' })).toBeEnabled()
		if (rich) {
			await expect(article.locator('.ar-content strong')).toHaveText('Markers')
			await expect(article.locator('.ar-content img')).toHaveCount(0)
			await expect(article.getByRole('link', { name: 'Field guide' })).toHaveAttribute('target', '_blank')
		}
		assert.equal(detail.other, 0)
		assert.equal(navigations, 1)
		assert.deepEqual(
			{ outside, errors, changed: operations.filter(([, type]) => type !== 'read') },
			{
				outside: [],
				errors: [],
				changed: [],
			},
		)
		const settled = await snapshot()
		assert.equal(details, 1, 'formatting must not fetch the conversation again')
		const row = {
			index,
			name,
			width,
			kind,
			home,
			detail,
			attempts,
			rich,
			saveData,
			settled,
			details,
			bodyReads,
			directories,
		}
		results.push(row)
		console.log(
			name,
			width,
			kind,
			JSON.stringify({
				editor: detail.editor,
				home: home?.home,
				homeJs: home?.js.encoded,
				reply: detail.reply,
				fromClick: home && detail.reply - detail.click,
				detailJs: detail.js.encoded,
				attempts,
			}),
		)
	} catch (error) {
		console.log(
			'Recovery state',
			{ attempts, allow, errors, operations },
			await page
				.evaluate(() => ({
					state: document.visibilityState,
					online: navigator.onLine,
					failure: !!document.querySelector('.ar-warning'),
					rich: !!document.querySelector('.ar-content strong'),
					requests: performance
						.getEntriesByType('resource')
						.filter((r) => r.name.includes('RichMessage'))
						.map((r) => [r.initiatorType, r.responseStatus]),
				}))
				.catch(() => undefined),
		)
		await page
			.screenshot({ path: join(folder, `failure-${index}-${width}-${kind}.png`) })
			.catch(() => undefined)
		throw error
	} finally {
		await context.close()
	}
}

try {
	for (const width of [390, 1366]) {
		if (!conversation) {
			await exercise(width, 'empty')
			continue
		}
		if (!retry) await exercise(width, 'home')
		await exercise(width, 'direct')
	}
	writeFileSync(join(folder, `read-${index}.json`), JSON.stringify(results, null, 2))
} finally {
	await browser.close()
}
