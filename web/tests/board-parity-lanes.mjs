import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect, request } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	APP_VERSION: version, BOARD_FIXTURE: raw, BOARD_OBSERVE: observe, SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const { project, view, shared, shared_view: sharedView } = JSON.parse(raw)
const legacy = version === 'legacy'
const pathname = `/api/v2/projects/${project}/views/${view}/buckets`
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })

async function check(width) {
	const phone = width < 500
	const context = await browser.newContext({
		viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block',
	})
	const outside = []
	await context.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		outside.push('outbound browser request')
		return route.abort()
	})
	const login = await context.request.post(base + '/api/v2/login', { data: { username: 'reader', password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const get = async (path) => {
		const response = await context.request.get(base + path, { headers: { Authorization: 'Bearer ' + token } })
		assert.equal(response.status(), 200, path)
		return response.json()
	}
	const { id } = await get('/api/v2/user')
	const page = await context.newPage()
	await page.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const hint of ['auto', 'en', 'zh-CN']) localStorage.setItem('astering.ui.person.' + id + '.lang.' + hint, 'en')
	}, { base, token: legacy ? token : '', id })
	const press = (locator) => phone ? locator.tap() : locator.click()
	const begin = legacy
		? phone ? page.locator('.kanban-column-navigation').getByRole('button', { name: 'Create a bucket', exact: true }) : page.locator('.kanban .bucket.new-bucket .button')
		: page.getByRole('button', { name: 'New column', exact: true }).filter({ visible: true }).first()
	const drawer = page.getByRole('dialog', { name: 'New column', exact: true })
	const input = legacy ? page.locator('.new-bucket input.input') : drawer.getByRole('textbox', { name: 'Column title' })
	const submit = legacy ? page.locator('.new-bucket form button[type="submit"]') : drawer.getByRole('button', { name: 'Save', exact: true })
	const match = (title) => page.locator(legacy ? '.kanban .bucket-header .title' : '[data-track] h2').getByText(title, { exact: true })
	await page.goto(base + `/projects/${project}/${view}`)
	const retry = page.getByRole('button', { name: /Reload (this )?page/ })
	await expect(begin.or(retry).filter({ visible: true }).first()).toBeVisible()
	if (await retry.isVisible()) await press(retry)
	await expect(begin).toBeVisible()
	const title = `Column receipt ${width}`
	const writes = []
	let discarded = false
	let blockRead = false
	let refuse = 0
	let cut = true
	let attempts = 0
	let hold
	const direct = async (label) => {
		const response = await context.request.post(base + pathname, {
			headers: { Authorization: 'Bearer ' + token }, data: { title: label },
		})
		assert.equal(response.status(), 201)
		return response.json()
	}
	const existing = legacy || observe === '1' ? null : await direct(title)
	await page.route((url) => url.pathname === pathname, async (route) => {
		if (route.request().method() === 'GET' && blockRead) {
			blockRead = false
			return route.fulfill({ status: 503, json: { detail: 'Column list temporarily unavailable' } })
		}
		if (route.request().method() !== 'POST') return route.continue()
		attempts++
		await hold
		if (refuse) {
			const status = refuse
			refuse = 0
			return route.fulfill({ status, json: { detail: 'Column write test interruption' } })
		}
		const response = await route.fetch()
		assert.equal(response.status(), 201)
		const value = await response.json()
		writes.push(value.id)
		if (!legacy && cut && !discarded) {
			discarded = true
			return route.abort('failed')
		}
		return route.fulfill({ response })
	})
	const stored = async (label = title) => (await get(pathname)).items.filter((lane) => lane.title === label)
	await press(begin)
	await input.fill(title)
	if (legacy && !phone) await input.press('Enter')
	else await press(submit)
	await expect.poll(async () => (await stored()).length).toBe(existing ? 2 : 1)
	await expect.poll(() => writes.length).toBe(1)
	if (legacy) {
		await expect(match(title).first()).toBeVisible()
	} else if (observe === '1') {
		await expect(drawer.getByText('No receipt. Check the result before submitting again.')).toBeVisible()
		await page.screenshot({ path: join(folder, `create-receipt-lost-${width}.png`) })
		await press(submit)
		await expect.poll(async () => (await stored()).length).toBe(2)
		assert.equal(writes.length, 2)
		assert.notEqual(writes[0], writes[1])
		await page.screenshot({ path: join(folder, `create-receipt-duplicated-${width}.png`) })
	} else {
		const verify = drawer.getByRole('button', { name: 'Check columns', exact: true })
		const repeat = drawer.getByRole('button', { name: 'Create another column with this title', exact: true })
		await expect(verify).toBeVisible()
		await expect(repeat).toHaveCount(0)
		await input.press('Enter')
		await input.press('Enter')
		assert.equal(attempts, 1)
		await page.keyboard.press('Escape')
		await expect(drawer).toHaveCount(0)
		await press(begin)
		await expect(input).toHaveValue(title)
		blockRead = true
		await press(verify)
		await expect(drawer.getByText('Could not check the column list. Try the check again.', { exact: true })).toBeVisible()
		await expect(repeat).toHaveCount(0)
		assert.equal(attempts, 1)
		await press(verify)
		const locate = drawer.getByRole('button', { name: 'Locate column #' + writes[0], exact: true })
		await expect(locate).toBeVisible()
		await expect(drawer.getByRole('button', { name: 'Locate column #' + existing.id, exact: true })).toHaveCount(0)
		assert.equal(attempts, 1)
		await page.screenshot({ path: join(folder, `create-receipt-checked-${width}.png`) })
		await press(locate)
		await expect(drawer).toHaveCount(0)
		await expect(page.locator(`[data-lane="${writes[0]}"]`).first()).toBeVisible()
		await press(begin)
		await expect(input).toHaveValue(title)
		await press(repeat)
		await expect.poll(async () => (await stored()).length).toBe(3)
		await expect(drawer).toHaveCount(0)
		assert.equal(attempts, 2)

		cut = false
		const unsent = `No committed column ${width}`
		await press(begin)
		await input.fill(unsent)
		blockRead = true
		await press(submit)
		await expect(drawer.getByText('Could not read the column list. No creation was sent.', { exact: true })).toBeVisible()
		assert.equal(attempts, 2)
		refuse = 409
		await press(submit)
		await expect(drawer.getByText('The server rejected the column creation.', { exact: true })).toBeVisible()
		await expect(verify).toHaveCount(0)
		assert.equal(attempts, 3)
		refuse = 500
		await press(submit)
		await expect(verify).toBeVisible()
		await press(verify)
		await expect(drawer.getByText('No new column with this title was found. The original result is still unconfirmed.', { exact: true })).toBeVisible()
		await expect(repeat).toBeVisible()
		assert.equal((await stored(unsent)).length, 0)
		assert.equal(attempts, 4)
		console.log(version, width, 'old title excluded, check failure safe, explicit repeat once, preflight failure/409/500 distinguished')

		await page.keyboard.press('Escape')
		await press(begin)
		const delayed = `One delayed column ${width}`
		await input.fill(delayed)
		let release
		hold = new Promise((resolve) => { release = resolve })
		try {
			await press(submit)
			await expect.poll(() => attempts).toBe(5)
			await page.keyboard.press('Escape')
			await expect(drawer).toHaveCount(0)
			await press(begin)
			await expect(input).toHaveValue(delayed)
			await input.press('Enter')
			assert.equal(attempts, 5)
		} finally {
			release()
		}
		await expect.poll(async () => (await stored(delayed)).length).toBe(1)
		await expect(drawer).toHaveCount(0)
		console.log(version, width, 'away and back during real slow creation kept the draft and issued one write')

		if (phone) {
			await page.goto(base + `/projects/${shared}/${sharedView}`)
			await expect(page.getByText('Shared recovery card', { exact: true }).first()).toBeVisible()
			const target = `/api/v2/projects/${shared}/views/${sharedView}/buckets`
			let revokedAttempts = 0
			const receipts = []
			await page.route((url) => url.pathname === target, async (route) => {
				if (route.request().method() !== 'POST') return route.continue()
				revokedAttempts++
				const response = await route.fetch()
				assert.equal(response.status(), 201)
				receipts.push((await response.json()).id)
				return route.abort('failed')
			})
			await press(begin)
			await input.fill('Shared uncertain column')
			await press(submit)
			await expect(verify).toBeVisible()
			assert.equal(receipts.length, 1)
			const independent = await request.newContext()
			try {
				const leader = await independent.post(base + '/api/v2/login', { data: { username: 'editor', password } })
				assert.equal(leader.status(), 200)
				const { token: owner } = await leader.json()
				const remove = await independent.delete(base + `/api/v2/projects/${shared}/users/reader`, {
					headers: { Authorization: 'Bearer ' + owner },
				})
				assert.equal(remove.status(), 204)
			} finally {
				await independent.dispose()
			}
			const checked = page.waitForResponse((response) =>
				new URL(response.url()).pathname === target && response.request().method() === 'GET')
			await press(verify)
			assert([403, 404].includes((await checked).status()))
			await expect(page.getByRole('button', { name: 'Locate column #' + receipts[0], exact: true })).toHaveCount(0)
			await expect(repeat).toHaveCount(0)
			await expect(page.getByText('Shared recovery card', { exact: true })).toHaveCount(0)
			assert.equal(revokedAttempts, 1)
			await page.screenshot({ path: join(folder, 'create-receipt-access-revoked-390.png') })
			console.log(version, width, 'real shared access removal denied the check and cleared the old board')
		}
	}
	assert.deepEqual(outside, [])
	console.log(version, width, 'column titles stored', (await stored()).length, 'browser writes', writes.length)
	await context.close()
}

try {
	for (const width of [1440, 390]) await check(width)
} finally {
	await browser.close()
}
