import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const {
	LAB_ORIGIN: base, APP_EVIDENCE: folder, APP_VERSION: version, BROWSER_PATH: executablePath,
	COPY_AUDIENCE_OBSERVE, SYNTHETIC_LAB_LOGIN: password,
} = process.env
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert(password && !process.env.DATABASE_URL)
const legacy = version === 'legacy'
const observe = COPY_AUDIENCE_OBSERVE === '1'
const api = base + '/api/v2'
const browser = await chromium.launch({ executablePath })
const types = ['users', 'teams', 'shares']
let currentPage

async function actor(username, width = 1440, lang = 'en') {
	const context = await browser.newContext({
		viewport: { width, height: width < 500 ? 740 : 900 }, locale: lang,
		hasTouch: width < 500, isMobile: width < 500, serviceWorkers: 'block', reducedMotion: 'reduce',
	})
	const login = await context.request.post(api + '/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	await login.dispose()
	const headers = { Authorization: 'Bearer ' + token }
	async function request(path, data, status = data ? 201 : 200) {
		const method = data ? 'POST' : 'GET'
		const result = await context.request.fetch(api + path, { method, headers, data })
		try {
			assert.equal(result.status(), status, method + ' ' + path)
			return result.ok() ? await result.json() : undefined
		} finally {
			await result.dispose()
		}
	}
	const { id } = await request('/user')
	const page = await context.newPage()
	page.setDefaultTimeout(7500)
	await page.addInitScript(({ base, token, id, lang }) => {
		localStorage.setItem('API_URL', base)
		if (token) localStorage.setItem('token', token)
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem('astering.ui.person.' + id + '.lang.' + suffix, lang)
	}, { base, token: legacy ? token : '', id, lang })
	currentPage = page
	return { context, page, request, lang, width }
}

async function setup(owner) {
	const project = await owner.request('/projects', { title: 'Audience preview fixture' })
	const source = '/projects/' + project.id
	await owner.request(source + '/users', { username: 'editor', permission: 0 })
	for (let index = 1; index <= 2; index++) {
		const team = await owner.request('/teams', { name: 'Audience fixture team ' + index })
		await owner.request(source + '/teams', { team_id: team.id, permission: 0 })
		await owner.request(source + '/shares', { name: 'Audience fixture link ' + index, permission: 0 })
	}
	return source
}

function rows(data) {
	return Array.isArray(data) ? data : data.items
}

async function checkFixture(owner, path, expected = [1, 2, 2]) {
	const resources = await Promise.all(types.map((type) => owner.request(path + '/' + type)))
	assert.deepEqual(resources.map((data) => Array.isArray(data) ? data.length : data.total), expected)
	const links = rows(resources[2]).map((link) => link.hash)
	assert(links.every((link) => typeof link === 'string' && link.length > 0), 'A synthetic link credential is missing')
	return links
}

const button = (parent, name) => parent.getByRole('button', { name, exact: true })

function observeProject(page, source) {
	const reads = []
	const copies = []
	page.on('request', (pending) => {
		const url = new URL(pending.url())
		const type = types.find((type) => url.pathname === '/api/v2' + source + '/' + type)
		if (type && pending.method() === 'GET') reads.push({ type, limit: url.searchParams.get('per_page') })
		if (url.pathname === '/api/v2' + source + '/duplicate' && pending.method() === 'POST')
			copies.push(pending.postDataJSON())
	})
	return { reads, copies }
}

async function enter(actor, source) {
	const { page, lang } = actor
	const name = legacy ? 'Share the copy the same way as the original' : lang === 'zh-CN'
		? '同时复制直接共享的成员、团队和链接' : 'Copy direct user, team and link shares'
	const checkbox = page.getByRole('checkbox', { name, exact: true })
	const recovery = page.getByRole('button', { name: /Reload (this )?page/ })
	await page.goto(base + source + '/settings/duplicate')
	await expect(checkbox.or(recovery).filter({ visible: true }).first()).toBeVisible()
	if (await recovery.isVisible()) await recovery.click()
	await expect(checkbox).not.toBeChecked()
	return {
		checkbox,
		select: async () => {
			if (legacy) await page.getByText(name, { exact: true }).click()
			else await checkbox.check()
			await expect(checkbox).toBeChecked()
		},
	}
}

const counts = (page) => page.locator('.share-counts dd')

async function submit(actor, source, label) {
	const { page } = actor
	const pending = page.waitForResponse((message) => message.url() === api + source + '/duplicate' && message.request().method() === 'POST')
	await button(page, label).click()
	const response = await pending
	assert.equal(response.status(), 201)
	const { duplicated_project: copy } = await response.json()
	assert(copy.id > 0)
	return '/projects/' + copy.id
}

async function desktop(owner, source) {
	const { page } = owner
	const originalLinks = await checkFixture(owner, source)
	const traffic = observeProject(page, source)
	const form = await enter(owner, source)
	if (!legacy) {
		await expect(page.getByText('Only you will have access to the copy.', { exact: true })).toBeVisible()
		assert.deepEqual(traffic.reads, [])
	}
	await form.select()
	if (legacy) {
		await expect(page.getByText('1 person, 2 teams and 2 public links', { exact: false })).toBeVisible()
		assert.deepEqual([...new Set(traffic.reads.map(({ type }) => type))].sort(), types.slice().sort())
	} else if (observe) {
		await expect(page.getByText('New share links will be generated.', { exact: false })).toBeVisible()
		await expect(counts(page)).toHaveCount(0)
		assert.deepEqual(traffic.reads, [])
	} else {
		await expect(counts(page)).toHaveText(['1', '2', '2'])
		assert.deepEqual(traffic.reads.map(({ type }) => type).sort(), types.slice().sort())
		assert(traffic.reads.every(({ limit }) => limit === '1'))
		const visibleText = await page.locator('body').innerText()
		assert(originalLinks.every((link) => !visibleText.includes(link)), 'A credential appeared in the copy confirmation')
	}
	await page.screenshot({ path: join(folder, 'desktop-audience.png') })
	assert.deepEqual(traffic.copies, [])
	if (observe) return
	const copy = await submit(owner, source, legacy ? 'Duplicate' : 'Create shared copy')
	const newLinks = await checkFixture(owner, copy)
	assert(newLinks.every((link) => link && !originalLinks.includes(link)), 'A copied link used an original credential')
	assert.equal(traffic.copies.length, 1)
	if (!legacy) assert.equal(traffic.copies[0].duplicate_shares, true)
}

async function mobile(owner, source) {
	const phone = await actor('reader', 320, 'zh-CN')
	const { page } = phone
	const traffic = observeProject(page, source)
	let release
	let started
	const delayed = new Promise((resolve) => (started = resolve))
	const wait = new Promise((resolve) => (release = resolve))
	await page.route((url) => url.pathname === '/api/v2' + source + '/teams', async (route) => {
		started()
		await wait
		await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Synthetic temporary outage' })
	}, { times: 1 })
	const form = await enter(phone, source)
	assert.deepEqual(traffic.reads, [])
	await form.select()
	await delayed
	try {
		await expect(page.getByText('正在核对直接共享授权…', { exact: true })).toBeVisible()
		await expect(button(page, '创建共享副本')).toBeDisabled()
		await expect(counts(page)).toHaveCount(0)
	} finally {
		release()
	}
	await expect(page.getByRole('alert')).toContainText('暂时无法核对共享数量')
	await expect(counts(page)).toHaveCount(0)
	await expect(button(page, '创建共享副本')).toBeEnabled()
	await page.screenshot({ path: join(folder, 'mobile-audience-error.png') })
	await button(page, '重新核对').press('Enter')
	await expect(counts(page)).toHaveText(['1', '2', '2'])
	const modal = page.getByRole('dialog', { name: '复制项目', exact: false })
	assert(await modal.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1))
	await page.screenshot({ path: join(folder, 'mobile-audience-ready.png') })
	await form.checkbox.uncheck()
	await expect(page.getByText('生成仅你可见的独立副本。', { exact: true })).toBeVisible()
	await expect(counts(page)).toHaveCount(0)
	assert.deepEqual(traffic.copies, [])
	const copy = await submit(phone, source, '创建副本')
	await checkFixture(owner, copy, [0, 0, 0])
	assert.equal(traffic.copies.length, 1)
	assert.equal(traffic.copies[0].duplicate_shares, false)
	await phone.context.close()
	await checkFixture(owner, source)
}

async function readOnly(source) {
	const member = await actor('editor')
	await member.request(source + '/shares', undefined, 403)
	const traffic = observeProject(member.page, source)
	const form = await enter(member, source)
	await form.select()
	await expect(counts(member.page)).toHaveText(['1', '2'])
	await expect(member.page.getByText('Only project admins can see the public link count.', { exact: true })).toBeVisible()
	assert(!traffic.reads.some(({ type }) => type === 'shares'))
	assert.deepEqual(traffic.copies, [])
	await member.page.screenshot({ path: join(folder, 'read-only-audience.png') })
	await member.context.close()
}

try {
	const owner = await actor('reader')
	const source = await setup(owner)
	await desktop(owner, source)
	if (!legacy && !observe) {
		await mobile(owner, source)
		await readOnly(source)
	}
	console.log(version, 'shared-copy audience and state transitions passed')
} catch (error) {
	await currentPage?.screenshot({ path: join(folder, 'failure.png') }).catch(() => undefined)
	throw error
} finally {
	await browser.close()
}
