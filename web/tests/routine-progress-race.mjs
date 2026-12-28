import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect as playwrightExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: database,
	APP_EVIDENCE: folder,
	ROUTINE_PROGRESS_OBSERVE: observe,
	ROUTINE_PROGRESS_LEGACY: legacy,
	SYNTHETIC_LAB_LOGIN: password,
	BROWSER_PATH: executablePath,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.match(database, /^rehearsal_[0-9a-f]{12}_b$/)
assert(password && !process.env.DATABASE_URL)
const browser = await chromium.launch({ executablePath })
const expect = playwrightExpect.configure({ timeout: 10000 })
const external = []
const api = base + '/api/v2'

async function actor(width, username) {
	const phone = width === 390
	const context = await browser.newContext({
		locale: 'en-US',
		viewport: { width, height: 900 },
		timezoneId: 'Europe/Paris',
		hasTouch: phone,
		isMobile: phone,
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		external.push('outbound browser request')
		return route.abort()
	})
	// An editor without a live connection must be protected by the HTTP write itself.
	await context.routeWebSocket('**/*', (socket) => socket.close())
	const login = await context.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	async function send(path, method = 'GET', data, status = 200) {
		const response = await context.request.fetch(api + path, {
			method,
			data,
			headers: { Authorization: 'Bearer ' + token },
		})
		assert(
			[status].flat().includes(response.status()),
			method + ' ' + path + ' returned ' + response.status(),
		)
		return response.status() === 204 ? undefined : response.json()
	}
	const user = await send('/user')
	const page = await context.newPage()
	page.setDefaultTimeout(10000)
	await page.addInitScript((id) => {
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, 'en')
	}, user.id)
	const press = (node) => (phone ? node.tap() : node.click())
	return { context, page, send, press }
}

async function editor(actor, endpoint, amount) {
	const { page, press } = actor
	await page.goto(base + endpoint)
	await press(page.getByRole('button', { name: 'History & settings', exact: true }))
	const panel = page.getByRole('dialog', { name: 'Periodic check-ins' })
	const input = panel.getByRole('spinbutton', { name: 'Recorded total' })
	await input.fill(String(amount))
	const write = () => {
		const result = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/v2' + endpoint + '/routine/progress' &&
				response.request().method() === 'POST',
		)
		return press(panel.getByRole('button', { name: 'Save changes' })).then(() => result)
	}
	return { input, panel, write }
}

function observed(status, amount) {
	return {
		date: status.date,
		revision: status.revision,
		amount,
		expected_current_amount: status.current_amount,
		expected_completed_at: status.completed_at,
	}
}

async function checkConditions(a, b, path, period) {
	const command = path + '/progress'
	const empty = await a.send(path)
	assert.equal(empty.current_amount, 0)
	const reset = { date: empty.date, revision: empty.revision, amount: 0 }
	const [winner, loser] = await Promise.all([
		a.send(command, 'POST', observed(empty, 5), [200, 409]),
		b.send(command, 'POST', observed(empty, 3), [200, 409]),
	])
	const amounts = [winner.routine?.current_amount, loser.routine?.current_amount].filter(Number.isInteger)
	assert.equal(amounts.length, 1)
	const elected = await a.send(path)
	assert.equal(elected.current_amount, amounts[0])

	const next = observed(elected, 0)
	const { expected_current_amount, expected_completed_at } = next
	await a.send(command, 'POST', { ...reset, expected_current_amount }, 422)
	await a.send(command, 'POST', { ...reset, expected_completed_at }, 422)
	await a.send(command, 'POST', { ...next, revision: undefined }, 422)
	const previous = new Date(elected.date + 'T12:00:00Z')
	if (period === 'weekly') previous.setUTCDate(previous.getUTCDate() - 7)
	else previous.setUTCMonth(previous.getUTCMonth() - 1)
	await a.send(command, 'POST', { ...next, date: previous.toISOString().slice(0, 10) }, 409)
	assert.equal((await a.send(path)).current_amount, elected.current_amount)

	await a.send(command, 'POST', observed(elected, 5))
	const before = await a.send(path)
	assert.match(before.completed_at, /T\d\d:\d\d:\d\d(?:\.\d{3,9})?Z$/)
	const clear = observed(before, 0)
	await b.send(command, 'POST', clear)
	await b.send(command, 'POST', observed(await b.send(path), 5))
	const replacement = await a.send(path)
	assert.notEqual(replacement.completed_at, before.completed_at)
	await a.send(command, 'POST', clear, 409)
	assert.equal((await a.send(path)).completed_at, replacement.completed_at)
	await a.send(command, 'POST', observed(replacement, 0))
	assert.equal((await a.send(path)).current_amount, 0)
	await a.send(command, 'POST', { ...reset, amount: 2 })
	assert.equal((await a.send(path)).current_amount, 2)
	console.log(
		period,
		'one concurrent first writer, incomplete pairs and wrong period refused, re-completion protected, original request works',
	)
}

try {
	const a = await actor(1440, 'reader')
	const b = await actor(390, 'mapper')
	const project = await a.send('/projects', 'POST', { title: 'Routine progress race' }, 201)
	const projectPath = '/projects/' + project.id
	await a.send(projectPath + '/users', 'POST', { username: 'mapper', permission: 1 }, 201)
	if (legacy !== '1') {
		const info = await a.send('/info')
		assert.equal(info.routine_progress_guards === true, observe !== '1')
		if (observe !== '1') {
			const schema = await a.send('/schemas/Task-routine-progressRequest.json')
			assert.equal(schema.properties.expected_current_amount.type, 'integer')
			assert.equal(schema.properties.expected_completed_at.format, 'date-time')
			assert(!schema.required.includes('expected_current_amount'))
			assert(!schema.required.includes('expected_completed_at'))
		}
	}
	for (const period of ['weekly', 'monthly']) {
		const settings = {
			period,
			enabled: true,
			timezone: 'Asia/Kathmandu',
			revision: 0,
			week_start: 1,
			month_day: 1,
			target: 5,
			unit: 'pages',
		}
		const task = await a.send(projectPath + '/tasks', 'POST', { title: period + ' routine progress' }, 201)
		const endpoint = '/tasks/' + task.id
		const path = endpoint + '/routine'
		await a.send(path, 'PUT', settings)
		const routine = await a.send(path)
		if (legacy === '1') {
			await a.send(path + '/progress', 'POST', { date: routine.date, revision: routine.revision, amount: 5 })
			assert.equal((await a.send(path)).current_amount, 5)
			console.log(period, '.81 accepts the original date, revision and amount fields')
			continue
		}
		const staleActor = period === 'weekly' ? a : b
		const firstActor = period === 'weekly' ? b : a
		const left = await editor(staleActor, endpoint, 2)
		const right = await editor(firstActor, endpoint, 4)
		const first = await right.write()
		assert.equal(first.status(), 200)
		const latest = await a.send(path)
		assert.equal(latest.current_amount, 4)
		assert.equal(latest.revision, routine.revision)
		const stale = await left.write()
		if (observe === '1') {
			assert.equal(stale.status(), 200)
			assert.deepEqual(stale.request().postDataJSON(), {
				date: routine.date,
				revision: routine.revision,
				amount: 2,
			})
			assert.equal((await a.send(path)).current_amount, 2)
			await staleActor.page.screenshot({ path: join(folder, period + '-stale-total-written.png') })
			console.log(period, 'two real accounts, second write accepted stale total and replaced 4 with 2')
			continue
		}
		assert.equal(stale.status(), 409)
		assert.deepEqual(stale.request().postDataJSON(), observed(routine, 2))
		assert.deepEqual(first.request().postDataJSON(), observed(routine, 4))
		assert.equal((await a.send(path)).current_amount, 4)
		await expect(left.input).toHaveValue('2')
		await staleActor.page.screenshot({ path: join(folder, period + '-stale-total-retained.png') })
		const save = left.panel.getByRole('button', { name: 'Save changes', exact: true })
		await expect(save).toBeDisabled()
		const check = left.panel.getByRole('button', { name: 'Check current total', exact: true })
		let checks = 0
		await staleActor.page.route(
			(url) => new URL(url).pathname === '/api/v2' + path,
			(route) => {
				if (route.request().method() === 'GET' && ++checks === 1)
					return route.fulfill({ status: 503, json: { message: 'Temporary read failure' } })
				return route.continue()
			},
		)
		await staleActor.press(check)
		await expect(left.panel.getByRole('alert')).toContainText('Could not check the current total.')
		assert.equal(checks, 1)
		await staleActor.press(check)
		await expect(left.panel.getByText('has a saved total of 4.', { exact: false })).toBeVisible()
		await expect(left.input).toHaveValue('2')
		assert.equal((await a.send(path)).current_amount, 4)
		await staleActor.page.screenshot({ path: join(folder, period + '-checked-total.png') })
		assert.ok(await left.panel.evaluate((panel) => panel.scrollWidth <= panel.clientWidth))
		await staleActor.press(left.panel.getByRole('button', { name: 'Keep my entry and continue editing' }))
		await expect(save).toBeEnabled()
		assert.equal((await a.send(path)).current_amount, 4)
		assert.equal((await left.write()).status(), 200)
		assert.equal((await a.send(path)).current_amount, 2)
		console.log(period, 'second write refused with 409 and kept both the remote total and unsent amount')
		if (period === 'weekly') {
			const progressRoute = (url) => new URL(url).pathname === '/api/v2' + path + '/progress'
			let submitted = 0
			await a.page.route(progressRoute, async (route) => {
				assert.equal(++submitted, 1)
				const real = await route.fetch()
				assert.equal(real.status(), 200)
				await route.abort('failed')
			})
			await expect(left.panel.getByRole('status')).toContainText('Saved')
			await left.input.fill('3')
			await a.press(save)
			await expect(left.panel.getByRole('alert')).toContainText('Could not confirm this total.')
			await expect(save).toBeDisabled()
			await expect(left.input).toHaveValue('3')
			assert.equal((await a.send(path)).current_amount, 3)
			await a.press(check)
			await expect(left.panel.getByText('has a saved total of 3.', { exact: false })).toBeVisible()
			await a.press(left.panel.getByRole('button', { name: 'Keep my entry and continue editing' }))
			await expect(save).toBeDisabled()
			assert.equal(submitted, 1)
			await a.page.screenshot({ path: join(folder, 'weekly-receipt-checked.png') })
			console.log('weekly real 200 then lost browser receipt, verified through a read and no second write')
		}
		const newTask = await a.send(projectPath + '/tasks', 'POST', { title: period + ' first write' }, 201)
		const newPath = '/tasks/' + newTask.id + '/routine'
		await a.send(newPath, 'PUT', settings)
		await checkConditions(a, b, newPath, period)
		if (period === 'monthly') {
			await expect(left.panel.getByRole('status')).toContainText('Saved')
			await left.input.fill('4')
			await a.send(projectPath + '/users/mapper', 'DELETE', undefined, 204)
			assert.equal((await left.write()).status(), 403)
			await expect(save).toBeDisabled()
			await b.press(check)
			await expect(left.panel.getByRole('alert')).toContainText('progress is no longer available')
			await expect(left.panel.getByText('Your unsent total was 4.')).toBeVisible()
			await expect(left.panel.getByRole('progressbar')).toHaveCount(0)
			assert.equal((await a.send(path)).current_amount, 2)
			await b.page.screenshot({ path: join(folder, 'monthly-revoked-total.png') })
			console.log('monthly real revoked write and read refused, cached saved total hidden and input retained')
		}
	}
	assert.deepEqual(external, [])
} finally {
	await browser.close()
}
