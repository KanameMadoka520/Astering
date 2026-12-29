import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: database,
	APP_EVIDENCE: folder,
	APP_VERSION: version,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const paths = {
	u: '/tasks/by/upcoming',
	p: '/projects',
	a: '/labels',
	m: '/teams',
	o: '/',
}
const due = '2025-10-01T17:30:00Z'
const dated = 'Experience dated task'
const undated = 'Experience undated task'
const fullDay = 'Experience all-day task'
const columnBoard = 'Experience rule board'
const rules = ['First dates rule', 'Second dates rule']
let page

try {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		timezoneId: 'UTC',
		locale: 'en-US',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
	)
	const login = await context.request.post(base + '/api/v2/login', {
		data: { username: 'parity343', password },
	})
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	async function request(path, method, data, statuses = [200]) {
		const headers = { Authorization: 'Bearer ' + token }
		if (method === 'PATCH') headers['Content-Type'] = 'application/merge-patch+json'
		const response = await context.request.fetch(base + '/api/v2' + path, { method, data, headers })
		assert(statuses.includes(response.status()), `${method ?? 'GET'} ${path} returned ${response.status()}`)
		return response
	}
	const api = async (...args) => (await request(...args)).json()
	await context.addInitScript(
		({ base, token }) => {
			if (!token) return
			localStorage.setItem('API_URL', base)
			localStorage.setItem('token', token)
		},
		{ base, token: legacy ? token : '' },
	)
	page = await context.newPage()
	page.setDefaultTimeout(7500)
	async function open(path, ready) {
		await page.goto(base + path)
		const retry = page.getByRole('button', { name: /Reload (this )?page|Seite neu laden/ })
		await expect(ready.or(retry).first()).toBeVisible()
		if (await retry.isVisible()) await retry.click()
		await expect(ready).toBeVisible()
	}
	async function chord(key) {
		await page.keyboard.press('g')
		await page.keyboard.press(key)
	}
	const failed = []
	async function verify(name, check) {
		try {
			await check()
		} catch (error) {
			failed.push(name)
			console.error(name, error)
			await page
				.screenshot({ path: join(folder, name + '-failure.png'), timeout: 3000 })
				.catch(() => undefined)
		}
	}
	await verify('navigation', async () => {
		const projects = page.getByRole('link', { name: 'Projects', exact: true }).first()
		for (const [key, destination] of Object.entries(paths)) {
			const home = key !== 'o'
			const ready = legacy && home ? page.getByPlaceholder('Add a task…') : projects
			await open(home ? '/' : '/projects', ready)
			await page.evaluate(() => {
				document.activeElement?.blur()
				window.experienceDocument = true
			})
			await chord(key)
			await page.waitForURL(base + destination)
			assert(await page.evaluate(() => window.experienceDocument))
		}
		if (!legacy) {
			await page.keyboard.press('?')
			const guide = page.getByRole('dialog', { name: 'Guides' })
			await guide.getByText('Keyboard shortcuts', { exact: true }).click()
			for (const key of Object.keys(paths))
				await expect(guide.getByText('G → ' + key.toUpperCase())).toBeVisible()
			await chord('p')
			assert.equal(new URL(page.url()).pathname, '/')
			await expect(guide).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(guide).toBeHidden()
			await page.keyboard.press('g')
			await page.keyboard.press('x')
			await page.keyboard.press('p')
			assert.equal(new URL(page.url()).pathname, '/')
			console.log('Guides lists all five chords. An open guide and an unrelated key cancel navigation.')
		}
		console.log('All five destinations open in the same document.')
	})

	const { id } = await api('/projects', 'POST', { title: 'Experience project' }, [201])
	const project = '/projects/' + id
	const datedTask = await api(project + '/tasks', 'POST', { title: dated, due_date: due }, [201])
	const missingTask = await api(project + '/tasks', 'POST', { title: undated }, [201])
	await api(
		project + '/tasks',
		'POST',
		{
			title: fullDay,
			all_day: true,
			all_day_start: '2026-03-08',
			all_day_end: '2026-03-10',
		},
		[201],
	)
	const { views } = await api(project)
	const table = views.find((v) => v.view_kind === 'table')
	const filterBoard = await api(
		project + '/views',
		'POST',
		{
			title: columnBoard,
			view_kind: 'kanban',
			bucket_configuration_mode: 'filter',
			bucket_configuration: rules.map((title, i) => ({
				title,
				filter: { filter: 'due_date < now', filter_include_nulls: i === 0 },
			})),
		},
		[201],
	)
	await verify('column-filters', async () => {
		const boardPath = project + '/views/' + filterBoard.id
		const layouts = project + '/settings/views'
		const manage = page.getByRole('heading', { name: legacy ? 'Edit views' : /^Manage views/ })
		const matching = page.locator(legacy ? 'tbody tr' : '[data-view-id]').filter({ hasText: columnBoard })
		const include = page.getByRole('checkbox', { name: /include tasks.*(?:have a value|missing values)/i })
		const ruleSelector = legacy ? '.filter-bucket' : '.rule'
		const switches = page.locator(ruleSelector).getByRole('checkbox')
		const viewSwitch = include.and(page.locator(`input:not(${ruleSelector} input)`))
		const book = () => api(boardPath)
		async function edit() {
			await open(layouts, manage)
			await matching
				.getByRole('button', { name: legacy ? 'Edit this view' : columnBoard, exact: true })
				.click()
			await expect(include).toHaveCount(3)
		}
		async function chooseNulls(first, second) {
			for (const [i, checked] of [first, second].entries()) {
				const input = switches.nth(i)
				if ((await input.isChecked()) !== checked) await (legacy ? input.locator('xpath=..') : input).click()
				assert.equal(await input.isChecked(), checked)
			}
		}
		const laneTasks = async () =>
			(await api(boardPath + '/buckets/tasks')).items.map((lane) => (lane.tasks ?? []).map((task) => task.id))
		await edit()
		assert.deepEqual(
			(await book()).bucket_configuration.map((c) => c.filter.filter_include_nulls),
			[true, false],
		)
		await expect(switches.first()).toBeChecked()
		await expect(switches.nth(1)).not.toBeChecked()
		const before = await laneTasks()
		if (!legacy) {
			assert(before[0].includes(missingTask.id) && !before[1].includes(missingTask.id))
			const input = page.getByLabel('Filter 1', { exact: true })
			await input.focus()
			await chord('m')
			assert.equal(new URL(page.url()).pathname, layouts)
			await input.fill('due_date < now')
		}
		await chooseNulls(false, true)
		const [save] = await Promise.all([
			page.waitForResponse(
				(response) =>
					new URL(response.url()).pathname === '/api/v2' + boardPath &&
					['PATCH', 'PUT'].includes(response.request().method()),
			),
			page.getByRole('button', { name: legacy ? 'Save' : 'Save view', exact: true }).click(),
		])
		assert.equal(save.status(), 200)
		if (!legacy) {
			assert(
				save
					.request()
					.postDataJSON()
					.some((op) => op.op === 'test' && op.path === '/bucket_configuration'),
			)
			await expect(page.getByText('View saved', { exact: true })).toBeVisible()
		}
		const after = await laneTasks()
		assert(after.every((ids) => ids.includes(datedTask.id)))
		if (legacy) {
			// .81 retains each rule's flag but projects with the view-wide null policy.
			assert.deepEqual(
				after.map((ids) => ids.includes(missingTask.id)),
				before.map((ids) => ids.includes(missingTask.id)),
			)
		} else assert(!after[0].includes(missingTask.id) && after[1].includes(missingTask.id))
		await edit()
		await expect(viewSwitch).not.toBeChecked()
		await expect(switches.first()).not.toBeChecked()
		await expect(switches.nth(1)).toBeChecked()
		assert.deepEqual(
			(await book()).bucket_configuration.map((c) => c.filter.filter_include_nulls),
			[false, true],
		)
		await page.screenshot({ path: join(folder, 'column-filter.png') })
		console.log(
			'The rule flags persist after reload. Column membership before and after the edit:',
			before,
			after,
		)
		if (!legacy) {
			const saved = (await book()).bucket_configuration
			const name = page.getByRole('textbox', { name: 'Column name 1' })
			const saveButton = page.getByRole('button', { name: 'Save view', exact: true })
			const writes = []
			function observe(request) {
				if (new URL(request.url()).pathname === '/api/v2' + boardPath && request.method() !== 'GET') {
					writes.push(request.method())
				}
			}
			page.on('request', observe)
			await name.fill('')
			await switches.first().check()
			await expect(saveButton).toBeDisabled()
			await name.press('Enter')
			assert.deepEqual((await book()).bucket_configuration, saved)
			assert.deepEqual(writes, [])
			page.off('request', observe)
			await name.fill(rules[0])
			const filter = page.getByRole('textbox', { name: 'Filter 1' })
			await filter.fill('due_date <')
			const [invalid] = await Promise.all([
				page.waitForResponse(
					(response) =>
						new URL(response.url()).pathname === '/api/v2' + boardPath &&
						response.request().method() === 'PATCH',
				),
				saveButton.click(),
			])
			assert.equal(invalid.status(), 422)
			assert.deepEqual((await book()).bucket_configuration, saved)
			await filter.fill('due_date < now')
			await switches.first().uncheck()
			console.log(
				'An unnamed column produces no write. A malformed rule is rejected with 422 and no saved changes.',
			)
		}
	})

	const tableURL = project + '/' + table.id
	const datedRow = page.getByRole('row').filter({ hasText: dated })
	await verify('task-drawer-navigation', async () => {
		await open(tableURL, datedRow)
		await datedRow.getByRole('link', { name: dated, exact: true }).click()
		const detail = page.getByRole('heading', { name: dated, exact: true }).first()
		await expect(detail).toBeVisible()
		if (legacy) await page.evaluate(() => document.activeElement?.blur())
		else {
			const location = page.url()
			await page.getByRole('button', { name: 'Rename', exact: true }).click()
			const editor = page.getByRole('textbox', { name: 'Task title' })
			await editor.fill('Edit')
			await chord('a')
			await expect(editor).toHaveValue('Editga')
			assert.equal(page.url(), location)
			await editor.press('Escape')
			await expect(detail).toBeVisible()
			await page.locator('[data-detail-close]').focus()
		}
		await chord('a')
		await page.waitForURL(base + paths.a)
		console.log('G then A reaches Labels from an open task drawer.')
	})

	if (!legacy) {
		await verify('privacy-shortcuts', async () => {
			await open(tableURL, datedRow)
			await page.getByRole('button', { name: 'Mask for screenshot', exact: true }).click()
			const preview = page.getByRole('dialog', { name: 'Private screenshot preview', exact: true })
			const restore = preview.getByRole('button', { name: 'Restore real content', exact: true })
			await expect(restore).toBeVisible()
			await expect(page.getByText(dated, { exact: true })).toHaveCount(0)
			const location = page.url()
			await chord('p')
			assert.equal(page.url(), location)
			await expect(preview).toBeVisible()
			await restore.click()
			await expect(preview).toBeHidden()
			await expect(datedRow).toBeVisible()
			await chord('p')
			await page.waitForURL(base + paths.p)
			console.log('Privacy mode suppresses navigation chords until the user restores the view.')
		})
		await verify('signed-out-shortcuts', async () => {
			const signedOut = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' })
			try {
				await signedOut.route('**/*', (route) =>
					new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
				)
				const loginPage = await signedOut.newPage()
				await loginPage.goto(base + '/')
				const signIn = loginPage.getByRole('heading', { name: 'Sign in', exact: true })
				await expect(signIn).toBeVisible()
				await loginPage.evaluate(() => document.activeElement?.blur())
				const location = loginPage.url()
				await loginPage.keyboard.press('g')
				await loginPage.keyboard.press('p')
				await expect(signIn).toBeVisible()
				assert.equal(loginPage.url(), location)
				console.log('Signed-out visitors remain at sign-in after the G then P chord.')
			} finally {
				await signedOut.close()
			}
		})
	}

	await verify('table-dates', async () => {
		await request(
			'/user/settings/general',
			'PATCH',
			{
				language: 'de-DE',
				timezone: legacy ? 'UTC' : 'America/Los_Angeles',
				frontend_settings: { date_display: 'dd/mm/yyyy', time_format: '12h' },
			},
			[200, 204, 304],
		)
		const account = await api('/user')
		assert.equal(account.settings.language, 'de-DE')
		assert.equal(account.settings.timezone, legacy ? 'UTC' : 'America/Los_Angeles')
		assert.equal(account.settings.frontend_settings.date_display, 'dd/mm/yyyy')
		assert.equal(account.settings.frontend_settings.time_format, '12h')
		await open(tableURL, datedRow)
		await expect(page.locator('html')).toHaveAttribute('lang', 'de-DE')
		const time = datedRow.locator('time[datetime^="2025-10-01T17:30:00"]')
		await expect(time).toHaveText(legacy ? /01\/10\/2025\s+0?5:30\s*PM/i : /01\/10\/2025\s+10:30\s*AM/i)
		if (legacy) {
			await time.hover()
			const hint = page.locator('.v-popper--theme-tooltip.v-popper__popper--shown')
			await expect(hint).toContainText('Oktober')
		} else {
			await expect(time).toHaveAttribute('title', /Mittwoch.*Oktober.*10:30/)
			const allDayRow = page.getByRole('row').filter({ hasText: fullDay })
			await page.getByRole('button', { name: 'Spalten', exact: true }).click()
			const options = page.getByRole('dialog', { name: 'Spalten' })
			await options.getByRole('checkbox', { name: 'Anfangsdatum' }).check()
			await options.getByRole('checkbox', { name: 'Enddatum' }).check()
			await page.keyboard.press('Escape')
			await expect(allDayRow.locator('time[datetime="2026-03-08"]')).toHaveText('2026-03-08')
			await expect(allDayRow.locator('time[datetime="2026-03-09"]')).toHaveText('2026-03-09')
			await expect(page.getByRole('row').filter({ hasText: undated }).locator('time')).toHaveCount(0)
		}
		await page.screenshot({ path: join(folder, 'table-dates.png') })
		console.log(await time.textContent(), 'uses the account date and hour formats with a localized hint.')
	})
	assert.deepEqual(failed, [])
} catch (error) {
	await page?.screenshot({ path: join(folder, 'failure.png'), timeout: 3000 }).catch(() => undefined)
	throw error
} finally {
	await browser.close()
}
