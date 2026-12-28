import { base, api, account, browser, project, errors, folder, probe, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

async function run() {
	const { ctx, p, headers } = await account(1280, 'mapper', 720)
	for (let i = 0; i < 5; i++) {
		const task = await ctx.request.post(api + '/projects/' + project + '/tasks', {
			headers,
			data: { title: 'North cabin ' + i },
		})
		assert.equal(task.status(), 201)
	}
	const rail = p.locator('#rail')
	const grip = p.getByRole('slider', { name: 'Resize sidebar' })
	const toggle = p.getByRole('button', { name: 'Toggle sidebar' })
	const width = async () => Math.round((await rail.boundingBox()).width)
	await p.goto(base + '/?station=' + project)
	await expect(toggle).toBeVisible({ timeout: 15000 })
	await expect(grip).toHaveCount(0)
	await toggle.click()
	await expect(rail).toHaveClass(/expanded/)
	if (probe) {
		console.log('OBSERVED', engine, 'resize handles', await grip.count())
		return
	}
	await expect(grip).toBeVisible()
	await expect(p.locator('.agenda .next').first())
		.toBeVisible({ timeout: 15000 })
		.catch(async (error) => {
			await p.screenshot({ path: folder + '/agenda.png', animations: 'disabled' })
			throw error
		})
	await expect(p.locator('.agenda .next')).toHaveCount(5)
	await expect(p.locator('.agenda')).toContainText('North cabin 0')
	const initial = await width()
	const setting = api + '/user/settings/general'
	const read = async (client) =>
		(await (await client.ctx.request.get(setting, { headers: client.headers })).json()).frontend_settings
	const prior = await read({ ctx, headers })
	const tasks = [],
		writes = []
	p.on('request', (r) => {
		if (r.method() === 'GET' && new URL(r.url()).pathname.includes('/tasks'))
			tasks.push(new URL(r.url()).pathname)
		if (r.method() === 'PATCH' && r.url() === setting) writes.push(r.postDataJSON())
	})
	const wait = () => p.waitForResponse((r) => r.request().method() === 'PATCH' && r.url() === setting)
	async function drag(by, cancel = false) {
		const box = await rail.boundingBox()
		const x = box.x + box.width - 2,
			y = box.y + box.height / 2
		await p.mouse.move(x, y)
		await p.mouse.down()
		await p.mouse.move(x + by, y, { steps: 10 })
		if (cancel) await p.keyboard.press('Escape')
		await p.mouse.up()
	}
	await p.waitForTimeout(500)
	tasks.length = 0
	const changed = wait()
	await drag(100)
	assert.ok((await changed).ok())
	await p.waitForTimeout(1500)
	assert.deepEqual(tasks, [])
	assert.equal(await width(), initial + 100)
	const resized = await width()
	assert.deepEqual(writes, [{ frontend_settings: { sidebar_width: resized } }])
	const current = await read({ ctx, headers })
	assert.equal(current.sidebar_width, resized)
	for (const [k, v] of Object.entries(prior ?? {})) if (k !== 'sidebar_width') assert.deepEqual(current[k], v)
	await p.reload()
	await expect(grip).toBeVisible({ timeout: 15000 })
	assert.equal(await width(), resized)
	await drag(-50, true)
	assert.equal(await width(), resized)
	await p.screenshot({ path: folder + '/1280-resize.png', animations: 'disabled' })
	await grip.press('Home')
	await expect(grip).toHaveAttribute('aria-valuenow', '200')
	await grip.press('End')
	await expect(grip).toHaveAttribute('aria-valuenow', '500')
	const keyboard = wait()
	await grip.press('ArrowLeft')
	await grip.press('ArrowLeft')
	await grip.press('ArrowRight')
	assert.ok((await keyboard).ok())
	assert.equal(await width(), 484)
	assert.equal(writes.length, 2)
	await p.route(setting, (route) => route.fulfill({ status: 503, body: '{}' }), { times: 1 })
	await grip.press('Enter')
	await expect(p.getByText('Sidebar width not saved', { exact: false })).toBeVisible()
	assert.equal(await width(), 245)
	const retry = wait()
	await p.getByRole('button', { name: 'Retry', exact: true }).click()
	assert.ok((await retry).ok())
	await expect(p.getByText('Sidebar width not saved', { exact: false })).toHaveCount(0)
	await toggle.click()
	await expect(grip).toHaveCount(0)
	await toggle.click()
	await expect(grip).toHaveAttribute('aria-valuenow', '245')
	await p.setViewportSize({ width: 375, height: 667 })
	await expect(grip).toHaveCount(0)
	assert.equal(await p.locator('[aria-controls=rail][role=slider]').count(), 0)
	const visitor = await account(1280, 'visitor', 720)
	assert.notEqual((await read(visitor))?.sidebar_width, 245)
	await visitor.ctx.close()
	console.log(
		'PASS',
		engine,
		{ initial, resized, requestsDuringResize: 0, writes: writes.length },
		'server echo, reload, identity, keyboard, Escape, retry, mobile',
	)
	await ctx.close()
}

try {
	await run()
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
