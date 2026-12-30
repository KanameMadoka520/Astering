import assert from 'node:assert/strict'
import { chromium, expect as baseExpect, firefox, webkit } from '@playwright/test'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE: database,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine = 'chromium',
	BROWSER_PATH: executablePath,
} = process.env
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(password && !process.env.DATABASE_URL)
const expect = baseExpect.configure({ timeout: 12_000 })
const browser = await { chromium, firefox, webkit }[engine].launch({ executablePath })
const first = '2031-11-02T05:30:45.123456Z'
const second = '2031-11-02T06:30:45.654321Z'
const due = '2031-11-02T17:00:00Z'
const relative = '2031-11-01T17:00:00Z'
const added = '2031-11-02T06:45:17Z'
const button = (scope, name) => scope.getByRole('button', { name })
const relativeDue = (r) => r.relative_to === 'due_date'
const fixed = (time) => ({ reminder: time, relative_to: '', relative_period: 0 })

async function run(width) {
	const context = await browser.newContext({
		locale: 'en-US',
		timezoneId: 'Europe/Paris',
		viewport: { width, height: width < 500 ? 844 : 900 },
		hasTouch: width < 500,
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
	})
	try {
		await context.route('**/*', (route) =>
			new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
		)
		const login = await fetch(origin + '/api/v2/login', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ username: 'mapper', password }),
			redirect: 'error',
		})
		assert.equal(login.status, 200)
		const { token } = await login.json()
		const api = async (path, method = 'GET', body, statuses = [200]) => {
			const response = await context.request.fetch(origin + '/api/v2' + path, {
				method,
				data: body,
				maxRedirects: 0,
				headers: {
					Authorization: 'Bearer ' + token,
					...(method === 'PATCH' ? { 'Content-Type': 'application/merge-patch+json' } : {}),
				},
			})
			assert.ok(statuses.includes(response.status()), `${method} ${path} returned ${response.status()}`)
			return response
		}
		await api('/user/settings/general', 'PATCH', { language: 'en', timezone: 'America/New_York' }, [200, 204, 304])
		const project = await (await api('/projects', 'POST', { title: `Reminder overlap ${width}` }, [201])).json()
		const task = await (
			await api(
				`/projects/${project.id}/tasks`,
				'POST',
				{ title: 'Night observatory', due_date: due, reminders: [fixed(first), fixed(second)] },
				[201],
			)
		).json()
		const path = `/tasks/${task.id}`
		const read = async () => (await (await api(path)).json()).reminders
		assert.deepEqual((await read()).map((r) => r.reminder), [first, second])
		const page = await context.newPage()
		page.setDefaultTimeout(12_000)
		const errors = []
		const writes = []
		page.on('pageerror', (error) => errors.push(error.name))
		page.on('request', (request) => {
			if (request.url() !== origin + '/api/v2' + path || request.method() !== 'PATCH') return
			const operations = request.postDataJSON()
			const replacement = operations.find(({ op, path }) => op === 'replace' && path === '/reminders')
			writes.push(replacement?.value)
		})
		await page.goto(origin + path)
		await page.locator('input[autocomplete=username]').fill('mapper')
		await page.locator('#password').fill(password)
		await page.locator('button[type=submit]').click()

		const edit = () => button(page, /^Edit task$/i).click()
		const dialog = page.locator('dialog[open]').last()
		const rows = dialog.locator('.remind')
		const offsets = (row) => row.getByRole('combobox', { name: /^Reminder time UTC offset / })
		const folds = rows.filter({ has: page.getByRole('combobox', { name: /^Reminder time UTC offset / }) })
		const save = button(dialog, /^Save$/i)
		async function saveAndRead() {
			const pending = page.waitForResponse(
				(r) => r.url() === origin + '/api/v2' + path && r.request().method() === 'PATCH',
			)
			await save.click()
			assert.equal((await pending).status(), 200)
			await expect(page.locator('dialog[open]')).toHaveCount(1)
			return read()
		}

		await edit()
		await expect(rows).toHaveCount(2)
		await button(dialog, /^Add reminder$/).click()
		await expect(save, 'adding a relative reminder must preserve both saved fixed offsets').toBeEnabled()
		await expect(folds).toHaveCount(2)
		await expect(offsets(folds.first())).toHaveValue('2031-11-02T05:30:45.000Z')
		await expect(offsets(folds.last())).toHaveValue('2031-11-02T06:30:45.000Z')
		const withRelative = await saveAndRead()
		assert.deepEqual(writes[0].filter((r) => !r.relative_to), [fixed(first), fixed(second)])
		assert.deepEqual(withRelative.map((r) => r.reminder), [relative, first, second])
		assert.equal(withRelative.find(relativeDue).relative_period, -86400)

		await edit()
		await expect(offsets(folds.first())).toHaveValue('2031-11-02T05:30:45.000Z')
		await button(folds.first(), /^Delete reminder /).click()
		await expect(folds).toHaveCount(1)
		await expect(offsets(folds.first())).toHaveValue('2031-11-02T06:30:45.000Z')
		await button(dialog, /^Add reminder$/).click()
		const newRow = rows.last()
		await newRow.getByRole('combobox', { name: /^Reminder type / }).selectOption('')
		const time = newRow.getByLabel('Reminder time', { exact: true })
		await time.fill('2031-03-09T02:05:17')
		await expect(newRow.getByText('This local time does not exist.')).toBeVisible()
		await expect(save).toBeDisabled()
		await time.fill('2031-11-02T01:45:17')
		const choice = offsets(newRow)
		await expect(choice).toHaveValue('')
		await expect(choice.locator('option').nth(1)).toHaveText(/01:45:17.*GMT[-−]4/)
		await expect(choice.locator('option').nth(2)).toHaveText(/01:45:17.*GMT[-−]5/)
		await expect(save).toBeDisabled()
		await choice.selectOption('2031-11-02T06:45:17.000Z')
		const final = await saveAndRead()
		assert.deepEqual(final.map((r) => r.reminder), [relative, second, added])
		assert.deepEqual(writes[1].filter((r) => !r.relative_to), [
			fixed(second),
			fixed('2031-11-02T06:45:17.000Z'),
		])
		assert.deepEqual(errors, [])
		assert.equal(writes.length, 2)
		console.log(engine, width, 'retained both offsets, removed the first occurrence and chose a new offset')
	} finally {
		await context.close()
	}
}

try {
	for (const width of [1440, 390]) await run(width)
} finally {
	await browser.close()
}
