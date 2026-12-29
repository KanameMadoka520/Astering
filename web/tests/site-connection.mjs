import assert from 'node:assert/strict'
import { join } from 'node:path'
import { account, base, expect, folder, launch, session, visit } from './notebook-fixture.mjs'

const browser = await launch()

async function check(width) {
	const person = await account()
	const project = await person.call('/projects', { title: 'Tidal field station' }, { status: 201 })
	const { page, context, errors } = await session(
		browser,
		{ width, height: width === 320 ? 568 : 850, language: 'en' },
		person.credentials,
	)
	const tasks = page.locator('[data-board]')
	const badge = page.locator('.mast .offline')
	const notice = page.locator('.problem.recovery')
	const retry = notice.getByRole('button', { name: 'Check connection' })
	const snap = (step) => page.screenshot({ path: join(folder, width + '-' + step + '.png') })
	let fail = true,
		probes = 0,
		boards = 0,
		catalog = 0,
		documents = 0
	const writes = []
	let release
	const barrier = new Promise((resolve) => {
		release = resolve
	})
	try {
		await page.addInitScript(() => {
			Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
		})
		page.on('request', (request) => {
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++
		})
		await visit({ page, errors }, '/projects/' + project.id, console.log)
		await expect(tasks).toBeVisible()
		await expect(tasks).not.toHaveAttribute('inert', '')
		await expect(badge).toHaveCount(0)
		await expect(page.locator('.ba-project-heading')).toBeVisible()
		assert.equal(await page.evaluate(() => navigator.onLine), false)
		const mask = page.getByRole('button', { name: 'Mask for screenshot', exact: true })
		if (width > 800) {
			await mask.focus()
			await expect(mask).toBeFocused()
			await page.keyboard.press('Enter')
			const preview = page.getByRole('dialog', { name: 'Private screenshot preview', exact: true })
			await expect(preview).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(preview).toHaveCount(0)
		}
		await snap('lan')
		await page.route(base + '/api/v2/**', async (route) => {
			const req = route.request()
			const path = new URL(req.url()).pathname.slice('/api/v2'.length)
			if (req.method() !== 'GET') {
				if (/^\/(?:projects|tasks)(?:\/|$)/.test(path)) writes.push(req.method() + ' ' + path)
				return route.fallback()
			}
			if (path === '/user') {
				probes++
				if (fail) return route.fulfill({ status: 503, json: {} })
			}
			if (path === '/projects') {
				catalog++
				await barrier
			}
			if (path.startsWith('/projects/' + project.id + '/views/') && path.endsWith('/buckets/tasks')) boards++
			return route.fallback()
		})
		await page.evaluate(() => window.dispatchEvent(new Event('offline')))
		await expect(tasks).toHaveAttribute('inert', '')
		await expect(badge).toBeVisible()
		await expect(notice.getByRole('button', { name: 'Refresh' })).toBeDisabled()
		await retry.click()
		await expect(notice).toContainText('Cannot reach this site')
		await expect(tasks).toHaveAttribute('inert', '')
		assert.equal(probes, 1)
		assert.equal(catalog + boards, 0)
		await snap('disconnected')
		fail = false
		await retry.click()
		await expect(badge).toHaveCount(0)
		await expect.poll(() => boards).toBe(1)
		await expect.poll(() => catalog).toBe(1)
		await expect(tasks).toHaveAttribute('inert', '')
		await snap('verifying')
		release()
		await expect(notice).toHaveCount(0)
		await expect(tasks).not.toHaveAttribute('inert', '')
		await expect(page.locator('.ba-project-heading')).toBeVisible()
		await snap('recovered')
		assert.deepEqual(
			{ probes, boards, catalog, documents, writes },
			{ probes: 2, boards: 1, catalog: 1, documents: 1, writes: [] },
		)
		assert.deepEqual(errors, ['HTTP 503 /api/v2/user'])
		console.log(
			'PASS',
			width,
			'offline hint, local access, outage, one manual recheck, delayed catalog, no reload or mutation',
		)
	} catch (e) {
		await snap('failed').catch(() => {})
		throw e
	} finally {
		release()
		await context.close()
	}
}
try {
	for (const width of [1440, 320]) await check(width)
} finally {
	await browser.close()
}
