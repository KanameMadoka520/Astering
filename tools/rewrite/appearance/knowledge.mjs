/** Read-only navigation after disposable fixture construction. Candidate DB only. */
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'

const { LAB_ORIGIN: base, ENGINE = 'chromium' } = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && process.env.DATABASE_URL?.endsWith('/candidate'))
const browserType = { chromium, firefox, webkit }[ENGINE]
assert.ok(browserType)
const expect = baseExpect.configure({ timeout: 15000 })
const profile = {
	username: 'studio' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
const out = process.env.ALBUM_EVIDENCE ?? mkdtempSync('/tmp/astering-knowledge-')
mkdirSync(out, { recursive: true })
let token
async function api(url, body, method = 'POST') {
	const res = await fetch(base + '/api/v2' + url, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
		redirect: 'error',
		body: body ? JSON.stringify(body) : undefined,
	})
	assert.ok(res.ok, 'Fixture ' + url + ' ' + res.status)
	if (res.status !== 204) return res.json()
}
async function fixture() {
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(profile) })
	token = (await api('/login', profile)).token
	await api(
		'/user/settings/general',
		{ language: 'en', frontend_settings: { color_schema: 'stars' } },
		'PATCH',
	)
	const space = await api('/compass/spaces', {
		title: 'Coastal field guide',
		theme: 'nebula',
		motto: 'Take the long way home.',
		introduction: '<p>Notes from the lighthouse.</p>',
	})
	const path = '/compass/spaces/' + space.id
	for (const [kind, title, quote] of [
		['vision', 'Light on the horizon', 'Protect a little time to follow an unfamiliar path.'],
		['action', 'Follow the sun', 'Walk the east ridge before the first light arrives.'],
		['note', 'After the winter storm', 'The sea froze in thin concentric arcs around the docks.'],
		['memory', 'December, by the lantern', 'Clouds hung low over the bay.'],
		['principle', 'A change of direction', 'Notice, question, verify.'],
	]) {
		await api(path + '/entries', {
			title,
			kind,
			quote,
			pinned: kind === 'vision',
			theme: 'inherit',
			state: 'active',
			category: 'Field work',
			tags: ['coast', 'journal'],
			content: '<p>' + quote + '</p>',
		})
	}
	const story =
		'First light came slowly over the horizon. Across the inlet, two lights moved like planets in a sky held still by winter.'
	const chapter = '## The crossing\n\n' + story + '\n\n'
	for (const [title, content] of [
		['December diary', 'Packed warm gloves, two notebooks, and a map of the islands.'],
		['The light keeper', 'One last view of the turn in the road.'],
		['A second reading', 'A note about direction and the cost of changing course.'],
	])
		await api('/notes', { title, content })
	const article = await api('/notes', {
		title: 'North shore, before sunrise',
		content: chapter.repeat(500) + 'Last words.',
		pinned: true,
	})
	const day = (n) => new Date(Date.now() + n * 86400000 + 8 * 3600000).toISOString().slice(0, 10)
	const project = await api('/projects', { title: 'Never show this title' })
	await api('/projects/' + project.id + '/tasks', {
		title: 'Never show this task',
		start_date: day(8) + 'T23:59:00+08:00',
		end_date: day(9) + 'T00:12:00+08:00',
	})
	const slug = 'evening-' + randomBytes(4).toString('hex')
	await api('/showcase/publish', {
		title: 'Office hours and field visits',
		slug,
		days: 31,
		custom_layout: false,
		content: '',
		tasks: [],
		weekdays: [0, 1, 2, 3, 4, 5, 6],
		start_hour: 9,
		end_hour: 19,
		projects: [{ id: project.id, alias: 'Night watch', mode: 'busy' }],
		format: 'markdown',
		intro: 'Please confirm a time before visiting.',
	})
	return { path, article, slug }
}

const browser = await browserType.launch(
	ENGINE === 'webkit' && process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {},
)
const errors = []
async function check({ path, article, slug }) {
	async function resources() {
		const requests = await page.evaluate(() =>
			performance
				.getEntriesByType('resource')
				.filter((entry) => entry.name.includes('/field-recorder-'))
				.map((entry) => (entry.name.includes('/field-recorder-sm-') ? 'compact' : 'desktop')),
		)
		return [...new Set([...artwork, ...requests])]
	}
	const context = await browser.newContext({
		locale: 'en-US',
		serviceWorkers: 'block',
		timezoneId: 'America/New_York',
		viewport: { width: 1366, height: 720 },
		reducedMotion: 'reduce',
	})
	const page = await context.newPage()
	page.setDefaultTimeout(15000)
	const artwork = []
	await page.addInitScript(() => {
		if (!navigator.connection || !Object.getOwnPropertyDescriptor(navigator, 'connection')?.configurable)
			Object.defineProperty(navigator, 'connection', {
				value: { saveData: true, effectiveType: '3g' },
				configurable: true,
			})
	})
	await context.route('**/*', async (route) => {
		const u = new URL(route.request().url())
		if (u.pathname.startsWith('/api/v2/public/')) {
			const headers = await route.request().allHeaders()
			if (headers.authorization || headers.cookie) errors.push('private headers on public projections')
		}
		if (u.origin !== base) {
			errors.push('unexpected external request')
			return route.abort()
		}
		if (u.pathname.includes('/field-recorder-'))
			artwork.push(u.pathname.includes('field-recorder-sm-') ? 'compact' : 'desktop')
		return route.continue()
	})
	page.on('pageerror', (e) => errors.push(e.name))
	async function navigate(uri, match) {
		await page.goto(base + uri)
		const login = page.locator('input[autocomplete=username]')
		await page
			.locator('input[autocomplete=username],' + match)
			.first()
			.waitFor()
		if (await login.count()) {
			await login.fill(profile.username)
			await page.locator('#password').fill(profile.password)
			await page.locator('button[type=submit]').click()
		}
		await page.locator(match).first().waitFor()
		assert.equal(await page.locator('html').getAttribute('lang'), 'en')
		if (!uri.startsWith('/p/')) assert.equal(await page.locator('html').getAttribute('data-tone'), 'stars')
	}
	async function size(width, height, zoom) {
		await page.setViewportSize({ width, height })
		await page.evaluate((z) => (document.documentElement.style.fontSize = z + '%'), zoom)
	}
	async function shot(name) {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(170)
		const overflow = await page.evaluate(() =>
			Array.from(
				document.querySelectorAll(
					'body,.notebook,.library,.voice,.sheet,.article,.tabs,.workspace,.toolbar,.cover,.press,.edition,.actions,.cs-page,.cs-inner,.cs header,.rail,.kind,.results,.item,.title:not(input),.publication,.calendar,.days,.tile,.entries,.switch',
				),
			)
				.filter((el) => el.clientHeight && el.scrollWidth > el.clientWidth + 1)
				.map((el) => [String(el.className).split(' ')[0], el.scrollWidth - el.clientWidth]),
		)
		console.log(name, overflow)
		if (overflow.length) errors.push(name)
		await page.screenshot({ path: out + '/' + ENGINE + '-' + name + '.png' })
	}
	const sizes = [
		[1366, 720, 150],
		[320, 640, 150],
		[390, 844, 100],
		[844, 390, 125],
		[940, 720, 100],
	]
	try {
		await navigate('/notes/' + article.id, '.article textarea')
		assert.deepEqual(await resources(), [])
		for (const [w, h, z] of sizes) {
			await size(w, h, z)
			await shot('edit-' + w)
			const more = page.getByRole('button', { name: 'More actions', exact: true })
			const target = await more.evaluate((button) => {
				const b = button.getBoundingClientRect()
				const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
				return button.contains(hit) && b.right <= document.documentElement.clientWidth + 1
			})
			if (!target) errors.push('hidden toolbar action @' + w)
			if (w === 320 && target) {
				await more.click()
				const info = page.getByRole('dialog', { name: 'Note information', exact: true })
				await expect(info).toContainText(article.title)
				await page.keyboard.press('Escape')
				await expect(info).toBeHidden()
				await expect(page.getByRole('button', { name: 'Organize', exact: true })).toBeEnabled()
				await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
			}
		}
		await page.getByRole('button', { name: 'Read', exact: true }).click()
		const next = page.getByRole('button', { name: 'Next section' })
		await next.click()
		await expect(page.locator('.read')).toContainText('Last words.')
		await navigate('/notes', '[data-note]')
		for (const [w, h, z] of sizes) {
			await size(w, h, z)
			await shot('cover-' + w)
		}
		const requests = await resources()
		console.log('cover requests', requests)
		assert.deepEqual(requests, ['compact'])
		await navigate(path, '.cs .item')
		for (const [w, h, z] of sizes) {
			await size(w, h, z)
			await page.locator('.results').evaluate((node) => {
				const list = node.closest('.cs-page')
				list.scrollTop +=
					node.getBoundingClientRect().top -
					list.getBoundingClientRect().top -
					node.previousElementSibling.offsetHeight
			})
			await shot('shelf-' + w)
		}
		await expect(page.locator('.plate use')).toHaveCount(5)
		await page.getByRole('button', { name: 'List', exact: true }).click()
		await expect(page.locator('.plate use')).toHaveCount(0)
		await navigate('/p/' + slug, '.publication')
		const week = page.locator('.publication .calendar')
		await week.getByRole('button', { name: 'Next seven days' }).click()
		const tiles = week.locator('.tile')
		for (const index of [1, 2]) {
			await tiles.nth(index).click()
			await expect(page.locator('.entries li:not(.free)')).toHaveCount(1)
			await expect(page.locator('.entries')).toContainText('23:59')
			await expect(page.locator('.entries')).toContainText('00:12')
			await expect(page.locator('.publication')).not.toContainText('Never show')
		}
		for (const [w, h, z] of sizes) {
			await size(w, h, z)
			await week.scrollIntoViewIfNeeded()
			await shot('schedule-' + w)
		}
		for (let n = 0; n < 3; n++) await week.getByRole('button', { name: 'Next seven days' }).click()
		await expect(tiles).toHaveCount(3)
		await expect(page.locator('.entries li:not(.free)')).toHaveCount(0)
	} catch (e) {
		await page.screenshot({ path: out + '/' + ENGINE + '-error.png' })
		throw e
	} finally {
		await context.close()
	}
}
let ready = false
try {
	const sample = await fixture()
	ready = true
	await check(sample)
	assert.deepEqual(errors, [])
} finally {
	if (ready) await api('/showcase/unpublish')
	await browser.close()
}
