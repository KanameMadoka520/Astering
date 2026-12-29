import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const root = '/projects/' + project
const endpoint = root + '/announcement'
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function request(actor, path, body, method = body ? 'PUT' : 'GET', code) {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	if (code) assert.equal(res.status(), code, method + ' ' + path)
	else assert.ok(res.ok(), method + ' ' + path + ' ' + res.status())
	return res.status() === 204 ? undefined : res.json()
}

function receive(p, method) {
	return p.waitForResponse(
		(response) => response.url() === api + endpoint && response.request().method() === method,
	)
}

async function verifyEditing(writer, reader, list, views) {
	const { p } = writer
	const open = button(p, 'Announcement')
	const notice = p.getByRole('dialog', { name: 'Announcement' })
	const title = notice.getByRole('textbox', { name: 'Title', exact: true })
	const content = notice.getByRole('textbox', { name: 'Announcement text', exact: true })
	const publish = button(notice, 'Publish')
	const close = () => button(notice, 'Close').click()
	const edit = () => button(notice, 'Edit').click()
	const inspect = () => request(writer, endpoint)
	const update = (announcement) => request(writer, endpoint, announcement)
	const openView = (actor, v) => actor.p.goto(base + root + '/' + v.id)
	const bodies = []
	p.on('request', (req) => {
		if (/\/assets\/AnnouncementBody-[\w-]{8}\.js$/.test(req.url())) bodies.push(req.method())
	})
	const empty = receive(reader.p, 'GET')
	await openView(reader, list)
	assert.equal((await empty).status(), 200)
	await expect(button(reader.p, 'Announcement')).toHaveCount(0)
	assert.equal((await request(reader, endpoint)).max_permission, 0)
	await request(reader, endpoint, { title: 'Forbidden', content: '', revision: 0 }, 'PUT', 403)

	await openView(writer, list)
	await expect(open).toBeVisible()
	await expect(notice).toBeHidden()
	assert.equal(bodies.length, 0, 'an empty project does not request the rich announcement reader')
	await open.click()
	await expect(publish).toBeDisabled()
	await title.fill('North ridge notes')
	await content.fill('Observe in groups of two.')
	await publish.click()
	await expect(notice.getByRole('heading', { name: 'North ridge notes' })).toBeVisible()
	assert.equal((await inspect()).revision, 1)
	await close()
	for (const view of views) {
		const picker = p.getByRole('combobox', { name: 'Project view' }).first()
		await picker.selectOption(String(view.id))
		await expect(p).toHaveURL(base + root + '/' + view.id)
		await open.click()
		await expect(notice.getByText('Observe in groups of two.')).toBeVisible()
		await close()
	}

	await open.click()
	await edit()
	await expect(publish).toBeDisabled()
	await title.fill('Writer draft')
	await content.fill('Writer draft body')
	await update({ title: 'Concurrent title', content: '<p>Concurrent body</p>', revision: 1 })
	let conflict = receive(p, 'PUT')
	await publish.click()
	assert.equal((await conflict).status(), 409)
	await expect(notice.getByRole('alert')).toContainText('The announcement changed.')
	await expect(notice.getByText('Concurrent body')).toBeVisible()
	await expect(title).toHaveValue('Writer draft')
	await expect(content).toHaveText('Writer draft body')
	await expect(publish).toBeDisabled()
	await button(notice, 'Keep editing my draft').click()
	await expect(title).toHaveValue('Writer draft')
	await expect(content).toHaveText('Writer draft body')
	await publish.click()
	await expect(notice.getByRole('heading', { name: 'Writer draft' })).toBeVisible()
	const kept = await inspect()
	assert.equal(kept.title, 'Writer draft')
	assert.equal(kept.content, '<p>Writer draft body</p>')
	assert.equal(kept.revision, 3)

	await edit()
	await title.fill('Another unpublished title')
	await content.fill('Another unpublished body')
	const latest = await update({
		title: 'Latest',
		content: '<p><strong>Latest body</strong></p>',
		revision: 3,
	})
	conflict = receive(p, 'PUT')
	await publish.click()
	assert.equal((await conflict).status(), 409)
	await button(notice, 'Replace my draft with the latest version').click()
	await expect(notice.getByRole('alert')).toHaveCount(0)
	await expect(title).toHaveValue('Latest')
	await expect(content.locator('strong')).toHaveText('Latest body')
	await expect(publish).toBeDisabled()
	assert.equal((await inspect()).revision, latest.revision)
	await close()
	await expect(notice).toBeHidden()

	await openView(reader, list)
	await button(reader.p, 'Announcement').click()
	const readerNotice = reader.p.getByRole('dialog', { name: 'Announcement' })
	await expect(readerNotice.locator('strong')).toHaveText('Latest body')
	await expect(button(readerNotice, 'Edit')).toHaveCount(0)
	await expect(button(readerNotice, 'Clear')).toHaveCount(0)

	await request(writer, root, { is_archived: true }, 'PATCH')
	await p.reload()
	await open.click()
	await expect(notice.locator('strong')).toHaveText('Latest body')
	await expect(button(notice, 'Edit')).toHaveCount(0)
	await request(
		writer,
		endpoint,
		{ title: 'Forbidden now', content: '', revision: latest.revision },
		'PUT',
		412,
	)
	await request(writer, root, { is_archived: false }, 'PATCH')
	await p.reload()
	await open.click()
	await button(notice, 'Clear').click()
	await button(notice, 'Cancel').click()
	assert.equal((await inspect()).revision, latest.revision)
	await button(notice, 'Clear').click()
	await button(notice, 'Clear now').click()
	await expect(notice).toBeHidden()
	const cleared = await inspect()
	assert.equal(cleared.title, '')
	assert.equal(cleared.content, '')
	assert.equal(cleared.revision, latest.revision + 1)
	await expect(open).toBeVisible()
	assert.ok(bodies.length > 0, 'rich announcements used the lazy reader')
	console.log(
		'PASS',
		engine,
		1366,
		'publish and read in four views, both real conflict resolutions, role and archive guards, clear',
	)
}

async function verifySummary(writer, list) {
	const { p } = writer
	const { revision } = await request(writer, endpoint)
	await request(writer, endpoint, {
		title: '',
		content: '<p>Survey <strong>route</strong></p><p>Second paragraph</p>',
		revision,
	})
	await p.goto(base + root + '/' + list.id)
	const strip = p.locator('.announcement')
	await expect(strip.locator('.prose strong')).toHaveText('route')
	await button(strip, 'Collapse announcement').click()
	await expect(strip.locator('h2')).toHaveText('Survey route')
	await expect(strip.locator('h2 strong')).toHaveCount(0)
	await p.reload()
	await expect(strip.locator('h2')).toHaveText('Survey route')
	await button(strip, 'Expand announcement').click()
	await expect(strip.locator('.prose')).toContainText('Second paragraph')
	await expect(p.locator('dialog:not([open]) .prose')).toHaveCount(0)
	console.log('PASS', engine, 'rich reader stays lazy, titleless summary survives reload, closed readers are not mounted')
}

async function verifyPhone(writer, list) {
	const reader = await account(320, 'visitor', 774)
	const { p } = reader
	const { revision } = await request(writer, endpoint)
	await request(writer, endpoint, {
		title: '跨视图公告与日常值班说明'.repeat(4),
		content: `<p>${'加长文本'.repeat(72)}</p><table><tbody><tr>${'<td>宽列内容</td>'.repeat(8)}</tr></tbody></table>`,
		revision,
	})
	await p.goto(base + root + '/' + list.id)
	const open = button(p, '项目公告')
	const notice = p.getByRole('dialog', { name: '项目公告' })
	await open.tap()
	await expect(notice.locator('table td')).toHaveCount(8)
	assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	assert.ok(await notice.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
	await p.screenshot({ path: folder + '/announcement-320.png' })
	await button(notice, '关闭').tap()
	await expect(notice).toBeHidden()
	await reader.ctx.close()
	console.log('PASS', engine, 320, 'announcement and wide table fit phone touch')
}

try {
	const writer = await account(1366, 'mapper', 910)
	const reader = await account(1366, 'visitor', 910)
	const { views } = await request(writer, root)
	const list = views.find(({ view_kind }) => view_kind === 'list')
	for (const kind of ['kanban', 'table', 'gantt'])
		assert.ok(views.some(({ view_kind }) => view_kind === kind))
	await verifyEditing(
		writer,
		reader,
		list,
		views.filter(({ id }) => id !== list.id),
	)
	await verifySummary(writer, list)
	await verifyPhone(writer, list)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
