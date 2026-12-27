/** Real-time browser recordings. Only tools/rewrite/walkthrough.py sets the isolated fixture. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { renameSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base, LAB_LOGIN, WALK_OUTPUT: folder, ASTERING_LAB_DIR } = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
assert.ok(LAB_LOGIN && ASTERING_LAB_DIR && folder.startsWith(ASTERING_LAB_DIR + '/walkthrough/'))
const expect = baseExpect.configure({ timeout: 9500 })
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })

async function record(width, height, title) {
	const viewport = { width, height }
	const compact = width < 600
	const context = await browser.newContext({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport,
		hasTouch: compact,
		isMobile: compact,
		recordVideo: { dir: folder, size: viewport },
	})
	const errors = []
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username: 'mapper', password: LAB_LOGIN },
	})
	assert.equal(login.status(), 200)
	const page = await context.newPage()
	page.setDefaultTimeout(10500)
	page.on('pageerror', (e) => errors.push(e.name))
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) errors.push('external')
	})
	const clip = page.video()
	const sample = async (label, delay = 1300) => {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(delay)
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label)
		await page.screenshot({ path: folder + '/' + width + '-' + label + '.png' })
		console.log(width, label)
	}
	const click = async (target) => {
		await target.scrollIntoViewIfNeeded()
		if (compact) await target.tap()
		else {
			const box = await target.boundingBox()
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 })
			await page.waitForTimeout(170)
			await target.click()
		}
	}
	try {
		await page.goto(base)
		await page.locator('.record').first().waitFor()
		await sample('workspace', 2200)
		const project = page.locator('.record').filter({ hasText: '海岸测绘计划' })
		if (!(await project.count())) await click(page.locator('section.compact a[href="/projects"]'))
		await click(project.first())
		await page.locator('[data-card]').first().waitFor()
		await expect(page).toHaveURL(/\/projects\/9\/64/)
		await sample('board', 1800)
		const lane = page.locator('[data-lane="46"]')
		await click(lane.locator('[data-add]'))
		const field = lane.locator('.composer textarea')
		await field.focus()
		for (const letter of title) {
			await page.keyboard.insertText(letter)
			await page.waitForTimeout(130)
		}
		await page.waitForTimeout(480)
		const created = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/tasks'))
		await field.press('Enter')
		const result = await created
		assert.equal(result.status(), 201)
		const { id } = await result.json()
		const card = page.locator('[data-card="' + id + '"]')
		await expect(card).toContainText(title)
		if (await field.isVisible()) await field.press('Escape')
		await card.scrollIntoViewIfNeeded()
		await sample('created', 900)
		await click(card.locator('[data-open]'))
		await expect(page).toHaveURL(new RegExp('task=' + id))
		await page.locator('dialog[open]').first().waitFor()
		await sample('detail', 2000)
		await page.goBack()
		await expect(page.locator('dialog[open]')).toHaveCount(0)
		await click(card.locator('[data-move]'))
		const target = page.locator('[data-destination="47"]')
		await target.waitFor()
		await sample('move', 1300)
		const moved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/tasks'))
		await click(target)
		assert.equal((await moved).status(), 200)
		const dest = page.locator('[data-lane="47"] [data-card="' + id + '"]')
		await expect(dest).toBeVisible()
		await dest.scrollIntoViewIfNeeded()
		await sample('placed')
		const done = page.waitForResponse(
			(r) => r.request().method() === 'PATCH' && r.url().endsWith('/tasks/' + id),
		)
		await click(dest.locator('.tick'))
		const resultDone = await (await done).json()
		assert.equal(resultDone.done, true)
		assert.equal(resultDone.buckets[0].id, 48)
		await expect(dest).toHaveCount(0)
		await click(page.locator('[data-station="48"]'))
		await expect(card.locator('.tick')).toHaveAttribute('aria-checked', 'true')
		await card.scrollIntoViewIfNeeded()
		await sample('completed', 1650)
		assert.deepEqual(errors, [])
	} catch (e) {
		await page.screenshot({ path: folder + '/' + width + '-error.png' })
		throw e
	} finally {
		await context.close()
	}
	renameSync(await clip.path(), folder + '/board-' + width + '.webm')
}

try {
	await record(1366, 820, '复核沿岸观测点坐标')
	await record(390, 844, '核对海岸剖面标记')
} finally {
	await browser.close()
}
