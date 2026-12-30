import { chromium, firefox, webkit, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'

const { origin, evidence } = JSON.parse(readFileSync(0, 'utf-8'))
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
const old = resolve('../compat/v81/frontend/src/i18n/index.ts.txt')
const dictionaries = resolve('../assets/i18n/lang')
const codes = Array.from(
	readFileSync(old, 'utf8')
		.split('export const SUPPORTED_LOCALES = {')[1]
		.split('} as const')[0]
		.matchAll(/'([^']+)': '([^']+)'/g),
	(match) => match[1],
)
assert.equal(codes.length, 32)
const engine = process.env.ENGINE
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const dictionary = /\/assets\/([a-z]{2}-(?:[A-Z]{2}|swiss))-[-_\w]{8}\.json$/
const mobile = {
	viewport: { width: 320, height: 720 },
	hasTouch: true,
	locale: 'en',
	serviceWorkers: 'block',
}
const pageErrors = []
function watch(page) {
	page.on('pageerror', (error) => pageErrors.push(error.name))
	const requests = []
	page.on('request', (req) => {
		const tag = new URL(req.url()).pathname.match(dictionary)?.[1]
		if (tag) requests.push(tag)
	})
	return requests
}
const select = (page) => page.locator('.language-choice select')
const frenchTransfers = (page) =>
	page.evaluate(() =>
		performance
			.getEntriesByType('resource')
			.filter(({ name }) => new URL(name).pathname.startsWith('/assets/fr-FR-'))
			.map(({ transferSize, encodedBodySize }) => [transferSize, encodedBodySize]),
	)
async function verify(page, code, snapshot = false) {
	const html = page.locator('html')
	const direction = ['ar-SA', 'he-IL', 'fa-IR'].includes(code) ? 'rtl' : 'ltr'
	await expect(html).toHaveAttribute('lang', code === 'de-swiss' ? 'de-CH' : code)
	await expect(html).toHaveAttribute('dir', direction)
	await expect(select(page)).toHaveValue(code)
	const dict = JSON.parse(readFileSync(resolve(dictionaries, code + '.json'), 'utf8'))
	const text =
		code === 'zh-CN'
			? '登录'
			: code === 'en'
				? 'Sign in'
				: dict.user?.auth?.login || (code === 'zh-TW' ? '登录' : 'Sign in')
	const submit = page.locator('form button[type=submit]')
	await expect(submit).toHaveText(text)
	await expect(submit).toBeEnabled()
	const arrow = await submit.locator('svg').evaluate((node) => {
		const transform = getComputedStyle(node).transform
		return transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a
	})
	assert.equal(arrow, direction === 'rtl' ? -1 : 1, code + ' sign-in direction')
	await page.evaluate(() => document.fonts.ready)
	const width = await page.evaluate(() => {
		const box = document.querySelector('main.entry')
		return [innerWidth, document.documentElement.scrollWidth, box.clientWidth, box.scrollWidth]
	})
	assert.ok(width[0] + 1 >= width[1] && width[2] + 1 >= width[3], code + ' overflow ' + width)
	if (snapshot) await page.screenshot({ path: resolve(evidence, 'login-' + code + '.png') })
}

try {
	const page = await browser.newPage(mobile)
	const requests = watch(page)
	await page.goto(origin)
	await verify(page, 'en')
	await expect(select(page).locator('option')).toHaveCount(32)
	assert.deepEqual(requests, [])
	await select(page).selectOption('zh-CN')
	await verify(page, 'zh-CN')
	assert.deepEqual(requests, [])
	for (const tag of codes.filter((c) => !['zh-CN', 'en'].includes(c))) {
		await select(page).selectOption(tag)
		await verify(page, tag, ['fr-FR', 'ar-SA', 'he-IL', 'zh-TW', 'de-DE', 'el-GR'].includes(tag))
		assert.equal(requests.at(-1), tag)
	}
	assert.equal(requests.length, 30)
	const cold = await frenchTransfers(page)
	await page.evaluate(() => performance.clearResourceTimings())
	await select(page).selectOption('fr-FR')
	await verify(page, 'fr-FR')
	const repeated = await frenchTransfers(page)
	assert.ok(requests.slice(30).every((code) => code === 'fr-FR'))
	await page.reload()
	await verify(page, 'fr-FR')
	const reloaded = await frenchTransfers(page)
	console.log('French resource timing [transferred, encoded]', JSON.stringify({ cold, repeated, reloaded }))
	assert.ok(requests.slice(30).every((code) => code === 'fr-FR'))
	console.log('PASS 32 languages, RTL, old login labels, 320px, cold/warm requests and reload')
	await page.close()

	const race = await browser.newPage(mobile)
	watch(race)
	await race.goto(origin)
	let release
	const held = new Promise((resolve) => (release = resolve))
	await race.route('**/assets/fr-FR-*.json', async (route) => {
		await held
		await route.continue()
	})
	const first = race.waitForRequest('**/assets/fr-FR-*.json')
	await select(race).selectOption('fr-FR')
	await first
	await select(race).selectOption('ar-SA')
	await verify(race, 'ar-SA')
	const late = race.waitForResponse('**/assets/fr-FR-*.json')
	release()
	await (await late).finished()
	await race.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
	)
	await verify(race, 'ar-SA')
	await race.close()
	console.log('PASS a slower previous choice cannot replace the current one')

	const failed = await browser.newPage(mobile)
	const failures = watch(failed)
	await failed.route('**/assets/fr-FR-*.json', (route) => route.abort('failed'), { times: 1 })
	await failed.goto(origin)
	await select(failed).selectOption('fr-FR')
	await expect(failed.locator('form button[type=submit]')).toBeEnabled()
	await expect(failed.locator('html')).toHaveAttribute('lang', 'en')
	await failed.getByRole('button', { name: 'Retry language download' }).click({ timeout: 5000 })
	await verify(failed, 'fr-FR')
	assert.deepEqual(failures, ['fr-FR', 'fr-FR'])
	assert.deepEqual(pageErrors, [])
	console.log('PASS login remains usable offline, explicit retry downloads only the missing language')
} finally {
	await browser.close()
}
