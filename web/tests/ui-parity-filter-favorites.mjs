import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const field = (page) => page.locator('input[name=name]')
let activePage

async function request(actor, path, body, method = body ? 'POST' : 'GET', code) {
	const response = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	if (code) assert.equal(response.status(), code, method + ' ' + path)
	else assert.ok(response.ok(), method + ' ' + path + ' ' + response.status())
	return response.status() === 204 ? undefined : response.json()
}

async function fixture(actor, title) {
	return request(actor, '/filters', {
		title,
		description: '<p>Keep this description</p>',
		filters: { filter: 'done = false && project_id = ' + project, s: '', filter_include_nulls: false },
		is_favorite: false,
	})
}

function updates(page, path) {
	const receipt = page.waitForResponse(
		(response) => response.url() === api + path && response.request().method() === 'PATCH',
	)
	void receipt.catch(() => {})
	return receipt
}

async function desktop(actor) {
	const { p } = actor
	activePage = p
	const original = await fixture(actor, 'Morning inventory'),
		spacer = await fixture(actor, 'Station follow-up')
	const path = '/filters/' + original.id
	const virtual = '/projects/' + (-original.id - 1)
	const label = (title) => button(p, 'Favorite filter · ' + title)
	const first = () => p.locator('.filter-paper article .filter-title strong').first()
	const mutations = []
	let release,
		hold = false,
		lose = false
	await p.route(api + path, async (route) => {
		const request = route.request()
		if (request.method() !== 'PATCH') return route.continue()
		mutations.push(request.postDataJSON())
		if (hold) await new Promise((resolve) => (release = resolve))
		if (lose) {
			assert.ok((await route.fetch()).ok())
			return route.abort('failed')
		}
		return route.continue()
	})
	await p.goto(base + '/filters')
	await expect(first()).toHaveText(spacer.title)
	const toggle = label(original.title)
	await expect(toggle).toHaveAttribute('aria-pressed', 'false')
	await toggle.focus()
	hold = true
	let receipt = updates(p, path)
	try {
		await p.keyboard.press('Enter')
		await expect.poll(() => mutations.length).toBe(1)
		await expect(toggle).toHaveAttribute('aria-busy', 'true')
		await p.keyboard.press('Space')
		await p.keyboard.press('Enter')
		assert.equal(mutations.length, 1)
	} finally {
		hold = false
		release?.()
	}
	assert.equal((await receipt).status(), 200)
	await expect(toggle).toHaveAttribute('aria-pressed', 'true')
	await expect(first()).toHaveText(original.title)
	await expect(toggle).toBeFocused()
	const selected = await request(actor, path)
	assert.equal(selected.is_favorite, true)
	assert.equal(selected.description, original.description)
	assert.deepEqual(selected.filters, original.filters)
	assert.deepEqual(mutations[0], [
		{ op: 'test', path: '/updated', value: original.updated },
		{ op: 'replace', path: '/is_favorite', value: true },
	])
	await p.reload()
	await expect(toggle).toHaveAttribute('aria-pressed', 'true')
	const second = await account(1366, 'mapper', 900)
	await second.p.goto(base + virtual + '/settings/edit')
	await expect(second.p.getByRole('heading', { name: 'Edit filter' })).toBeVisible()
	await expect(field(second.p)).toHaveValue(original.title)
	await expect(second.p.getByLabel('Favorite this filter')).toBeChecked()
	const renamed = 'Revised inventory'
	await field(second.p).fill(renamed)
	receipt = updates(p, path)
	hold = true
	release = undefined
	try {
		await toggle.press('Enter')
		await expect.poll(() => mutations.length).toBe(2)
		const renamedReceipt = updates(second.p, path)
		await button(second.p, 'Save changes').click()
		assert.equal((await renamedReceipt).status(), 200)
	} finally {
		hold = false
		release?.()
	}
	assert.equal((await receipt).status(), 409)
	await expect(p.getByRole('alert')).toContainText('This filter changed elsewhere')
	assert.equal((await request(actor, path)).title, renamed)
	assert.equal((await request(actor, path)).is_favorite, true)
	await button(p, 'Refresh filters').press('Enter')
	const next = label(renamed)
	await expect(next).toHaveAttribute('aria-pressed', 'true')
	await expect(next).toBeFocused()
	receipt = updates(p, path)
	await next.press('Enter')
	assert.equal((await receipt).status(), 200)
	await expect(next).toHaveAttribute('aria-pressed', 'false')
	await p.reload()
	await expect(next).toHaveAttribute('aria-pressed', 'false')
	lose = true
	await next.press('Space')
	await expect(p.getByRole('alert')).toContainText('Could not confirm the favorite')
	assert.equal(mutations.length, 4)
	await expect(next).toHaveAttribute('aria-disabled', 'true')
	await next.press('Enter')
	assert.equal(mutations.length, 4)
	lose = false
	await button(p, 'Refresh filters').press('Enter')
	await expect(next).toHaveAttribute('aria-pressed', 'true')
	assert.equal((await request(actor, path)).is_favorite, true)
	assert.equal(mutations.length, 4)
	await p.screenshot({ path: join(folder, '1366-favorite-reconciled.png') })
	const other = await account(1366, 'visitor', 900)
	const denied = await other.ctx.request.get(api + path, { headers: other.headers })
	assert.ok([403, 404].includes(denied.status()))
	const unavailable = other.p.waitForResponse((response) => response.url() === api + path)
	await other.p.goto(base + virtual + '/settings/edit')
	assert.ok([403, 404].includes((await unavailable).status()))
	await expect(field(other.p)).toHaveCount(0)
	await expect(other.p.locator('main')).not.toContainText(renamed)
	await other.ctx.close()
	await p.goto(base + virtual + '/settings/delete')
	await expect(p.getByRole('heading', { name: 'Delete filter', exact: true })).toBeVisible()
	await expect(p.getByRole('heading', { name: renamed, exact: true })).toBeVisible()
	const deleted = p.waitForResponse(
		(response) => response.url() === api + path && response.request().method() === 'DELETE',
	)
	await button(p, 'Delete filter').click()
	assert.equal((await deleted).status(), 204)
	await expect(p).toHaveURL(base + '/filters')
	await expect(next).toHaveCount(0)
	await request(actor, path, undefined, 'GET', 404)
	assert.equal((await request(actor, '/projects/' + project)).id, project)
	await second.ctx.close()
	console.log(
		'PASS',
		engine,
		'keyboard and duplicate suppression, real concurrent rename conflict, lost receipt recovered by read, authorized negative route and delete',
	)
}

async function mobile(actor) {
	const { p } = actor
	activePage = p
	const filter = await fixture(actor, '很长的个人筛选名称，用来核对收藏和编辑操作仍可在窄屏上点按')
	const path = '/filters/' + filter.id
	const label = '收藏筛选 · ' + filter.title
	await p.goto(base + '/filters')
	const toggle = button(p, label)
	await expect(toggle).toBeInViewport({ ratio: 1 })
	const size = await toggle.boundingBox()
	assert.ok(size.width >= 44 && size.height >= 44)
	assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
	let response = updates(p, path)
	await toggle.tap()
	assert.equal((await response).status(), 200)
	await expect(toggle).toHaveAttribute('aria-pressed', 'true')
	await p.reload()
	await expect(toggle).toHaveAttribute('aria-pressed', 'true')
	response = updates(p, path)
	await toggle.tap()
	assert.equal((await response).status(), 200)
	await expect(toggle).toHaveAttribute('aria-pressed', 'false')
	await p.screenshot({ path: join(folder, '320-favorite-toggle.png') })
	console.log('PASS', engine, 320, 'tap favorites and unfavorites, 44px target and no horizontal spill')
}

try {
	await desktop(await account(1366, 'mapper', 900))
	await mobile(await account(320, 'mapper', 740))
	assert.deepEqual(errors, [])
} catch (error) {
	if (activePage) await activePage.screenshot({ path: join(folder, 'failure.png') }).catch(() => {})
	throw error
} finally {
	await browser.close()
}
