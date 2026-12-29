import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
	api,
	base,
	call,
	expect,
	flow,
	protect,
	response,
	signIn as signInClient,
	users,
} from './sharing-flow-lab.mjs'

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

await flow('localized public registration stores the selected language', async (context) => {
	const { page, screenshot } = await context(320, undefined, deviceLocale)
	const locale = 'fr-FR'
	const words = catalog(locale).user.auth
	const username = protect('locale-signup-' + randomUUID())
	const email = protect(username + '@example.test')
	const password = protect(randomUUID())
	const html = page.locator('html')
	const language = page.locator('.language-choice select')

	await page.goto('/login')
	await expect(html).toHaveAttribute('lang', deviceLocale)
	await language.selectOption(locale)
	await expect(html).toHaveAttribute('lang', locale)
	await button(page, words.createAccount).click()
	const submit = button(page.locator('main form'), words.createAccount)
	await expect(submit).toBeVisible()
	await screenshot(locale + '-register-320')
	await page.getByLabel(words.username, { exact: true }).fill(username)
	await page.getByLabel(words.email, { exact: true }).fill(email)
	const newPasswords = page.locator('input[autocomplete=new-password]')
	await expect(newPasswords).toHaveCount(2)
	await newPasswords.first().fill(password)
	await newPasswords.last().fill(password)

	const registered = response(page, 'POST', api + '/register')
	const loggedIn = response(page, 'POST', api + '/login')
	const profile = response(page, 'GET', api + '/user')
	await submit.click()
	const [created, login, current] = await Promise.all([registered, loggedIn, profile])
	assert.equal(created.status(), 201)
	assert.equal(created.request().postDataJSON().language, locale)
	assert.equal(login.status(), 200)
	assert.equal(current.status(), 200)
	const { id } = await created.json()
	const account = await current.json()
	assert.ok(id)
	assert.equal(account.id, id)
	assert.equal(account.username, username)
	assert.equal(account.settings.language, locale)
	await expect(identity(page)).toBeVisible()
	await expect(html).toHaveAttribute('lang', locale)
})

async function checkAccountLocales(context) {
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

	const visitor = await context(390)
	const guestPage = visitor.page
	await signInClient(visitor.client, arabic)
	await guestPage.goto('/')
	await expect(guestPage.locator('html')).toHaveAttribute('lang', arabic.language)
	const projectPath = '/projects/' + french.project
	const project = await call(client, projectPath, { headers: frenchHeaders })
	const list = project.views.find(({ view_kind }) => view_kind === 'list')
	assert.ok(list)
	const taskTitle = 'Synthetic task visible through the password-protected link'
	await call(client, projectPath + '/tasks', {
		method: 'POST',
		status: 201,
		headers: frenchHeaders,
		data: { title: taskTitle },
	})
	const guestPassword = protect(randomUUID())
	const share = await call(client, projectPath + '/shares', {
		method: 'POST',
		status: 201,
		headers: frenchHeaders,
		data: { name: 'Localized guest access', permission: 0, password: guestPassword },
	})
	const hash = protect(share.hash)
	assert.ok(hash)
	const guestRoute = `${api}/shares/${hash}/auth`
	const initial = response(guestPage, 'POST', guestRoute)
	await guestPage.goto(`/share/${hash}/auth?view=${list.id}`)
	assert.equal((await initial).status(), 412)
	await guestPage.locator('.language-choice select').selectOption(french.language)
	await expect(guestPage.locator('html')).toHaveAttribute('lang', french.language)
	await expect(guestPage.locator('html')).toHaveAttribute('dir', 'ltr')
	const words = catalog(french.language)
	const passwordField = guestPage.getByLabel(words.user.auth.password, { exact: true })
	const submit = button(guestPage.locator('main form'), words.misc.confirm)
	await expect(passwordField).toBeVisible()
	await expect(guestPage.locator('#share-password-help')).toContainText(words.sharing.passwordRequired)
	await expect(guestPage.locator('#share-password-help')).toContainText('le mot de passe de votre compte')
	await expect(guestPage.locator('header.guest')).toContainText('Projet partagé')
	assert.equal(await guestPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
	await passwordField.fill('incorrect test password')
	const rejection = response(guestPage, 'POST', guestRoute)
	await submit.click()
	assert.equal((await rejection).status(), 403)
	await expect(guestPage.getByRole('alert')).toHaveText(words.sharing.invalidPassword)
	await expect(passwordField).toHaveAttribute('aria-invalid', 'true')
	await expect(passwordField).toHaveValue('')
	await expect(guestPage.getByText(taskTitle, { exact: true })).toHaveCount(0)
	await passwordField.fill(guestPassword)
	const success = response(guestPage, 'POST', guestRoute)
	await submit.click()
	assert.equal((await success).status(), 200)
	await expect(guestPage.getByText(taskTitle, { exact: true })).toBeVisible()
	await button(guestPage.locator('header.guest'), words.misc.close).click()
	await expect(identity(guestPage)).toBeVisible()
	await expect(guestPage.locator('html')).toHaveAttribute('lang', arabic.language)
	await expect(guestPage.locator('html')).toHaveAttribute('dir', 'rtl')
	await guestPage.goto('/projects')
	await expect(guestPage.getByText(arabic.private_title, { exact: true }).first()).toBeVisible()
	await expect(guestPage.getByText(french.private_title, { exact: true })).toHaveCount(0)
	console.log(
		'PASS 390px French guest password rejects and then accepts; leaving restores the Arabic account',
	)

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
}

if (!process.argv.includes('--registration-only')) {
	await flow('authenticated locale persistence and remembered account isolation', checkAccountLocales)
}
