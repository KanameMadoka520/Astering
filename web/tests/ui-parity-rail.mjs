import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
const writer = await account(1440, 'mapper', 900)
async function request(path, data, method = data ? 'POST' : 'GET') {
	const r = await writer.ctx.request.fetch(api + path, { headers: writer.headers, data, method })
	assert.ok(r.ok(), path + ' ' + r.status())
	return r.json()
}
const rows = []
for (let i = 0; i < 90; i++)
	rows.push(
		await request('/projects', {
			title: 'Flight ' + (i + 1),
			parent_project_id: i % 5 ? rows[i - (i % 5)].id : 0,
			hex_color: 'd76432',
		}),
	)
const current = rows[1],
	prior = rows[0],
	next = rows[2]
const inspect = () => request('/projects/' + current.id)
const link = base + '/projects/' + current.id
async function run({ ctx, p }, width) {
	const mobile = width < 500,
		zh = width === 320
	const press = (l) => (mobile ? l.tap() : l.click())
	if (!mobile) await p.addInitScript(() => Object.defineProperty(navigator, 'maxTouchPoints', { value: 1 }))
	const nav = p.locator('.shortcuts:visible')
	const order = nav.locator('[data-order="' + current.id + '"]')
	const item = (id) => nav.locator('[data-rail-row="' + id + '"]')
	const open = async (url) => {
		await p.goto(url)
		if (!mobile) {
			const toggle = p.getByRole('button', { name: 'Toggle sidebar' })
			await expect(toggle).toBeVisible()
			if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
		} else await press(p.getByRole('button', { name: zh ? '打开导航' : 'Open navigation' }))
		await expect(nav).toBeVisible()
	}
	await open(link)
	await expect(nav.locator('a')).toHaveCount(24)
	const color = item(current.id).locator('.swatch')
	await expect(color).toHaveCSS('background-color', 'rgb(215, 100, 50)')
	await expect(color).toHaveCSS('opacity', '1')
	await order.scrollIntoViewIfNeeded()
	const writes = []
	p.on('request', (r) => {
		if (r.method() === 'PATCH' && r.url() === api + '/projects/' + current.id) writes.push(r.postDataJSON())
	})
	const check = async (up) => {
		const ids = async () =>
			nav.locator('[data-rail-row]').evaluateAll((nodes) => nodes.map((el) => Number(el.dataset.railRow)))
		await expect
			.poll(async () => {
				const list = await ids()
				return list.indexOf(current.id) - list.indexOf(prior.id)
			})
			.toEqual(up ? -1 : 1)
		await expect(order).toHaveAttribute('aria-disabled', 'false')
		await expect(nav.getByRole('alert')).toHaveCount(0)
		const saved = await inspect()
		assert.equal(saved.parent_project_id, prior.id)
		assert.equal(saved.hex_color, 'd76432')
		assert.equal(saved.position < prior.position, up)
		assert.ok(saved.position < next.position)
		assert.deepEqual(
			writes.at(-1).map(({ op, path }) => [op, path]),
			[
				['test', '/updated'],
				['test', '/parent_project_id'],
				['replace', '/position'],
			],
		)
	}
	if (!mobile) {
		assert.equal(await p.evaluate(() => navigator.maxTouchPoints), 1)
		assert.equal(await p.evaluate(() => matchMedia('(pointer: fine)').matches), true)
		await expect(order).toHaveCSS('opacity', '0')
		await item(current.id).hover()
		await expect(order).toHaveCSS('opacity', '1')
		await expect(color).toHaveCSS('opacity', '0')
		await p.screenshot({ path: folder + '/hover.png' })
		await item(prior.id).scrollIntoViewIfNeeded()
		const a = await order.boundingBox(),
			b = await item(prior.id).boundingBox()
		await p.mouse.move(a.x + 14, a.y + 20)
		await p.mouse.down()
		await p.mouse.move(b.x + 52, b.y + 12, { steps: 10 })
		await p.mouse.up()
		await check(true)
		await order.press('ArrowDown')
		await check(false)
		await expect(order).toBeFocused()
	} else {
		await expect(order).toHaveCSS('opacity', '1')
		const a = await order.boundingBox(),
			b = await color.boundingBox()
		assert.ok(a.width >= 44 && a.height >= 44 && a.x + a.width <= b.x)
		await press(order)
		await expect(color).toHaveCSS('opacity', '1')
		await p.screenshot({ path: folder + '/touch-' + width + '.png' })
		await press(nav.getByRole('button', { name: zh ? '上移项目' : 'Move project up' }))
		await check(true)
		await open(link)
		await expect
			.poll(async () => (await item(current.id).boundingBox()).y < (await item(prior.id).boundingBox()).y)
			.toBe(true)
		await press(order)
		await press(nav.getByRole('button', { name: zh ? '下移项目' : 'Move project down' }))
		await check(false)
		await press(nav.getByRole('button', { name: zh ? '完成排序' : 'Finish reordering' }))
	}
	assert.equal(writes.length, 2)
	if (!mobile) {
		const path = '/projects/' + current.id
		const snapshot = await inspect()
		await ctx.route(api + path, async (route) => {
			if (route.request().method() === 'PATCH') {
				await request(path, { description: 'Concurrent note' }, 'PATCH')
			}
			await route.continue()
		})
		const rejected = p.waitForResponse((r) => r.url() === api + path && r.request().method() === 'PATCH')
		await order.press('ArrowUp')
		assert.equal((await rejected).status(), 409)
		await expect(nav.getByRole('alert')).toBeVisible()
		const after = await inspect()
		assert.equal(after.position, snapshot.position)
		assert.match(after.description, /Concurrent note/)
		await nav.getByRole('button', { name: 'Refresh', exact: true }).click()
		await expect(nav.getByRole('alert')).toHaveCount(0)
		console.log(engine, width, 'stale position rejected, concurrent change preserved')
	}
	const search = nav.getByRole('searchbox')
	await search.fill('Flight 89')
	await expect(nav.locator('a')).toHaveCount(1)
	await expect(nav.locator('[data-order]')).toHaveCount(0)
	await search.press('Enter')
	await expect.poll(() => new URL(p.url()).pathname.startsWith('/projects/' + rows[88].id + '/')).toBe(true)
	await open(base + '/projects/' + rows[88].id)
	await expect(nav.locator('a[aria-current="page"]')).toContainText('Flight 89')
	await press(nav.getByRole('button', { name: zh ? '上一页项目' : 'Previous projects' }))
	await expect(nav.locator('a')).toHaveCount(24)
	assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	console.log(engine, width, '90 projects in 18 groups, color, position, parent kept, paging and search OK')
	if (ctx !== writer.ctx) await ctx.close()
}
try {
	await run(writer, 1440)
	await run(await account(390, 'mapper'), 390)
	await run(await account(320, 'mapper'), 320)
	await writer.ctx.close()
	const viewer = await account(1366, 'visitor')
	const { p } = viewer
	await p.goto(base + '/projects/' + project)
	const toggle = p.getByRole('button', { name: 'Toggle sidebar' })
	await expect(toggle).toBeVisible()
	if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
	await expect(p.locator('[data-rail-row="' + project + '"] a')).toContainText('North ridge')
	await expect(p.locator('[data-order="' + project + '"]')).toHaveCount(0)
	await expect(p.locator('[data-rail-row="' + current.id + '"]')).toHaveCount(0)
	console.log(engine, 'viewer cannot reorder shared read-only project or see private rows')
	await viewer.ctx.close()
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
