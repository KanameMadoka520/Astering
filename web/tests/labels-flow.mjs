import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'

const { origin, version, suite, output, password, probe } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
const legacy = version === 'legacy'
const expect = baseExpect.configure({ timeout: 9000 })
const browser = await chromium.launch()
const button = (root, name) => root.getByRole('button', { name, exact: true })
const taskResult = (page, task) =>
	legacy
		? page.getByText(task.title, { exact: true }).first()
		: page.locator('[data-agenda-id="' + task.id + '"]')

function verify(good, label) {
	console.log(version, good ? 'PASS' : 'OBSERVED', label)
	if (legacy || !probe) assert.ok(good, label)
}

async function actor(username, width) {
	const context = await browser.newContext({
		serviceWorkers: 'block',
		locale: 'en',
		viewport: { width, height: width < 600 ? 844 : 1000 },
		isMobile: width < 600,
		hasTouch: width < 600,
		reducedMotion: 'reduce',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		return url.origin === origin || ['data:', 'blob:'].includes(url.protocol)
			? route.continue()
			: route.abort()
	})
	const login = await context.request.post(origin + '/api/v2/login', { data: { username, password } })
	assert.equal(login.status(), 200, 'synthetic sign-in')
	const { token } = await login.json()
	assert.ok(token)
	if (legacy)
		await context.addInitScript(
			({ origin, token }) => {
				if (location.origin !== origin) return
				window.TESTING = true
				window.API_URL = origin
				localStorage.setItem('API_URL', origin)
				localStorage.setItem('token', token)
			},
			{ origin, token },
		)
	const page = await context.newPage()
	page.setDefaultTimeout(11000)
	const errors = []
	page.on('pageerror', (e) => errors.push(e.name))
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED')) {
			console.log(version, 'ERR_NETWORK_CHANGED during document or asset loading')
			errors.push('ERR_NETWORK_CHANGED')
		}
	})
	async function call(path, body, method = body === undefined ? 'GET' : 'POST', status = 200) {
		const response = await context.request.fetch(origin + '/api/v2' + path, {
			method,
			data: body,
			maxRedirects: 0,
			headers: {
				Authorization: 'Bearer ' + token,
				...(method === 'PATCH' ? { 'Content-Type': 'application/merge-patch+json' } : {}),
			},
		})
		assert.ok(
			[status].flat().includes(response.status()),
			method + ' ' + path + ' returned ' + response.status(),
		)
		return response.ok() && response.status() !== 204 ? response.json() : undefined
	}
	await call('/user/settings/general', { language: 'en' }, 'PATCH', [200, 204, 304])
	return { context, page, call, errors }
}

async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name)
}

async function fixtures(owner) {
	const project = await owner.call('/projects', { title: 'Private label journey' }, 'POST', [200, 201])
	const target = await owner.call(
		'/projects/' + project.id + '/tasks',
		{ title: 'Visible labelled open task' },
		'POST',
		[200, 201],
	)
	const ignored = await owner.call(
		'/projects/' + project.id + '/tasks',
		{ title: 'Unlabelled task stays hidden' },
		'POST',
		[200, 201],
	)
	assert.ok(target.id && ignored.id)
	return { project, target, ignored }
}

async function create(owner, name, suffix) {
	return owner.call(
		'/labels',
		{ title: name, description: '<p>Warehouse ' + suffix + '</p>', hex_color: '05858c' },
		'POST',
		[200, 201],
	)
}

async function resultFocus(locator) {
	return locator.evaluate((node) => node === document.activeElement)
}

async function index(owner) {
	const { page, call } = owner
	const { target, ignored } = await fixtures(owner)
	const group = 'Warehouse inventory '
	const seeded = []
	for (let i = 1; i <= 25; i++) seeded.push(await create(owner, group + String(i).padStart(2, '0'), i))
	const label = seeded[0]
	await call('/tasks/' + target.id + '/labels', { label_id: label.id }, 'POST', [200, 201])
	await page.goto(origin + (legacy ? '/labels' : '/labels/new'))
	if (legacy) await page.locator('a[href="/labels/new"]').first().click()
	const input = legacy
		? page.locator('#labelTitle')
		: page.getByRole('dialog').getByRole('textbox', { name: 'Name' })
	await expect(input).toBeVisible()
	const wide = suite === 'index-wide'
	if (wide) {
		const focused = await expect(input)
			.toBeFocused({ timeout: 1200 })
			.then(
				() => true,
				() => false,
			)
		verify(focused, 'new-label form focuses the name on desktop')
	} else verify(!(await resultFocus(input)), 'new-label form avoids opening the mobile keyboard')
	await input.fill('Keyboard inventory label')
	await shot(page, wide ? '01-new-label-1440' : '01-new-label-320')
	const createRequests = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/v2/labels' && request.method() === 'POST')
			createRequests.push(request)
	})
	if (!legacy) {
		for (const editing of [{ isComposing: true }, { keyCode: 229 }]) {
			await input.dispatchEvent('keydown', { key: 'Enter', ...editing })
			await expect(input).toHaveValue('Keyboard inventory label')
			assert.equal(createRequests.length, 0)
		}
	}
	const saved = page
		.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/v2/labels' &&
				response.request().method() === 'POST' &&
				response.ok(),
			{ timeout: 3000 },
		)
		.catch(() => undefined)
	await input.press('Enter')
	const byEnter = await saved
	verify(!!byEnter, 'Enter saves a label')
	if (!byEnter) {
		assert.equal(createRequests.length, 0)
		await button(page.getByRole('dialog'), 'Save').click()
	}
	await expect(page).toHaveURL(origin + '/labels')
	const [created] = (await call('/labels?q=Keyboard+inventory+label')).items
	assert.equal(created.title, 'Keyboard inventory label')
	assert.equal(createRequests.length, 1)
	verify(/^[a-f0-9]{6}$/i.test(created.hex_color ?? ''), 'a new label has a visible default color')
	if (!legacy) {
		const found = page.getByRole('searchbox', { name: 'Find labels' })
		await found.fill(group)
		await expect(page.locator('.ticket')).toHaveCount(24)
		await button(page, 'Next page').focus()
		await page.keyboard.press('Enter')
		await expect(page.locator('.ticket')).toHaveCount(1)
		await expect(button(page, seeded[24].title)).toBeVisible()
		await shot(page, wide ? '02-25th-label-1440' : '02-25th-label-320')
		await button(page, 'Previous page').click()
		await expect(button(page, label.title)).toBeVisible()
	}
	const link = page.locator('a[href="/?labels=' + label.id + '"]')
	if (!legacy && !(await link.isVisible())) {
		await button(page, label.title).click()
		await expect(page.getByRole('dialog').getByText(label.title, { exact: true })).toBeVisible()
	}
	verify(await link.isVisible(), 'label management exposes the label tasks link')
	if (await link.isVisible()) {
		await page.evaluate(() => (window.__labelNavigation = true))
		await link.click()
		assert.ok(await page.evaluate(() => window.__labelNavigation))
	} else await page.goto(origin + '/?labels=' + label.id)
	await expect(page).toHaveURL(origin + '/?labels=' + label.id)
	await expect(taskResult(page, target)).toBeVisible()
	await expect(taskResult(page, ignored)).toHaveCount(0)
	await shot(page, wide ? '03-filtered-open-tasks-1440' : '03-filtered-open-tasks-320')
	console.log(version, 'PASS label deep link shows the labelled open task only')
}

async function keyboard(owner) {
	const { page, call } = owner
	const { target } = await fixtures(owner)
	const labels = await Promise.all(['Map samples', 'Camera samples'].map((name) => create(owner, name, name)))
	await page.goto(origin + '/tasks/' + target.id)
	if (legacy)
		await page.locator('.task-view .action-buttons .button').filter({ hasText: 'Add Labels' }).click()
	else await button(page, 'Add label').click()
	const input = legacy
		? page.locator('.task-view .details.labels-list .multiselect input')
		: page.getByRole('searchbox', { name: 'Find labels' })
	const list = legacy ? page.locator('.labels-list .search-results') : page.locator('.picker .choices')
	const choices = new Map(labels.map((label) => [label.title, label.id]))
	if (!legacy && !probe) {
		await input.fill('samples')
		const candidates = list.getByRole('button')
		await expect(candidates).toHaveCount(2)
		await input.press('ArrowDown')
		await expect(candidates.first()).toBeFocused()
		await page.keyboard.press('ArrowDown')
		await expect(candidates.nth(1)).toBeFocused()
		await page.keyboard.press('Escape')
		await expect(input).toBeFocused()
	}
	const writes = []
	page.on('request', (request) => {
		if (
			new URL(request.url()).pathname === '/api/v2/tasks/' + target.id + '/labels' &&
			request.method() === 'POST'
		)
			writes.push(request.postDataJSON().label_id)
	})
	for (const name of [...choices.keys(), 'Keyboard samples']) {
		if (legacy) {
			await input.fill('')
			await input.pressSequentially(name)
		} else await input.fill(name)
		const match =
			legacy && !choices.has(name)
				? list.locator('.is-create-option').filter({ hasText: name })
				: list.getByRole(legacy ? 'option' : 'button', { name: new RegExp(name, 'i') }).first()
		await expect(match).toBeVisible()
		if (!legacy) {
			await input.dispatchEvent('keydown', { key: 'ArrowDown', keyCode: 229 })
			await expect(input).toBeFocused()
		}
		await input.press('ArrowDown')
		const moved = await expect(match)
			.toBeFocused({ timeout: 900 })
			.then(
				() => true,
				() => false,
			)
		verify(moved, 'ArrowDown focuses ' + name)
		if (moved) await page.keyboard.press('Enter')
		else await match.click()
		const attached = legacy
			? page.locator('.labels-list .input-wrapper span.tag').getByText(name, { exact: true })
			: button(page, 'Unlink label ' + name)
		await expect(attached).toBeVisible()
		verify(await resultFocus(input), 'label receipt returns focus to search')
	}
	const stored = await call('/tasks/' + target.id)
	assert.deepEqual(
		new Set(stored.labels.map((label) => label.title)),
		new Set([...choices.keys(), 'Keyboard samples']),
	)
	assert.equal(writes.length, 3)
	assert.equal(new Set(writes).size, 3)
	await shot(page, '04-keyboard-labels-390')
}

try {
	const owner = await actor('mapper', suite === 'keyboard' ? 390 : suite.endsWith('-wide') ? 1440 : 320)
	if (suite.startsWith('index')) await index(owner)
	else if (suite.startsWith('edit')) {
		const { editLabel } = await import('./labels-edit.mjs')
		await editLabel({ owner, legacy, origin, button, shot, create, fixtures, expect })
	} else await keyboard(owner)
	assert.deepEqual(owner.errors, [])
} finally {
	await browser.close()
}
