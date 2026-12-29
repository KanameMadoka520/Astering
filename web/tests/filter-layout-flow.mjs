import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	APP_EVIDENCE: folder,
	APP_VERSION: version,
	SYNTHETIC_LAB_LOGIN: password,
	BROWSER_PATH: executablePath,
	FILTER_LAYOUT_WIDTH,
	FILTER_LAYOUT_OBSERVE,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const observe = FILTER_LAYOUT_OBSERVE === '1'
const width = Number(FILTER_LAYOUT_WIDTH)
const api = base + '/api/v2'
const browser = await chromium.launch({ executablePath })
const filterTitle = 'Open work in two projects'
const viewTitle = 'Personal triage table'
const revisedTitle = 'Personal triage by project'
const firstTitle = 'Triage item from first project'
const secondTitle = 'Triage item from second project'
const excludedTitle = 'Resolved item outside triage'
let activePage

async function actor(username) {
	const context = await browser.newContext({
		viewport: { width, height: 900 },
		hasTouch: width < 500,
		isMobile: width < 500,
		locale: 'en-US',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	const login = await context.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	await login.dispose()
	const headers = { Authorization: 'Bearer ' + token }
	async function request(path, method = 'GET', data, status = 200) {
		const response = await context.request.fetch(api + path, { method, headers, data })
		try {
			assert.ok([status].flat().includes(response.status()), method + ' ' + path + ' ' + response.status())
			return response.ok() && response.status() !== 204 ? await response.json() : undefined
		} finally {
			await response.dispose()
		}
	}
	const { id } = await request('/user')
	const page = await context.newPage()
	page.setDefaultTimeout(7500)
	await page.addInitScript(
		({ base, token, id }) => {
			localStorage.setItem('API_URL', base)
			if (token) localStorage.setItem('token', token)
			for (const hint of ['auto', 'en', 'zh-CN'])
				localStorage.setItem('astering.ui.person.' + id + '.lang.' + hint, 'en')
		},
		{ base, token: legacy ? token : '', id },
	)
	activePage = page
	return { context, page, request }
}

async function fixture(owner) {
	const { request } = owner
	const a = await request('/projects', 'POST', { title: 'Triage first project' }, 201)
	await request('/projects/' + a.id + '/tasks', 'POST', { title: firstTitle }, 201)
	const teammate = await actor('editor')
	const b = await teammate.request('/projects', 'POST', { title: 'Triage second project' }, 201)
	await teammate.request('/projects/' + b.id + '/tasks', 'POST', { title: secondTitle }, 201)
	await teammate.request('/projects/' + b.id + '/tasks', 'POST', { title: excludedTitle, done: true }, 201)
	await teammate.request('/projects/' + b.id + '/users', 'POST', { username: 'reader', permission: 0 }, [200, 201])
	await teammate.context.close()
	activePage = owner.page
	const saved = await request(
		'/filters',
		'POST',
		{ title: filterTitle, filters: { filter: `(project = ${a.id} || project = ${b.id}) && done = false` } },
		201,
	)
	return '/projects/' + (-saved.id - 1)
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
async function open(page, url, anchor) {
	await page.goto(base + url)
	const retry = page.getByRole('button', { name: /^(Retry|Reload (this )?page)$/ })
	await expect(anchor.or(retry).filter({ visible: true }).first()).toBeVisible()
	if (await retry.isVisible()) await retry.click()
	await expect(anchor).toBeVisible()
}

async function readView(actor, path, title = viewTitle) {
	const project = await actor.request(path)
	const view = project.views.find((item) => item.title === title)
	assert.equal(view?.view_kind, 'table')
	assert.equal(view?.project_id, project.id)
	return view
}

async function verifyPrivate(path, title) {
	const other = await actor('editor')
	await other.request(path + '/views', 'GET', undefined, [403, 404])
	await other.request(path + '/views', 'POST', { title: 'Unauthorized view', view_kind: 'table' }, [403, 404])
	if (!legacy && !observe) {
		const denied = other.page.getByText(
			/Page not found|No access|does not have access|not available|not found|permission/i,
		)
		await open(other.page, path + '/settings/views', denied.first())
		await expect(other.page.locator('main')).not.toContainText(filterTitle)
		await expect(other.page.locator('main')).not.toContainText(title)
		await expect(button(other.page, 'New view')).toHaveCount(0)
	}
	await other.context.close()
}

async function manageViews(owner, path) {
	const { page, request } = owner
	const manage = button(page, 'Manage views')
	const list = page.getByRole('heading', { name: /^Manage views/ })
	const name = page.getByLabel('View name', { exact: true })
	const layout = () => request(path)
	const orders = async () => (await layout()).views.map((view) => view.id)
	const status = (text) => page.getByRole('status').filter({ hasText: text })
	const writes = []
	page.on('request', (pending) => {
		if (new URL(pending.url()).pathname.startsWith('/api/v2' + path + '/views') && pending.method() !== 'GET')
			writes.push(pending.method())
	})
	await open(page, path, manage)
	await page.evaluate(() => (window.filterLayoutDocument = true))
	const initial = await orders()
	await manage.click()
	await expect(list).toBeVisible()
	assert(await page.evaluate(() => window.filterLayoutDocument))
	await button(page, 'New view').click()
	await name.fill(viewTitle)
	await button(page.locator('form .modes'), 'Table').click()
	await button(page, 'Save view').click()
	await expect(status('View saved')).toBeVisible()
	const created = await readView(owner, path)
	assert.deepEqual(await orders(), [...initial, created.id])
	await button(page, 'Move ' + viewTitle + ' up').click()
	await expect.poll(orders).toEqual([...initial.slice(0, -1), created.id, initial.at(-1)])
	await name.fill(revisedTitle)
	await button(page, 'Save view').click()
	await expect.poll(async () => (await layout()).views.find((view) => view.title === revisedTitle)?.id)
		.toBe(created.id)
	await expect(status('View saved')).toBeVisible()
	await page.screenshot({ path: join(folder, 'candidate-filter-views-saved.png') })
	await verifyPrivate(path, revisedTitle)
	activePage = page
	await button(page, 'Open view').click()
	await expect(page).toHaveURL(base + path + '/' + created.id)
	await expect(page.getByText(firstTitle, { exact: true })).toBeVisible()
	await expect(page.getByText(secondTitle, { exact: true })).toBeVisible()
	await expect(page.getByText(excludedTitle, { exact: true })).toHaveCount(0)
	const firstRow = page.getByRole('row').filter({ hasText: firstTitle })
	const secondRow = page.getByRole('row').filter({ hasText: secondTitle })
	await expect(firstRow.locator('.state')).toBeEnabled()
	await expect(secondRow.locator('.state')).toBeDisabled()
	await page.screenshot({ path: join(folder, 'candidate-filter-views-table.png') })
	await manage.click()
	await expect(page).toHaveURL(base + path + '/settings/views?view=' + created.id)
	await expect(list).toBeVisible()
	await page.goBack()
	await expect(page.getByText(secondTitle, { exact: true })).toBeVisible()
	const mask = button(page, 'Mask for screenshot')
	if (!(await mask.isVisible())) await button(page, 'Display settings').press('Enter')
	await mask.press('Enter')
	await expect(button(page, 'Exit privacy mode')).toBeVisible()
	await page.goForward()
	await expect(list).toBeVisible()
	await expect(page).toHaveTitle('Astering')
	await expect(page.locator('main')).not.toContainText(new RegExp(`${filterTitle}|${revisedTitle}`))
	await expect(name).toHaveCount(0)
	await expect(button(page, 'Delete view')).toHaveCount(0)
	await page.screenshot({ path: join(folder, 'candidate-filter-views-masked.png') })
	await button(page, 'Exit privacy mode').press('Enter')
	await expect(name).toHaveValue(revisedTitle)
	await button(page, 'Back to filter').click()
	await expect(page).toHaveURL(base + path + '/' + created.id)
	await page.reload()
	await expect(page.getByText(secondTitle, { exact: true })).toBeVisible()
	await manage.click()
	await expect(list).toBeVisible()
	await button(page, 'Delete view').click()
	const confirmation = page.getByRole('dialog')
	await expect(confirmation).toBeVisible()
	await button(confirmation, 'Cancel').click()
	await expect(confirmation).not.toBeVisible()
	assert.equal((await readView(owner, path, revisedTitle)).id, created.id)
	await button(page, 'Delete view').click()
	await button(confirmation, 'Delete permanently').click()
	await expect(status('View removed. Project tasks are intact.')).toBeVisible()
	assert.deepEqual(await orders(), initial)
	await button(page, 'Back to filter').click()
	await expect(page.getByText(firstTitle, { exact: true })).toBeVisible()
	await expect(page.getByText(secondTitle, { exact: true })).toBeVisible()
	assert.deepEqual(writes, ['POST', 'PATCH', 'PATCH', 'DELETE'])
}

try {
	const owner = await actor('reader')
	const { page } = owner
	const path = await fixture(owner)
	const address = path + '/settings/views'
	if (legacy) {
		const card = page.locator('.project-card').filter({
			has: page.getByRole('link', { name: filterTitle, exact: true }),
		})
		await open(page, '/projects', card)
		await button(card, 'Open project settings menu').click()
		await card.getByRole('link', { name: 'Views', exact: true }).click()
		await expect(page).toHaveURL(base + address)
		const create = button(page, 'Create view')
		await create.click()
		await page.locator('input#title').fill(viewTitle)
		await page.getByLabel('Kind', { exact: true }).selectOption('table')
		await page.getByText('Edit views', { exact: true }).click()
		await create.click()
		await expect(page.locator('.view-title').getByText(viewTitle, { exact: true })).toBeVisible()
		const view = await readView(owner, path)
		await page.screenshot({ path: join(folder, 'legacy-filter-views-created.png') })
		await open(page, path + '/' + view.id, page.getByText(firstTitle, { exact: true }))
		await expect(page.getByText(secondTitle, { exact: true })).toBeVisible()
		await expect(page.getByText(excludedTitle, { exact: true })).toHaveCount(0)
	} else if (observe) {
		await open(page, path, button(page, 'Edit filter'))
		await expect(button(page, 'Manage views')).toHaveCount(0)
		await open(page, address, page.getByRole('heading', { name: 'Page not found', exact: true }))
		await page.screenshot({ path: join(folder, 'candidate-filter-views-missing.png') })
		await owner.request(path + '/views', 'POST', { title: viewTitle, view_kind: 'table' }, 201)
		const view = await readView(owner, path)
		await open(page, path + '/' + view.id, page.getByText(firstTitle, { exact: true }))
		await expect(page.getByText(secondTitle, { exact: true })).toBeVisible()
		await expect(page.getByText(excludedTitle, { exact: true })).toHaveCount(0)
	} else {
		await manageViews(owner, path)
	}
	if (legacy || observe) await verifyPrivate(path, viewTitle)
	await owner.context.close()
	console.log(
		'PASS',
		version,
		width,
		'private views, real readback, two source projects and other-user rejection',
	)
} catch (error) {
	await activePage?.screenshot({ path: join(folder, 'failure.png') }).catch(() => undefined)
	throw error
} finally {
	await browser.close()
}
