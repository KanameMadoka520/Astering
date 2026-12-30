import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const {
	base,
	space,
	password,
	owner,
	member,
	group,
	outsider,
	engine = 'chromium',
	width = 320,
	locale = 'en',
	evidence,
} = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
assert.ok(Number.isSafeInteger(space) && space > 0 && password && owner && member && group && outsider)
const zh = locale === 'zh-CN'
const text = (chinese, english) => (zh ? chinese : english)
const title = 'Compass visibility fixture ' + randomUUID()
const updatedTitle = 'Edited ' + title
const library = '/compass/spaces/' + space
const errors = []
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})

async function shot(page, screen) {
	if (evidence) await page.screenshot({ path: join(evidence, `${width}-${locale}-${screen}.png`) })
}

async function expectUnbrokenTimes(times) {
	await expect(times.first()).toBeVisible()
	assert.ok(
		await times.evaluateAll((elements) =>
			elements.every((time) => {
				const range = document.createRange()
				range.selectNodeContents(time)
				const lines = Array.from(range.getClientRects())
				const bounds = time.parentElement.getBoundingClientRect()
				return (
					lines.length > 0 &&
					lines.every(
						({ top, left, right }) =>
							Math.abs(top - lines[0].top) < 1 && left >= bounds.left - 1 && right <= bounds.right + 1,
					)
				)
			}),
		),
		'Dates stay on one line within their parent',
	)
}

async function open(username, path) {
	const context = await browser.newContext({
		viewport: { width, height: 900 },
		locale,
		hasTouch: width < 500,
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		errors.push('external request')
		return route.abort()
	})
	const page = await context.newPage()
	page.on('pageerror', (error) => errors.push(error.message))
	await page.goto(base + path, { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await expect(page.locator('input[autocomplete=username]')).toHaveCount(0)
	return page
}

const scope = (page) => page.locator('.entry-audience')
const write = (page) => page.getByRole('button', { name: text('写条目', 'Write'), exact: true })
const visibility = (page) =>
	scope(page).getByRole('combobox', { name: text('谁可以查看此条目', 'Who can view this entry') })
const titleField = (page) => page.getByRole('textbox', { name: text('条目标题', 'Entry title') })
const unavailable = (page) =>
	page.getByRole('heading', {
		name: text('内容不存在或当前账号没有访问权限。', 'This page is unavailable to this account.'),
	})
async function submit(page, endpoint, method) {
	const saved = page.waitForResponse(
		(response) => response.url().endsWith('/api/v2' + endpoint) && response.request().method() === method,
		{ timeout: 10000 },
	)
	await page.getByRole('button', { name: text('保存', 'Save'), exact: true }).click()
	const response = await saved.catch(async (error) => {
		const alerts = await page.getByRole('alert').allTextContents()
		throw new Error(
			`${method} did not reach the API. Alerts: ${alerts.join(' • ')}. Page errors: ${errors.join(' • ')}`,
			{ cause: error },
		)
	})
	assert.equal(response.status(), method === 'POST' ? 201 : 200)
	return response.json()
}
async function selectRecipient(page, query) {
	const panel = scope(page)
	await panel.locator('[type=search]').fill(query)
	await panel.getByRole('button', { name: text('搜索', 'Search'), exact: true }).click()
	const list = panel.getByRole('list', { name: text('搜索结果', 'Search results') })
	await list.getByRole('listitem').filter({ hasText: query }).getByRole('button').click()
}

try {
	const author = await open(owner, library + '/write')
	await titleField(author).fill(title)
	await expect(visibility(author)).toBeVisible()
	await expect(visibility(author)).toHaveValue('space')
	await visibility(author).selectOption('restricted')
	await expect(
		scope(author).getByText(text('当前仅作者可见。', 'Only the author can view this entry.')),
	).toBeVisible()
	await selectRecipient(author, member)
	await scope(author)
		.getByRole('button', { name: text('组', 'Groups'), exact: true })
		.click()
	await selectRecipient(author, group)

	await author.getByRole('button', { name: text('返回书库', 'Back to library'), exact: true }).click()
	await author
		.getByRole('button', { name: text('保留草稿并离开', 'Leave and keep the draft'), exact: true })
		.click()
	await author.getByRole('button', { name: text('团队成员', 'Team members'), exact: true }).click()
	await expect(author).toHaveURL(/\/teams\/\d+\/edit$/)
	await author.goBack()
	await write(author).click()
	await expect(titleField(author)).toHaveValue(title)
	await expect(visibility(author)).toHaveValue('restricted')
	const members = scope(author).getByRole('list', { name: text('已选成员', 'Selected members') })
	await expect(members).toContainText(member)
	await expect(scope(author).getByRole('list', { name: text('已选组', 'Selected groups') })).toContainText(
		group,
	)
	assert.ok(await author.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

	const created = await submit(author, library + '/entries/with-receipt', 'POST')
	assert.equal(created.restricted, true)
	assert.equal(created.audience.member_ids.length, 1)
	assert.equal(created.audience.team_ids.length, 1)
	assert.deepEqual(created.actions, ['created'])
	assert.equal(created.created_by.username, owner)
	const entry = '/compass/entries/' + created.id
	await expect(author).toHaveURL(base + entry + '/edit')

	const allowed = await open(member, entry + '/edit')
	await expect(titleField(allowed)).toHaveValue(title)
	await expect(scope(allowed)).toHaveCount(0)
	await expect(
		allowed.getByText(
			text(
				'此条目仅对作者和指定成员或组可见。',
				'Only the author and selected members or groups can view this entry.',
			),
		),
	).toBeVisible()
	await titleField(allowed).fill(updatedTitle)
	const edited = await submit(allowed, entry, 'PUT')
	assert.equal(edited.created_by.username, owner)
	assert.equal(edited.updated_by.username, member)
	assert.deepEqual(edited.actions, ['edited'])
	await author.goto(base + library)
	const card = author.locator('[data-entry="' + created.id + '"]')
	await expect(card).toContainText('@' + owner)
	await expect(card).toContainText('@' + member)
	await card.scrollIntoViewIfNeeded()
	await shot(author, 'library')
	await card.click()
	const byline = author.locator('.byline')
	await expect(byline).toContainText('@' + owner)
	await expect(byline).toContainText('@' + member)
	await expect(byline).toContainText(text('作者和指定成员或组', 'Author and selected members or groups'))
	await expectUnbrokenTimes(byline.locator('time'))
	const editEvent = byline.locator('.credit-event').filter({ hasText: text('编辑', 'Edited') })
	await expect(editEvent).toBeVisible()
	assert.ok(
		await editEvent.evaluate((event) => {
			const range = document.createRange()
			range.selectNodeContents(event)
			const lines = Array.from(range.getClientRects())
			return lines.length > 1 && lines.every(({ top }) => Math.abs(top - lines[0].top) < 1)
		}),
		'The edit date and action move onto the same line',
	)
	assert.ok(await author.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await shot(author, 'reader')
	await byline.getByRole('link', { name: text('版本历史', 'Version history') }).click()
	const index = author.getByRole('region', { name: text('保存的版本', 'Saved versions') })
	const editedVersion = index.getByRole('link').filter({ hasText: 'REV 2' })
	await expect(editedVersion).toContainText('@' + member)
	await expect(editedVersion).toContainText(text('编辑', 'Edited'))
	await expectUnbrokenTimes(editedVersion.locator('time'))
	await editedVersion.click()
	const revision = author.getByRole('region', { name: text('版本 2', 'Version 2'), exact: true })
	await expect(revision).toContainText('@' + member)
	await expectUnbrokenTimes(revision.locator('time'))
	assert.ok(await author.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await shot(author, 'history')
	await author.goto(base + entry)
	await byline.getByRole('link', { name: text('管理可见范围', 'Manage access') }).click()
	await expect(visibility(author)).toBeFocused()
	await shot(author, 'visibility')

	const excluded = await open(outsider, entry)
	await expect(unavailable(excluded)).toBeVisible()
	await excluded.goto(base + library)
	await expect(write(excluded)).toBeVisible()
	await expect(excluded.locator('[data-entry="' + created.id + '"]')).toHaveCount(0)

	await members.getByRole('button').click()
	const changed = await submit(author, entry, 'PUT')
	assert.deepEqual(changed.audience, { member_ids: [], team_ids: created.audience.team_ids })
	await allowed.bringToFront()
	await allowed.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
	await expect(unavailable(allowed)).toBeVisible()
	await expect(titleField(allowed)).toHaveCount(0)
	await allowed.getByRole('button', { name: text('返回书库', 'Back to library'), exact: true }).click()
	await expect(write(allowed)).toBeVisible()
	await expect(allowed.locator('[data-entry="' + created.id + '"]')).toHaveCount(0)

	await visibility(author).selectOption('space')
	const reset = await submit(author, entry, 'PUT')
	assert.equal(reset.restricted, false)
	await excluded.goto(base + entry)
	await expect(excluded.getByRole('heading', { name: updatedTitle, exact: true })).toBeVisible()
	await expect(excluded.locator('.byline')).toContainText(text('整个空间', 'Whole space'))
	assert.ok(await excluded.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.deepEqual(errors, [])
	console.log(`Compass visibility settings passed at ${width}px (${locale})`)
} finally {
	await browser.close()
}
