import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder, APP_VERSION: version,
	PROJECT_ENTRY_OBSERVE: observe, SYNTHETIC_LAB_LOGIN: password, BROWSER_PATH: executablePath,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const api = base + '/api/v2'
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 9000 })
const browser = await chromium.launch({ executablePath })
const remote = []

async function actor(width, username = 'reader') {
	const phone = width === 390
	const ctx = await browser.newContext({ locale: 'en-US', viewport: { width, height: 844 },
		hasTouch: phone, isMobile: phone, serviceWorkers: 'block' })
	await ctx.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		remote.push('outbound browser request')
		return route.abort()
	})
	const login = await ctx.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const send = (path, options = {}) => ctx.request.fetch(api + path, {
		...options, headers: { Authorization: 'Bearer ' + token, ...options.headers },
	})
	const who = await send('/user')
	assert.equal(who.status(), 200)
	const { id } = await who.json()
	const p = await ctx.newPage()
	p.setDefaultTimeout(9000)
	await p.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		localStorage.setItem('token', token)
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
	}, { base, token: legacy ? token : '', id })
	const press = (node) => phone ? node.tap() : node.click()
	const shot = (name) => p.screenshot({ path: join(folder, name + '-' + width + '.png') })
	return { ctx, p, send, press, shot }
}

async function ready(page, url, target) {
	await page.goto(base + url)
	if (legacy) {
		const reload = page.getByRole('button', { name: /Reload page|重新加载/ })
		await expect(target.or(reload).first()).toBeVisible()
		if (await reload.isVisible()) {
			console.log('Legacy asset recovery requested one reload')
			await reload.click()
		}
	}
	await expect(target).toBeVisible()
}

async function projects(user, title) {
	const result = await user.send('/projects?is_archived=true&per_page=50')
	assert.equal(result.status(), 200)
	const list = await result.json()
	return (Array.isArray(list) ? list : list.items).filter((row) => row.title === title)
}

const createRoute = (url) => new URL(url).pathname === '/api/v2/projects'
const save = (p) => p.waitForResponse((response) => createRoute(response.url()) && response.request().method() === 'POST')

async function creation(width) {
	const user = await actor(width)
	const { p, press, shot, send } = user
	try {
		const title = 'Unconfirmed training project ' + width
		const newProject = legacy ? p.locator('.action-buttons').getByRole('link', { name: /project/i })
			: p.getByRole('button', { name: 'New project', exact: true })
		const dialog = legacy ? p.locator('dialog[open]') : p.getByRole('dialog', { name: 'Create project', exact: true })
		const input = legacy ? p.locator('input[name=projectTitle]') : dialog.getByRole('textbox', { name: 'Name', exact: true })
		const submit = legacy ? p.getByRole('button', { name: 'Create', exact: true })
			: dialog.getByRole('button', { name: 'Create and open', exact: true })
		if (width === 1440) {
			await ready(p, '/projects', newProject)
			await press(newProject)
		} else await ready(p, '/projects/new', input)
		if (legacy) await expect(p).toHaveURL(base + '/projects/new')
		await input.fill(title)
		if (legacy) {
			const response = save(p)
			await press(submit)
			assert.equal((await response).status(), 201)
			const [created] = await projects(user, title)
			assert(created.id > 0)
			await expect(p).toHaveURL(new RegExp(`/projects/${created.id}/[0-9]+$`))
			await shot('original-created')
			console.log(version, width, 'directory or direct project form, actual creation and authorized destination PASS')
			return
		}
		let writes = 0
		let actual
		await p.route(createRoute, async (route) => {
			if (route.request().method() !== 'POST' || ++writes !== 1) return route.continue()
			const result = await route.fetch()
			assert.equal(result.status(), 201)
			actual = await result.json()
			await route.abort('failed')
		})
		await press(submit)
		await expect.poll(async () => (await projects(user, title)).length).toBe(1)
		if (observe === '1') {
			await expect(dialog.getByRole('alert')).toBeVisible()
			await expect(input).toHaveValue(title)
			await shot('old-project-can-resend')
			const repeated = save(p)
			await press(submit)
			assert.equal((await repeated).status(), 201)
			assert.equal((await projects(user, title)).length, 2)
			assert.equal(writes, 2)
			console.log(version, width, 'real creation and missing reply allowed another project with identical title')
			return
		}
		const check = dialog.getByRole('button', { name: 'Check the project list' })
		await expect(check).toBeVisible()
		await expect(submit).toHaveCount(0)
		await shot('project-awaiting-check')
		await press(dialog.getByRole('button', { name: 'Cancel', exact: true }))
		await expect(dialog).toHaveCount(0)
		await press(newProject)
		await input.fill(title)
		await press(submit)
		await expect(check).toBeVisible()
		assert.equal(writes, 1)
		let checks = 0
		await p.route(createRoute, (route) => {
			if (route.request().method() === 'GET' && ++checks === 1)
				return route.fulfill({ status: 503, json: { message: 'Temporary read failure' } })
			return route.fallback()
		})
		await press(check)
		await expect(dialog.getByRole('alert')).toContainText('Could not check the project list.')
		await press(check)
		const link = dialog.getByRole('link', { name: new RegExp(title + '.*#' + actual.id) })
		await expect(link).toBeVisible()
		const pending = user.ctx.waitForEvent('page')
		await press(link)
		const opened = await pending
		await expect(opened).toHaveURL(new RegExp(`/projects/${actual.id}/[0-9]+$`))
		await opened.close()
		assert.deepEqual((await projects(user, title)).map((row) => row.id), [actual.id])
		assert.equal(writes, 1)
		const outsider = await actor(width, 'mapper')
		assert.equal((await outsider.send('/projects/' + actual.id)).status(), 403)
		await outsider.ctx.close()
		await shot('project-checked')
		await press(dialog.getByRole('button', { name: 'Finish checking' }))
		await expect(dialog).toHaveCount(0)
		await press(newProject)
		await input.fill('New planned project ' + width)
		const newResponse = save(p)
		await press(submit)
		assert.equal((await newResponse).status(), 201)
		assert.equal(writes, 2)
		assert.equal((await projects(user, title)).length, 1)
		console.log(version, width, 'same-document reopen guarded, read failure retry, real project link and authorized new draft PASS')
	} finally {
		await user.ctx.close()
	}
}

try {
	for (const width of [1440, 390]) await creation(width)
	assert.deepEqual(remote, [])
} finally {
	await browser.close()
}
