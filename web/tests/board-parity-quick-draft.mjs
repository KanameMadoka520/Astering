import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect, request } from '@playwright/test'

const {
	LAB_ORIGIN: base, LAB_DATABASE: database, APP_EVIDENCE: folder,
	APP_VERSION: version, BOARD_FIXTURE: raw, SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const { source, view, destination, shared, shared_view: sharedView } = JSON.parse(raw)
const legacy = version === 'legacy'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })

async function actor(width) {
	const phone = width < 500
	const context = await browser.newContext({
		viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => new URL(route.request().url()).origin === base
		? route.continue()
		: route.abort())
	const login = await context.request.post(base + '/api/v2/login', { data: { username: 'reader', password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	const get = async (path) => {
		const response = await context.request.get(base + '/api/v2' + path, { headers: { Authorization: 'Bearer ' + token } })
		assert.equal(response.status(), 200, path)
		return response.json()
	}
	const { id } = await get('/user')
	const page = await context.newPage()
	await page.addInitScript(({ base, token, id }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const hint of ['auto', 'en', 'zh-CN']) localStorage.setItem('astering.ui.person.' + id + '.lang.' + hint, 'en')
	}, { base, token: legacy ? token : '', id })
	const press = (locator) => phone ? locator.tap() : locator.click()
	const shot = (name) => page.screenshot({ path: join(folder, name + '-' + width + '.png') })
	const entry = legacy
		? page.locator('.add-task-textarea')
		: page.getByRole('dialog', { name: 'New task', exact: true }).getByLabel('Task title', { exact: false })
	const open = page.getByRole('button', { name: 'New task', exact: true }).first()
	const review = legacy ? page.locator('.bulk-recovery') : page.locator('dialog.drive-ui[open]').first()
	const next = legacy ? entry : review.getByRole('textbox', { name: 'Next draft', exact: true })
	async function go(project, id) {
		await page.goto(base + `/projects/${project}/${id}`)
		const target = legacy ? entry : open
		const retry = page.getByRole('button', { name: /Reload (this )?page/ })
		await expect(target.or(retry).filter({ visible: true }).first()).toBeVisible()
		if (await retry.isVisible()) await press(retry)
		if (!legacy) await press(open)
		await expect(entry).toBeVisible()
	}
	async function submit(text, cross) {
		await entry.fill(text)
		await entry.press('Enter')
		if (!legacy) {
			if (cross) await review.getByRole('checkbox').check()
			await press(review.getByRole('button', { name: /^Create ·/ }))
		}
		await expect(review).toBeVisible()
	}
	const scopedWrites = (listener) => page.route(/\/api\/v2\/projects\/\d+\/tasks(?:\/bulk)?$/, async (route) => {
		if (route.request().method() !== 'POST') return route.continue()
		const url = new URL(route.request().url())
		return listener(route, Number(url.pathname.split('/')[4]), url.pathname.endsWith('/bulk'))
	})
	return { context, page, id, get, press, shot, entry, review, next, go, submit, scopedWrites }
}

async function drafts(width) {
	const a = await actor(width)
	const { context, page, review, entry, next, get, shot, press } = a
	const parentTitle = 'Matching parent ' + width
	const childTitle = 'Matching child ' + width
	const attempts = []
	const { promise: paused, resolve: release } = Promise.withResolvers()
	const { promise: requested, resolve: arrived } = Promise.withResolvers()
	let remote = 0
	await a.scopedWrites(async (route, project, bulk) => {
		attempts.push([project, bulk])
		if (bulk && project === destination) {
			if (++remote <= 2) return route.fulfill({ status: legacy ? 500 : 409, json: { message: 'Test pre-write refusal' } })
			arrived()
			await paused
		}
		return route.continue()
	})
	try {
		await a.go(source, view)
		const original = `${parentTitle} +Draftbook\n  ${childTitle} +Recoverybook\n${parentTitle} +Draftbook\n  ${childTitle} +Recoverybook`
		await a.submit(original, true)
		await expect(next).toBeVisible()
		await expect.poll(() => attempts.length).toBe(2)
		assert.deepEqual(attempts, [[source, true], [destination, true]])
		const initial = (await get(`/projects/${source}/tasks`)).items.filter(({ title }) => title === parentTitle)
		assert.equal(initial.length, 2)
		if (!legacy) {
			await next.fill(original)
			await expect(review.getByText('This matches the submitted batch.', { exact: false })).toBeVisible()
		}
		await next.fill(parentTitle)
		await next.press('Enter')
		assert.equal(attempts.length, 2)
		await next.fill(parentTitle)
		await shot('edit-next-before-retry')
		const retry = legacy ? review.locator('.bulk-recovery-retry') : review.getByRole('button', { name: 'Retry unfinished entries' })
		await press(retry)
		await expect.poll(() => remote).toBe(2)
		await expect(retry).not.toHaveAttribute('aria-disabled', 'true')
		await expect(next).toHaveValue(parentTitle)
		await retry.press('Enter')
		await requested
		await expect(retry).toHaveAttribute('aria-disabled', 'true')
		await retry.press('Enter')
		await next.press('Enter')
		assert.equal(attempts.length, 4)
		await next.fill(parentTitle)
		if (!legacy) {
			await next.evaluate((element) => {
				element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
				element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true }))
				element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
			})
			assert.equal(attempts.length, 4)
		}
		await expect(next).toHaveValue(parentTitle)
		await shot('edit-next-during-retry')
		release()
		await expect(review).toHaveCount(0)
		await expect(entry).toHaveValue(parentTitle)
		await expect(entry).toBeFocused()
		assert.deepEqual(attempts, [[source, true], [destination, true], [destination, true], [destination, true]])
		const sorted = (rows) => rows.sort((a, b) => a.index - b.index)
		const stored = sorted((await get(`/projects/${source}/tasks`)).items.filter(({ title }) => title === parentTitle))
		assert.deepEqual(stored.map(({ id }) => id), sorted(initial).map(({ id }) => id))
		const children = sorted((await get(`/projects/${destination}/tasks`)).items.filter(({ title }) => title === childTitle))
		assert.equal(children.length, 2)
		for (const [i, child] of children.entries()) {
			const read = await get(`/tasks/${child.id}`)
			assert.deepEqual(read.related_tasks.parenttask.map(({ id }) => id), [stored[i].id])
		}
		await entry.press('Enter')
		await expect.poll(async () => (await get(`/projects/${source}/tasks`)).items.filter(({ title }) => title === parentTitle).length).toBe(3)
		assert.deepEqual(attempts, [[source, true], [destination, true], [destination, true], [destination, true], [source, legacy]])
		await shot('next-same-name-explicitly-created')
		await page.reload()
		for (const [i, parent] of stored.entries()) {
			const child = children[i]
			if (legacy) {
				const row = page.locator(`.list-view .tasks > [data-task-id="${parent.id}"]`)
				await expect(row).toHaveAttribute('data-project-id', String(source))
				await expect(row.locator(':scope > .single-task .task-link')).toHaveText(parentTitle)
				const nested = row.locator(`.subtask-branch > [data-task-id="${child.id}"]`)
				await expect(nested).toHaveAttribute('data-project-id', String(destination))
				await expect(nested.locator('.task-link')).toHaveText(childTitle)
				await expect(nested.locator('.task-project')).toHaveText('Recoverybook')
			} else {
				const row = page.locator(`[data-row="${parent.id}"]`)
				const nested = page.locator(`[data-row="${child.id}"]`)
				await expect(row.locator('[data-open]')).toHaveText(parentTitle)
				await expect(nested.locator('[data-open]')).toHaveText(childTitle)
				await expect(nested.getByRole('button', { name: 'Recoverybook ↗', exact: true })).toBeVisible()
				assert.equal(await row.evaluate((node) => node.style.getPropertyValue('--depth')), '0')
				assert.equal(await nested.evaluate((node) => node.style.getPropertyValue('--depth')), '1')
				assert.equal(Number(await nested.getAttribute('aria-posinset')), Number(await row.getAttribute('aria-posinset')) + 1)
			}
		}
		await shot('reloaded-parent-and-child-rows')
		console.log(version, width, 'next draft survived two pre-write refusals and a delayed retry; exact parent links and source labels survived reload')
	} finally {
		release()
		await context.close()
	}
}

async function repeatedDraft() {
	const a = await actor(390)
	const { context, page, review, entry, next, get, press, shot } = a
	const text = 'Unconfirmed draft one\n  Unconfirmed draft two'
	let attempts = 0
	await a.scopedWrites(async (route, project, bulk) => {
		attempts++
		assert.equal(project, source)
		assert(bulk)
		const stored = await route.fetch()
		assert.equal(stored.status(), 201)
		return route.abort('failed')
	})
	try {
		await a.go(source, view)
		await a.submit(text, false)
		await expect(next).toBeVisible()
		await next.fill(text)
		await press(review.getByRole('button', { name: 'End recovery' }))
		const confirmation = page.getByRole('dialog', { name: 'End this recovery', exact: true })
		await expect(confirmation.getByRole('textbox')).toHaveValue(text)
		await press(confirmation.getByRole('button', { name: 'Confirm end', exact: true }))
		await expect(entry).toHaveValue(text)
		await expect(entry).toBeFocused()
		await expect(page.getByRole('dialog', { name: 'New task', exact: true }).getByText('This matches the submitted batch.', { exact: false })).toBeVisible()
		await entry.press('Enter')
		assert.equal(attempts, 1)
		const tasks = await get(`/projects/${source}/tasks`)
		assert.equal(tasks.items.filter(({ title }) => title.startsWith('Unconfirmed draft')).length, 2)
		await shot('exact-copy-not-submitted')
		console.log(version, '390 exact follow-up of unconfirmed batch cannot submit even after closing recovery')
	} finally {
		await context.close()
	}
}

async function permissionDuringRecovery() {
	const a = await actor(390)
	const { context, page, review, entry, next, get, press, shot } = a
	const independent = await request.newContext()
	const writes = []
	let denied = false
	await a.scopedWrites(async (route, project, bulk) => {
		writes.push([project, bulk])
		if (!denied && project === destination) {
			denied = true
			return route.fulfill({ status: 409, json: { message: 'Test pre-write refusal' } })
		}
		return route.continue()
	})
	try {
		const login = await independent.post(base + '/api/v2/login', { data: { username: 'editor', password } })
		assert.equal(login.status(), 200)
		const { token } = await login.json()
		const grant = async (permission) => {
			const response = await independent.put(base + `/api/v2/projects/${shared}/users/reader`, {
				headers: { Authorization: 'Bearer ' + token }, data: { permission },
			})
			assert.equal(response.status(), 200)
			assert.equal((await response.json()).permission, permission)
		}
		await a.go(shared, sharedView)
		const parentTitle = 'Shared recovery parent'
		await a.submit(parentTitle + ' +Sharedbook\n  Shared recovery child +Recoverybook', true)
		const retry = review.getByRole('button', { name: 'Retry unfinished entries' })
		await expect(retry).toHaveAttribute('aria-disabled', 'false')
		const { items } = await get(`/projects/${shared}/tasks`)
		const parent = items.find(({ title }) => title === parentTitle)
		assert(parent?.id)
		await next.fill('Keep this local draft')
		await grant(0)
		assert.equal((await get(`/projects/${shared}`)).max_permission, 0)
		const checkAccess = review.getByRole('button', { name: 'Check project access', exact: true })
		await press(await checkAccess.isVisible() ? checkAccess : retry)
		await expect(retry).toHaveAttribute('aria-disabled', 'true')
		await expect(review.getByText('Project access cannot be verified. Your local text is retained.', { exact: true })).toBeVisible()
		await expect(review.getByText('#' + parent.id, { exact: true })).toHaveCount(0)
		await expect(next).toHaveValue('Keep this local draft')
		await retry.press('Enter')
		await next.press('Enter')
		assert.deepEqual(writes, [[shared, false], [destination, false]])
		await next.fill('Keep this local draft')
		await shot('reader-keeps-next-draft')
		await grant(1)
		assert.equal((await get(`/projects/${shared}`)).max_permission, 1)
		const scopedProject = (url) => url.pathname === `/api/v2/projects/${shared}`
		const unavailable = (route) => route.request().method() === 'GET'
			? route.fulfill({ status: 503, json: { message: 'Test source availability' } })
			: route.continue()
		await page.route(scopedProject, unavailable, { times: 1 })
		const unknown = page.waitForResponse((response) => scopedProject(new URL(response.url())) && response.status() === 503)
		await press(checkAccess)
		await unknown
		await expect(retry).toHaveAttribute('aria-disabled', 'true')
		await expect(checkAccess).toBeEnabled()
		assert.deepEqual(writes, [[shared, false], [destination, false]])
		await press(checkAccess)
		await expect(retry).toHaveAttribute('aria-disabled', 'false')
		assert.deepEqual(writes, [[shared, false], [destination, false]])
		await press(retry)
		await expect(review).toHaveCount(0)
		await expect(entry).toHaveValue('Keep this local draft')
		await expect(entry).toBeFocused()
		assert.deepEqual(writes, [[shared, false], [destination, false], [destination, false]])
		console.log(version, '390 actual role downgrade paused writes, hid previous receipts and retained draft; 503 kept writes paused; regrant requires explicit retry')
	} finally {
		await independent.dispose()
		await context.close()
	}
}

try {
	for (const width of [1440, 390]) await drafts(width)
	if (!legacy) {
		await repeatedDraft()
		await permissionDuringRecovery()
	}
} finally {
	await browser.close()
}
