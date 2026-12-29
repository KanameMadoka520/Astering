import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as playwrightExpect } from '@playwright/test'
import {
	base,
	browser,
	chats,
	engine,
	english,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const width = Number(process.env.ARONA_HISTORY_WIDTH)
assert.equal(engine, 'webkit')
assert.ok([320, 1440].includes(width))
const narrow = width === 320
const context = await browser.newContext({
	baseURL: base,
	locale: 'en',
	viewport: { width, height: narrow ? 800 : 885 },
	isMobile: narrow,
	hasTouch: narrow,
	reducedMotion: 'reduce',
	serviceWorkers: 'block',
})
const api = await browser.newContext({ baseURL: base, serviceWorkers: 'block' })
const page = await context.newPage()
page.setDefaultTimeout(7500)
const expect = playwrightExpect.configure({ timeout: 7500 })
const button = (name) => page.getByRole('button', { name, exact: true })
const directory = page.getByRole('complementary', { name: 'Conversations', exact: true })
const viewport = page.getByRole('region', { name: 'Conversation transcript', exact: true })
const turn = (number) => viewport.locator(`article[data-index="${number - 1}"]`)
const phases = []
const problems = []
let fixtureWarnings = 0
let phase = 'login'

async function save(name, metrics) {
	phases.push({ name, ...metrics })
	await writeFile(join(evidence, 'reader-wpe.json'), JSON.stringify({ width, phases }, null, 2) + '\n')
}
async function openDirectory() {
	const opener = button('Conversation history')
	await expect(opener).toBeVisible()
	if (!(await directory.isVisible())) await opener.click()
	await expect(directory).toBeVisible()
}
const dimensions = () =>
	viewport.evaluate((view) => ({
		top: view.scrollTop,
		max: view.scrollHeight - view.clientHeight,
		mounted: view.querySelectorAll('article').length,
		overflow: Math.max(
			view.scrollWidth - view.clientWidth,
			document.documentElement.scrollWidth - innerWidth,
		),
	}))
async function settled() {
	return viewport.evaluate(
		(view) =>
			new Promise((resolve, reject) => {
				let top = view.scrollTop
				let frames = 0
				const deadline = performance.now() + 2000
				const sample = () => {
					frames = view.scrollTop === top ? frames + 1 : 0
					top = view.scrollTop
					if (frames >= 8) resolve(top)
					else if (performance.now() > deadline) reject(new Error('Transcript scroll did not settle'))
					else requestAnimationFrame(sample)
				}
				requestAnimationFrame(sample)
			}),
	)
}
async function assertLatest() {
	await expect(turn(1000)).toBeVisible()
	await expect
		.poll(async () => {
			const { max, top } = await dimensions()
			return Math.abs(max - top)
		})
		.toBeLessThan(5)
	const { mounted, overflow } = await dimensions()
	const gap = await turn(1000).evaluate(
		(row) => row.closest('.ar-viewport').getBoundingClientRect().bottom - row.getBoundingClientRect().bottom,
	)
	assert.ok(mounted > 0 && mounted < 20)
	assert.equal(overflow, 0)
	assert.ok(Math.abs(gap) < 5)
	return { mounted, overflow, gap }
}
async function offset(number) {
	return turn(number).evaluate(
		(row) => row.getBoundingClientRect().top - row.closest('.ar-viewport').getBoundingClientRect().top,
	)
}
async function jumpAndRead(number) {
	await button('Jump to turn').click()
	await page.getByRole('spinbutton', { name: 'Turn number' }).fill(String(number))
	await button('Go').press('Enter')
	await expect(viewport).toBeFocused()
	await expect.poll(async () => Math.abs(await offset(number))).toBeLessThan(5)
	await settled()
	await viewport.evaluate((view) => {
		view.scrollTop += 32
	})
	await expect.poll(() => offset(number)).toBeLessThan(-5)
	await settled()
	return offset(number)
}
async function restoration(number, previous) {
	await expect(turn(number)).toBeVisible()
	await expect.poll(async () => Math.abs((await offset(number)) - previous)).toBeLessThan(5)
	await settled()
	const drift = Math.abs((await offset(number)) - previous)
	assert.ok(drift < 5)
	return drift
}
async function clampRace() {
	// Use the measured tape as a real native scroll surface. An extra test extent
	// leaves the mounted turns and application continued-follow logic untouched.
	const height = await viewport.locator('.ar-tape').evaluate((tape) => tape.getBoundingClientRect().height)
	const setHeight = (extra) =>
		viewport
			.locator('.ar-tape')
			.evaluate((tape, total) => tape.style.setProperty('height', `${total}px`, 'important'), height + extra)
	await setHeight(340)
	await expect
		.poll(async () => {
			const { max, top } = await dimensions()
			return max - top
		})
		.toBeLessThan(5)
	await settled()
	const { dropped, delayedGap, delayedNative } = await viewport.evaluate(
		(view, baseline) =>
			new Promise((resolve, reject) => {
				const tape = view.querySelector('.ar-tape')
				const initial = view.scrollTop
				let delayedNative = 0
				const delay = (event) => {
					if (!event.isTrusted) return
					delayedNative++
					event.stopImmediatePropagation()
				}
				const stop = () => {
					clearTimeout(timer)
					observer.disconnect()
					view.removeEventListener('scroll', delay, true)
				}
				const observer = new ResizeObserver(() => {
					const clamped = view.scrollTop
					if (initial - clamped < 150) return
					const clampGap = view.scrollHeight - view.clientHeight - clamped
					// The browser already clamped physically. Deliver the notification
					// after the next growth, which is the failing WPE event ordering.
					observer.disconnect()
					queueMicrotask(() => {
						stop()
						tape.style.setProperty('height', `${baseline + 275}px`, 'important')
						const delayedGap = view.scrollHeight - view.clientHeight - view.scrollTop
						view.dispatchEvent(new Event('scroll'))
						if (Math.abs(clampGap) > 1) reject(new Error('Browser did not clamp at the end'))
						else resolve({ dropped: initial - clamped, delayedGap, delayedNative })
					})
				})
				const timer = setTimeout(() => {
					stop()
					reject(new Error('Native clamp was not observed'))
				}, 3000)
				view.addEventListener('scroll', delay, true)
				observer.observe(tape)
				tape.style.setProperty('height', `${baseline + 110}px`, 'important')
			}),
		height,
	)
	assert.ok(dropped > 150 && delayedGap > 100 && delayedNative > 0)
	await settled()
	const { top, max } = await dimensions()
	const remaining = max - top
	await save('native clamp then growth', { dropped, delayedGap, delayedNative, remaining })
	assert.ok(Math.abs(remaining) < 5)

	await button('Manage conversation').focus()
	await page.keyboard.press('Tab')
	await expect(viewport).toBeFocused()
	await page.keyboard.press('PageUp')
	await expect.poll(async () => top - (await dimensions()).top).toBeGreaterThan(150)
	const manual = await settled()
	await setHeight(420)
	const after = await settled()
	const drift = Math.abs(after - manual)
	assert.ok(drift < 5)
	await save('PageUp leaves following after native clamp', { movement: top - manual, drift })
}

try {
	await sameOrigin(context, problems)
	page.on('pageerror', (error) => {
		// The forced resize cycle may publish a WPE observer diagnostic.
		if (
			phase === 'native scroll clamp' &&
			error.message === 'ResizeObserver loop completed with undelivered notifications.'
		) {
			fixtureWarnings++
			return
		}
		problems.push(error.name)
	})
	await english(page, users[0].uid)
	const headers = await login(api, users[0])
	await page.goto('/ai')
	await page.locator('input[autocomplete=username]').fill(users[0].username)
	await page.locator('#password').fill(users[0].password)
	await page.locator('button[type=submit]').click()
	await expect(page.locator('input[autocomplete=username]')).toBeHidden()

	phase = 'open long conversation'
	await openDirectory()
	const source = directory.locator('a[title="Atlas 2"]')
	const sourceHref = await source.getAttribute('href')
	await source.press('Enter')
	await expect(page).toHaveURL(new URL(sourceHref, base).href)
	const latest = await assertLatest()
	phase = 'Tab and PageUp'
	const before = await settled()
	await button('Manage conversation').focus()
	await page.keyboard.press('Tab')
	await expect(viewport).toBeFocused()
	await page.keyboard.press('PageUp')
	await expect.poll(async () => before - (await dimensions()).top).toBeGreaterThan(150)
	await save(phase, { ...latest, movement: before - (await settled()) })

	phase = 'search and browsing history'
	const first = await jumpAndRead(670)
	await openDirectory()
	const search = directory.getByRole('textbox', { name: 'Search conversations' })
	const matched = directory.locator('a[title="Atlas 1"]')
	async function openMatch() {
		await search.fill('北岸沉降证据')
		await expect(directory.locator('.ar-entry')).toHaveCount(1)
		const href = await matched.getAttribute('href')
		await matched.press('Enter')
		await expect(page).toHaveURL(new URL(href, base).href)
		return href
	}
	const hitHref = await openMatch()
	await assertLatest()
	const second = await jumpAndRead(501)
	const conversation = new URL(sourceHref, base).searchParams.get('chat')
	const record = `${chats}/${conversation}`
	const revision = async () => {
		const response = await api.request.get(`${record}/history-window`, { headers })
		assert.equal(response.status(), 200)
		return (await response.json()).revision
	}
	const previousRevision = await revision()
	const update = await api.request.post(`${record}/attachments`, {
		headers,
		multipart: {
			file: { name: 'history-marker.txt', mimeType: 'text/plain', buffer: Buffer.from('reader regression') },
		},
	})
	assert.ok([200, 201].includes(update.status()))
	assert.notEqual(await revision(), previousRevision)
	await page.goBack()
	await expect(page).toHaveURL(new URL(sourceHref, base).href)
	const backDrift = await restoration(670, first)
	await page.goForward()
	await expect(page).toHaveURL(new URL(hitHref, base).href)
	const forwardDrift = await restoration(501, second)
	await page.goBack()
	await expect(page).toHaveURL(new URL(sourceHref, base).href)
	await openDirectory()
	await openMatch()
	await assertLatest()
	await save(phase, { backDrift, forwardDrift })

	phase = 'native scroll clamp'
	await clampRace()
	phase = 'loopback and uncaught errors'
	const external = problems.filter((item) => item === 'external request').length
	await save(phase, { external, errors: problems.length - external, fixtureWarnings })
	assert.deepEqual(problems, [])
} catch (error) {
	// The application trace may contain private URL or input material.
	const location = error.stack?.match(/arona-reader-wpe\.mjs:\d+:\d+/)?.[0]
	console.error('Reader regression failed', phase, error.name, location ?? '')
	await save('failure', { phase, error: error.name, location })
	process.exitCode = 1
} finally {
	await api.close()
	await context.close()
	await browser.close()
}
