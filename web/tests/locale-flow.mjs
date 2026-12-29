import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { base, call, expect, flow, protect, response, users } from './sharing-flow-lab.mjs'

const localeCodes =
	'en de-DE de-swiss ru-RU fr-FR vi-VN it-IT cs-CZ pl-PL nl-NL pt-PT zh-CN zh-TW no-NO es-ES da-DK ja-JP hu-HU ar-SA fa-IR sl-SI pt-BR hr-HR uk-UA lt-LT bg-BG ko-KR tr-TR fi-FI he-IL sv-SE el-GR'.split(
		' ',
	)
const deviceLocale = 'de-DE'
const savedLocale = 'it-IT'
const fallback = { switch: /^(Remember and switch|记住此账号并切换|記住此帳號並切換)$/ }
const userDirectory = new URL('../../frontend/src/i18n/lang/', import.meta.url)
const catalogs = Object.fromEntries(
	await Promise.all(
		[deviceLocale, savedLocale, ...users.map((user) => user.language)].map(async (code) => [
			code,
			JSON.parse(await readFile(new URL(code + '.json', userDirectory), 'utf8')),
		]),
	),
)
const catalog = (locale) => catalogs[locale]
for (const user of users) protect(user.username)
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const identity = (page) => page.locator('button.action.identity')

await flow('authenticated locale persistence and remembered account isolation', async (context) => {
	const actor = await context(390, undefined, deviceLocale)
	const { page, client } = actor
	const html = page.locator('html')
	const username = page.locator('input[autocomplete=username]')
	const localeChoice = page.locator('.language-choice select')
	const direction = (locale) => (locale === 'ar-SA' ? 'rtl' : 'ltr')
	const checkDocument = async (locale) => {
		await expect(html).toHaveAttribute('lang', locale)
		await expect(html).toHaveAttribute('dir', direction(locale))
	}
	const tokenProfile = async (reply, user, locale) => {
		assert.equal(reply.status(), 200)
		const headers = { Authorization: 'Bearer ' + protect((await reply.json()).token) }
		const current = await call(client, '/user', { headers })
		assert.equal(current.id, user.uid)
		assert.equal(current.settings.language, locale)
		return headers
	}
	async function remember() {
		await identity(page).click()
		await expect(localeChoice).toBeVisible()
		await button(page, fallback.switch).click()
		await expect(username).toBeVisible()
		await checkDocument(deviceLocale)
	}
	async function signIn(user) {
		await expect(username).toBeVisible()
		await username.fill(user.username)
		await page.locator('input[autocomplete=current-password]').fill(user.password)
		const ready = response(page, 'POST', '/api/v2/login')
		await username.locator('xpath=ancestor::form').locator('button[type=submit]').click()
		const headers = await tokenProfile(await ready, user, user.language)
		await expect(identity(page)).toBeVisible()
		return headers
	}
	async function chooseRemembered(user, locale) {
		await expect(username).toBeVisible()
		const ready = response(page, 'POST', '/api/v2/user/account-sessions/switch')
		await button(page.locator('.remember'), user.name).click()
		await tokenProfile(await ready, user, locale)
		await expect(identity(page)).toBeVisible()
	}
	async function dashboard(locale) {
		await page.goto('/')
		await checkDocument(locale)
		await expect(
			page.getByRole('heading', { level: 1, name: catalog(locale).navigation.overview, exact: true }),
		).toBeVisible()
	}
	async function projectIsolation(user, locale) {
		await page.goto('/projects')
		await checkDocument(locale)
		await expect(page.getByText(user.private_title, { exact: true }).first()).toBeVisible()
		for (const other of users.filter((entry) => entry.uid !== user.uid)) {
			await expect(page.getByText(other.private_title, { exact: true })).toHaveCount(0)
		}
	}
	async function projectAndLink(user, locale) {
		const project = '/projects/' + user.project
		const strings = catalog(locale).project.share
		await page.goto(project + '/info')
		await checkDocument(locale)
		await expect(page.getByRole('heading', { level: 1, name: 'Projects', exact: true })).toBeVisible()
		await page.goto(project + '/settings/share')
		await checkDocument(locale)
		const sharing = page.locator('.sharing-sheet')
		await expect(sharing.getByRole('heading', { name: strings.header, level: 1, exact: true })).toBeVisible()
		await expect(sharing.locator('.return-project')).toHaveText('Projects')
		await expect(sharing.locator('.owner .row-name')).toHaveText(user.name)
		await button(sharing, strings.links.title).click()
		await expect(
			sharing.getByRole('heading', { name: strings.links.title, level: 2, exact: true }),
		).toBeVisible()
		await expect(sharing.locator('.sharing-record .sharing-person strong')).toHaveText('Share Links')
		await actor.screenshot(locale + '-sharing')
	}

	const [french, traditional, arabic] = users
	await page.goto('/login')
	assert.equal(await page.evaluate(() => navigator.language), deviceLocale)
	await checkDocument(deviceLocale)
	await expect(localeChoice).toHaveValue(deviceLocale)
	const frenchHeaders = await signIn(french)
	await dashboard(french.language)
	await projectIsolation(french, french.language)
	await projectAndLink(french, french.language)

	await page.goto('/user/settings/general')
	await checkDocument(french.language)
	const localeSelect = page
		.locator('main select')
		.filter({ has: page.locator('option[value="de-swiss"]') })
		.first()
	await expect(localeSelect).toHaveValue(french.language)
	await expect(localeSelect.locator('option')).toHaveCount(32)
	assert.deepEqual(
		(
			await localeSelect.locator('option').evaluateAll((choices) => choices.map((choice) => choice.value))
		).sort(),
		[...localeCodes].sort(),
	)
	const save = page.locator('.commit button.action.solid')
	await expect(save).toHaveText(catalog(french.language).misc.save)
	await localeSelect.selectOption(savedLocale)
	const patched = response(page, 'PATCH', '/api/v2/user/settings/general')
	await save.click()
	const written = await patched
	assert.ok([200, 204].includes(written.status()))
	assert.equal(written.request().postDataJSON().language, savedLocale)
	await checkDocument(savedLocale)
	const own = await call(client, '/user', { headers: frenchHeaders })
	assert.equal(own.settings.language, savedLocale)
	await page.reload()
	await checkDocument(savedLocale)
	await expect(localeSelect).toHaveValue(savedLocale)
	await actor.screenshot(savedLocale + '-settings-saved')
	await dashboard(savedLocale)

	await remember()
	await signIn(traditional)
	await dashboard(traditional.language)
	await projectIsolation(traditional, traditional.language)
	await projectAndLink(traditional, traditional.language)
	await remember()
	await signIn(arabic)
	await dashboard(arabic.language)
	await projectIsolation(arabic, arabic.language)
	await projectAndLink(arabic, arabic.language)

	await remember()
	await chooseRemembered(french, savedLocale)
	await dashboard(savedLocale)
	await projectIsolation(french, savedLocale)
	await remember()
	await chooseRemembered(arabic, arabic.language)
	await dashboard(arabic.language)
	await projectIsolation(arabic, arabic.language)

	console.log(
		'PASS three saved account languages override German device; 32 choices and actual PATCH; remembered account switches preserve language, direction, and project isolation',
	)
})
