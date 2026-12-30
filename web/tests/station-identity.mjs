import assert from 'node:assert/strict'
import { join } from 'node:path'
import { actor, button, expect, step, visit, witness } from './history-journey-fixture.mjs'

const output = process.env.HISTORY_EVIDENCE
const origin = process.env.LAB_ORIGIN
const observe = process.env.STATION_OBSERVE === '1'
const baseTitle = 'Coastal Survey Operations Archive'
let currentPage

async function seed(owner) {
	const records = []
	for (const [direction, identifier] of [['West', 'COAST-WEST'], ['East', 'COAST-EAST'], ['North', '']]) {
		const project = await owner.json('/projects', { title: baseTitle + ' · ' + direction, identifier, is_favorite: true })
		const path = '/projects/' + project.id
		const task = await owner.json(path + '/tasks', { title: 'Calibration ledger · ' + direction })
		await owner.json(path + '/users', { username: 'editor', permission: 0 })
		records.push({ id: project.id, path, title: project.title, code: identifier || '#' + project.id, task })
	}
	return records
}

const map = (page) => page.locator('.desk [data-terrain]')
const station = (page, project) => map(page).locator('.flag[title=' + JSON.stringify(project.title) + ']')
const primary = (page) => page.locator('.desk .date a.primary[href^="/projects/"]')
const summary = (page) => page.locator('.desk .summary a')

function luminance(color) {
	const channels = color.match(/\d+/g).slice(0, 3).map((value) => {
		const channel = Number(value) / 255
		return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
	})
	return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

async function choose(page, project, touch) {
	const flag = station(page, project)
	if (touch) await flag.tap()
	else await flag.press('Enter')
	await expect(flag).toHaveAttribute('aria-pressed', 'true')
	await expect(page).toHaveURL(new RegExp('[?&]station=' + project.id + '(&|$)'))
	await expect(summary(page)).toHaveText(project.task.title)
	await expect(primary(page)).toHaveAttribute('href', new RegExp('^' + project.path + '(/|$)'))
	if (!observe) {
		const code = primary(page).locator('.station-code')
		await expect(code).toHaveText(project.code)
		assert(await code.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), 'Selected station code was clipped')
		await expect(primary(page).locator('b')).toHaveText(await flag.locator('b').textContent())
	}
}

async function measure(page, records, name) {
	const points = await Promise.all(records.map((project) => station(page, project).evaluate((flag) => {
		const label = flag.querySelector('span')
		const number = flag.querySelector('b')
		const numberStyle = getComputedStyle(number)
		const rect = flag.getBoundingClientRect()
		return { number: number.textContent, numberColor: numberStyle.color, numberBackground: numberStyle.backgroundColor, width: rect.width, height: rect.height, visibleLabel: label?.clientWidth || 0, labelText: label?.scrollWidth || 0 }
	})))
	assert.equal(new Set(points.map((point) => point.number)).size, records.length)
	for (const point of points) {
		const [light, dark] = [luminance(point.numberColor), luminance(point.numberBackground)].sort((a, b) => b - a)
		assert((light + 0.05) / (dark + 0.05) >= 4.5, 'Station number contrast below 4.5:1')
	}
	const current = await primary(page).evaluate((link) => {
		const label = link.querySelector('.station-title') ?? link.querySelector('span')
		return { labelWidth: label.clientWidth, titleWidth: label.scrollWidth, text: link.innerText }
	})
	console.log(name, JSON.stringify({ points, current }))
}

async function journey(person, records, width, weak) {
	const { page, context } = person
	const touch = width <= 667
	if (weak) await page.addInitScript(() => {
		const connection = Object.assign(new EventTarget(), { effectiveType: '2g', saveData: true })
		Object.defineProperty(navigator, 'connection', { configurable: true, value: connection })
	})
	const folded = width === 320
	const expand = button(page, 'Show project map')
	await visit(page, '/?view=current&scope=all', folded ? expand : station(page, records[0]))
	if (folded) {
		await expect(map(page)).toHaveCount(0)
		await expand.tap()
	}
	await expect(map(page)).toHaveAttribute('data-terrain', 'static')
	await expect(map(page).locator('.flag[aria-pressed=true]')).toHaveCount(1)
	await expect(primary(page)).toHaveCount(1)
	if (weak) {
		await expect(map(page).locator('img,canvas')).toHaveCount(0)
		assert(!(await page.evaluate(() => performance.getEntriesByType('resource').some(({ name }) => /(?:engine|three[.]module|terrain[.]worker)-/.test(name)))))
	} else {
		await expect(map(page).locator('img.printed')).toHaveCount(1)
	}
	if (!observe) {
		for (const project of records) {
			const flag = station(page, project)
			const code = flag.locator('.station-code')
			await expect(code).toHaveText(project.code)
			await expect(flag).toHaveAccessibleName(new RegExp(project.code + '.*' + project.title))
			if (touch) {
				const { width, height } = await flag.boundingBox()
				assert(width >= 44 && height >= 44)
			}
			if (width <= 390) {
				await expect(code).toBeHidden()
			} else if (width === 1366) {
				await expect(code).toBeVisible()
				assert(await code.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), 'Map station code was clipped')
			}
		}
	}
	for (const [i, project] of records.entries()) {
		await choose(page, project, touch)
		if (!observe && width === 1366) {
			assert(await primary(page).locator('.station-title').evaluate((node) => node.clientWidth >= 120))
		}
		await measure(page, records, String(width) + '-' + i)
		await shot(page, width + '-station-' + i)
	}
	if (!touch) {
		const flags = map(page).locator('.flag')
		await flags.last().press('Home')
		await expect(flags.first()).toBeFocused()
		await expect(flags.first()).toHaveAttribute('aria-pressed', 'true')
		await flags.first().press('ArrowRight')
		await expect(flags.nth(1)).toBeFocused()
		await expect(flags.nth(1)).toHaveAttribute('aria-pressed', 'true')
	}
	const target = records[1]
	await choose(page, target, touch)
	if (touch) await primary(page).tap()
	else await primary(page).press('Enter')
	await expect(page.getByRole('heading', { level: 1, name: target.title, exact: true })).toBeVisible()
	await page.goBack()
	await expect(page).toHaveURL(new RegExp('[?&]station=' + target.id + '(&|$)'))
	await expect(summary(page)).toHaveText(target.task.title)
	await expect(primary(page)).toBeFocused()
	if (folded) await expand.tap()
	await expect(station(page, target)).toHaveAttribute('aria-pressed', 'true')
	await shot(page, width + '-return')
	const list = button(map(page), width === 390 ? '项目列表' : 'Project list')
	if (touch) await list.tap()
	else await list.press('Enter')
	await expect(map(page)).toHaveAttribute('data-terrain', 'list')
	await expect(map(page).locator('.directory .select')).toHaveCount(3)
	await expect(map(page).locator('.directory .select[aria-pressed=true]')).toContainText(target.title)
	if (!observe) {
		for (const source of records) {
			const row = map(page).locator('.directory .select').filter({ hasText: source.title })
			await expect(row.locator('.station-code')).toHaveText(source.code)
		}
	}
	await shot(page, width + '-directory')
	const back = button(map(page), width === 390 ? '返回地图' : 'Back to map')
	await expect(back).toBeFocused()
	if (touch) await back.tap()
	else await back.press('Enter')
	await expect(list).toBeFocused()
	await expect(station(page, target)).toHaveAttribute('aria-pressed', 'true')
	await context.close()
}

async function retainedStation(owner, records) {
	step('prepare non-favorite station')
	const title = baseTitle + ' · South'
	const { id } = await owner.json('/projects', { title, identifier: 'COAST-S' })
	const path = '/projects/' + id
	const task = await owner.json(path + '/tasks', { title: 'Calibration ledger · South' })
	const target = { title, id, task, path, code: 'COAST-S' }
	for (const width of [390, 1366]) {
		step(width + ' open retained station directly')
		const { page, context } = await actor('reader', { width })
		currentPage = page
		await visit(page, '/?view=current&scope=all', station(page, records[0]))
		await expect(station(page, target)).toHaveCount(0)
		await visit(page, '/?station=' + id + '&view=current', map(page))
		await expect(station(page, target)).toHaveAttribute('aria-pressed', 'true')
		await expect(map(page).locator('.flag')).toHaveCount(3)
		await expect(summary(page)).toHaveText(task.title)
		await expect(primary(page)).toHaveAttribute('href', new RegExp('^' + path + '(/|$)'))
		await expect(primary(page).locator('.station-code')).toHaveText(target.code)
		step(width + ' keep retained station on reload')
		await page.reload()
		await expect(summary(page)).toHaveText(task.title)
		await expect(station(page, target)).toHaveAttribute('aria-pressed', 'true')
		await shot(page, width + '-retained-station')
		step(width + ' switch away from retained station')
		await button(map(page), 'Project list').click()
		await expect(map(page).locator('.directory .select[aria-pressed=true]')).toContainText(title)
		await button(map(page), 'Back to map').click()
		const other = await map(page).locator('.flag[aria-pressed=false]').first().getAttribute('title')
		const next = records.find((p) => p.title === other)
		assert(next, 'A favourite project was expected next to the retained station')
		await choose(page, next, width === 390)
		await expect(station(page, target)).toHaveCount(0)
		step(width + ' locate retained station from project list')
		const preview = button(page, 'Preview ' + title)
		await visit(page, '/projects', preview)
		await preview.click()
		const locate = page.getByRole('link', { name: 'View open tasks in workspace', exact: true })
		await expect(locate).toHaveAttribute('href', '/?station=' + id + '&view=current')
		if (width === 390) await locate.tap()
		else await locate.press('Enter')
		await expect(station(page, target)).toHaveAttribute('aria-pressed', 'true')
		await expect(summary(page)).toHaveText(task.title)
		await page.goBack()
		await expect(preview).toBeVisible()
		await context.close()
	}
}

async function withdraw(owner, member, records) {
	step('390 open station as a project member')
	const { page } = member
	const target = records[1]
	await visit(page, '/?station=' + target.id + '&view=current', station(page, target))
	await expect(summary(page)).toHaveText(target.task.title)
	await page.evaluate(() => { window.stationIdentityDocument = true })
	const unavailable = (url) => url.pathname === '/api/v2' + target.path + '/tasks'
	let release
	let reads = 0
	const pending = new Promise((resolve) => (release = resolve))
	const temporary = async (route) => {
		reads++
		await pending
		await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' })
	}
	await page.route(unavailable, temporary)
	step('390 verify station is hidden during the access check')
	try {
		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
		await expect.poll(() => reads).toBe(1)
		await expect(station(page, target)).toHaveCount(0)
		if (!observe) {
			await expect(primary(page)).toHaveCount(0)
			await expect(map(page).locator('.flag[aria-pressed=true]')).toHaveCount(0)
			await expect(page.locator('.station-status')).toHaveText('Checking selected project…')
		}
		await shot(page, '390-checking-station')
	} finally {
		release()
	}
	step('390 handle temporary 503 and retry the station')
	const retry = button(page.locator('.agenda'), 'Retry')
	await expect(retry).toBeVisible()
	if (!observe) {
		await expect(primary(page)).toHaveCount(0)
		await expect(page.locator('.station-status')).toHaveText('Could not verify the selected project. Retry or select another station.')
	}
	await page.unroute(unavailable, temporary)
	await retry.tap()
	await expect(summary(page)).toHaveText(target.task.title)
	await expect(station(page, target)).toHaveAttribute('aria-pressed', 'true')
	assert.equal(reads, 1)
	step('390 remove access and verify the backend denial')
	const removed = await owner.request(target.path + '/users/editor', undefined, 'DELETE')
	assert(removed.ok())
	const forbidden = await member.request(target.path)
	assert([403, 404].includes(forbidden.status()))
	step('390 receive the refreshed project catalog and observe revocation')
	const catalog = page.waitForEvent('requestfinished', async (request) => {
		const url = new URL(request.url())
		if (url.origin !== origin || url.pathname !== '/api/v2/projects' || request.method() !== 'GET') return false
		return (await request.response())?.ok() ?? false
	})
	await Promise.all([
		catalog,
		page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
		expect(page.getByText('This project is no longer on the map.', { exact: true }).first()).toBeVisible(),
	])
	step('390 verify the revoked station is absent from the workspace')
	await expect(page.locator('.desk .catalog')).not.toContainText(target.title)
	await expect(station(page, target)).toHaveCount(0)
	await expect(page.locator('.desk')).not.toContainText(target.title)
	assert.equal(await page.evaluate(() => window.stationIdentityDocument), true)
	const fallback = await primary(page).count() ? await primary(page).getAttribute('href') : ''
	console.log('After denial', JSON.stringify({ previous: target.path, fallback, selected: await map(page).locator('.flag[aria-pressed=true]').count() }))
	if (!observe) {
		assert.equal(fallback, '')
		await expect(map(page).locator('.flag[aria-pressed=true]')).toHaveCount(0)
		await expect(page.locator('.desk')).not.toContainText(target.code)
		await expect(page.locator('.station-status')).toHaveText('Select a station to open its project.')
	}
	await shot(page, '390-revoked-station')
	step('390 choose an accessible station after revocation')
	await choose(page, records[0], true)
	await member.context.close()
}

await witness(async () => {
	try {
		const owner = await actor('reader')
		const records = await seed(owner)
		for (const [width, language, weak] of [[1366, 'en', false], [390, 'zh-CN', true], [320, 'en', true], [667, 'en', true]]) {
			const person = await actor('reader', { width: width === 667 ? 390 : width, language })
			currentPage = person.page
			await person.page.setViewportSize({ width, height: ({ 320: 640, 390: 844, 667: 320 })[width] ?? 900 })
			await journey(person, records, width, weak)
		}
		const member = await actor('editor', { width: 390 })
		currentPage = member.page
		await withdraw(owner, member, records)
		if (!observe) await retainedStation(owner, records)
		await owner.context.close()
		console.log(observe ? 'Original station flow captured' : 'Station identity verified')
	} catch (error) {
		console.error(error.stack || error.message)
		await currentPage?.screenshot({ path: join(output, 'failure.png') }).catch(() => undefined)
		throw error
	}
})
