/** Exercise the built page entry, before a worker has control. Never hit a real origin. */
import assert from 'node:assert/strict'
import { browser, url, LAB_LOGIN, ENGINE } from './view-lab.mjs'
assert.equal(url, process.env.VIEW_TEST_ORIGIN)
async function scriptsDisabled() {
	const page = await browser.newPage({
		javaScriptEnabled: false,
		serviceWorkers: 'block',
		viewport: { width: 320, height: 640 },
	})
	try {
		const reads = []
		page.on('request', (request) => {
			if (new URL(request.url()).pathname.startsWith('/api/')) reads.push(request.method())
		})
		await page.goto(url + '/calendar#week', { waitUntil: 'domcontentloaded' })
		const intro = page.locator('#opening-guide')
		await intro.locator('[data-script]').waitFor({ timeout: 12500 })
		assert.ok((await intro.innerText()).includes('Enable JavaScript'))
		assert.ok(!(await intro.locator('button').isVisible()))
		assert.deepEqual(reads, [])
		console.log('PASS', ENGINE, 'disabled scripts show manual recovery and no inert action')
	} finally {
		await page.context().close()
	}
}
async function startup() {
	const p = await browser.newPage({
		locale: 'en',
		serviceWorkers: 'block',
		viewport: { width: 320, height: 690 },
		colorScheme: 'dark',
		reducedMotion: 'reduce',
	})
	let tries = 0,
		documents = 0,
		privateReads = 0
	p.setDefaultTimeout(12500)
	try {
		await p.route('**/*', (route) => {
			const addr = new URL(route.request().url())
			if (addr.origin !== url) return route.abort()
			if (route.request().resourceType() === 'document') documents++
			if (addr.pathname.startsWith('/api/')) privateReads++
			if (/^\/assets\/index-[\w-]{8}\.js$/.test(addr.pathname) && ++tries === 1)
				return route.fulfill({
					status: 503,
					headers: { 'Cache-Control': 'no-store' },
					contentType: 'text/plain',
					body: 'Temporary maintenance',
				})
			return route.continue()
		})
		await p.goto(url + '/calendar#week', { waitUntil: 'domcontentloaded' })
		const intro = p.locator('#opening-guide')
		await intro.waitFor()
		await intro.locator('aside').waitFor()
		assert.ok(
			await intro.evaluate(
				(el) =>
					el.clientWidth >= 300 &&
					el.scrollWidth === el.clientWidth &&
					el.scrollHeight <= el.clientHeight &&
					el.innerText.includes('Reload page') &&
					!el.innerText.includes('JavaScript'),
			),
		)
		assert.equal(tries, 1)
		assert.equal(documents, 1)
		assert.equal(privateReads, 0)
		await p.reload({ waitUntil: 'domcontentloaded' })
		await intro.waitFor({ state: 'detached' })
		await p.locator('input[autocomplete=username]').first().waitFor()
		assert.equal(tries, 2)
		assert.equal(documents, 2)
		console.log('PASS', ENGINE, 'startup guide, no private reads before manual reload')
	} finally {
		await p.context().close()
	}
}
async function exercise(asset, condition, width) {
	const p = await browser.newPage({
		locale: 'zh-CN',
		serviceWorkers: 'block',
		viewport: { width, height: width === 320 ? 690 : 880 },
	})
	p.setDefaultTimeout(9500)
	await p.addInitScript(() => {
		window.expected = []
		addEventListener('vite:preloadError', (e) => {
			window.firstFailure ??= performance.now()
			const t = e.payload
			const msg = String(t?.message)
			window.expected.push([
				t?.name,
				/^(Importing a module script failed\.|Load failed|Failed to load module script\.|Unable to preload CSS|Failed to fetch dynamically imported module|error loading dynamically imported module)/.exec(
					msg,
				)?.[0] ?? 'other',
			])
		})
		addEventListener(
			'error',
			(e) => {
				if (e.target instanceof HTMLLinkElement && /\/assets\/Calendar-/.test(e.target.href))
					window.expected.push(['link', e.target.rel])
			},
			true,
		)
	})
	const target = new RegExp('/assets/Calendar-[\\w-]{8}\\.' + asset + '$')
	let tries = 0,
		documents = 0,
		changes = 0
	const errors = []
	const rejected = []
	p.on('requestfailed', (req) => {
		if (!target.test(new URL(req.url()).pathname))
			rejected.push([
				req.resourceType(),
				req.failure()?.errorText?.match(/net::ERR_[A-Z_]+/)?.[0] ?? 'unknown',
			])
	})
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('request', (req) => {
		const path = new URL(req.url()).pathname
		if (req.resourceType() === 'document') documents++
		if (!['GET', 'HEAD'].includes(req.method()) && /^\/api\/v2\/(tasks|projects|notes)(\/|$)/.test(path))
			changes++
	})
	await p.route('**/*', (route) => {
		const address = new URL(route.request().url())
		if (address.origin !== url) return route.abort()
		if (!target.test(address.pathname)) return route.continue()
		tries++
		if (['outage', 'missing'].includes(condition) || tries === 1) {
			if (condition === 'reset') return route.abort('connectionreset')
			return route.fulfill({
				status: condition === 'missing' ? 404 : 503,
				headers: { 'Cache-Control': 'no-store' },
				contentType: 'text/plain',
				body: 'Temporary maintenance',
			})
		}
		return route.continue()
	})
	const stateOf = () =>
		p.evaluate(() => ({
			visible: !!document.querySelector('.cal-controls'),
			observed: window.expected,
			login: !!document.querySelector('input[autocomplete=username]'),
			issue: !!document.querySelector('[data-module-issue]'),
			assets: performance
				.getEntriesByType('resource')
				.filter((e) => /\/assets\/Calendar-/.test(e.name))
				.map((e) => [
					e.initiatorType,
					e.responseStatus,
					e.startTime - (window.firstFailure ?? Infinity),
					!!(new URL(e.name).search || new URL(e.name).hash),
				]),
			preloads: Array.from(document.head.querySelectorAll('link'))
				.filter((l) => l.href.includes('/assets/Calendar-'))
				.map((l) => l.rel),
			registered:
				document.querySelector('meta[name="astering:views"]')?.content.includes('Calendar-') ?? false,
		}))
	try {
		// Authenticate a new page in this temporary database. The previous
		// context's single-use renewal cookie is never used for another case.
		const login = await p.request.post(url + '/api/v2/login', {
			data: { username: 'mapper', password: LAB_LOGIN },
		})
		assert.equal(login.status(), 200)
		await p.goto(url + '/calendar', { waitUntil: 'domcontentloaded' })
		await p.locator('.cal-controls,[data-module-issue]').first().waitFor()
		let check = await stateOf()
		if (condition === 'outage' || condition === 'missing') {
			if (condition === 'missing' && check.assets.some(([, code]) => code === 404)) {
				// Firefox can start both preload and script before surfacing a
				// single load failure. No application request after that point.
				const denied = check.assets.filter(([, code]) => code === 404)
				assert.ok(denied.every(([, , after, alternate]) => after <= 0 && !alternate))
				assert.equal(tries, denied.length)
				if (tries > 1) assert.deepEqual(denied.map(([initiator]) => initiator).sort(), ['link', 'script'])
			}
			assert.ok(check.issue && !check.visible)
			await p.waitForTimeout(600)
			assert.ok(tries > 0 && tries <= 3)
		} else {
			assert.ok(check.visible && !check.issue)
			assert.ok(tries >= 2 && tries <= 3)
			const before = tries
			if (width > 900) {
				await p.locator('a[href="/notes"]').filter({ visible: true }).first().click()
				await p.locator('.cal-controls').waitFor({ state: 'detached' })
				await p.goBack()
				await p.locator('.cal-controls,[data-module-issue]').first().waitFor()
				check = await stateOf()
				assert.ok(check.visible && !check.issue)
				assert.equal(tries, before)
			}
		}
		assert.equal(documents, 1)
		assert.equal(changes, 0)
		assert.deepEqual(errors, [])
		console.log('PASS', ENGINE, asset, condition, width, tries, documents, changes)
	} catch (e) {
		console.error(
			'FAIL',
			ENGINE,
			asset,
			condition,
			width,
			tries,
			documents,
			changes,
			errors,
			e.name,
			JSON.stringify(await stateOf()),
			JSON.stringify(rejected.slice(-4)),
		)
		process.exitCode = 1
	} finally {
		await p.context().close()
	}
}
try {
	for (const [asset, condition, width] of [
		['js', 'reset', 1366],
		['js', 'restore', 320],
		['css', 'reset', 390],
		['css', 'restore', 1366],
		['js', 'outage', 320],
		['css', 'outage', 1366],
		['js', 'missing', 390],
		['css', 'missing', 1366],
	])
		await exercise(asset, condition, width)
	await startup()
	await scriptsDisabled()
} finally {
	await browser.close()
}
