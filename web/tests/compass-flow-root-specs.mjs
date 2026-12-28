import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function coreChain(owner, { legacy, actor, button, expect, shot, visit }) {
	const { page, context } = owner
	const remote = await actor('mapper', 1440, 900, false)
	const shelf = await owner.call('/compass/spaces', { title: 'The coast survey' }, 'POST', 201)
	const writePath = `/compass/spaces/${shelf.id}/write?kind=principle`
	const createPath = `/api/v2/compass/spaces/${shelf.id}/entries`
	const field = (page) => page.getByRole('textbox', { name: legacy ? 'Title' : 'Entry title', exact: true })
	const body = (page) => page.locator('.ProseMirror[contenteditable="true"]').last()
	const save = (page) => (legacy ? page.locator('.compass-desk__save') : button(page, 'Save'))
	const requests = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.pathname.startsWith('/api/v2/compass') && request.method() !== 'GET')
			requests.push(request.method())
	})
	const reply = (page, path, method) =>
		page.waitForResponse(
			(response) => new URL(response.url()).pathname === path && response.request().method() === method,
		)
	async function savedState() {
		if (legacy) await expect(save(page)).toHaveAttribute('aria-disabled', 'true')
		else await expect(save(page)).toBeDisabled()
	}
	await visit(page, writePath)
	await field(page).fill('Keep the original tide record')
	await body(page).fill('Mark the original waterline and note the conditions.')
	const initialWrite = reply(page, createPath, 'POST')
	await save(page).tap()
	const created = await initialWrite
	assert.equal(created.status(), 201)
	const row = await created.json()
	const path = `/compass/entries/${row.id}`
	await expect(page).toHaveURL(new RegExp(path + '/edit$'))
	await savedState()
	const first = await remote.call(path)
	assert.equal(first.kind, 'principle')
	assert.equal(first.revision, 1)
	assert.match(first.content, /Mark the original waterline and note the conditions/)
	await shot(page, '320-root-writer-new-principle')

	await field(page).fill('My current tide record')
	await body(page).fill('Continue the survey when the tide comes in.')
	await visit(remote.page, path + '/edit')
	await expect(field(remote.page)).toHaveValue(first.title)
	await field(remote.page).fill('A revised title from the other tab')
	const otherWrite = reply(remote.page, '/api/v2' + path, 'PUT')
	await save(remote.page).click()
	assert.equal((await otherWrite).status(), 200)
	const conflict = reply(page, '/api/v2' + path, 'PUT')
	await save(page).tap()
	assert.equal((await conflict).status(), 409)
	const keep = button(page, legacy ? 'Keep my version' : 'Keep draft and edit')
	await expect(keep).toBeVisible()
	await shot(page, '320-root-writer-conflict-after-create')
	await keep.tap()
	await expect(field(page)).toHaveValue('My current tide record')
	await expect(body(page)).toContainText('Continue the survey when the tide comes in.')
	assert.deepEqual(requests, ['POST', 'PUT'])
	const currentWrite = reply(page, '/api/v2' + path, 'PUT')
	await save(page).tap()
	assert.equal((await currentWrite).status(), 200)
	await savedState()
	const current = await remote.call(path)
	assert.equal(current.title, 'My current tide record')
	assert.equal(current.revision, 3)
	assert.match(current.content, /Continue the survey when the tide comes in/)
	await visit(page, path + '/history?revision=1')
	await button(page, legacy ? 'Restore this version' : 'Restore version').tap()
	const confirmation = page.getByRole('dialog')
	const restoration = reply(page, '/api/v2' + path + '/revisions/1/restore', 'POST')
	await button(confirmation, legacy ? 'Restore version 1' : 'Confirm restore').tap()
	assert.equal((await restoration).status(), 200)
	await expect(confirmation).toBeHidden()
	const final = await remote.call(path)
	assert.equal(final.title, first.title)
	assert.equal(final.content, first.content)
	assert.equal(final.kind, first.kind)
	assert.equal(final.revision, 4)
	await shot(page, '320-root-writer-original-version-restored')
	assert.deepEqual(requests, ['POST', 'PUT', 'PUT', 'POST'])
	assert.deepEqual(owner.errors, [])
	assert.deepEqual(remote.errors, [])
	await remote.context.close()
	await context.close()
	console.log(
		'the same new principle went through revisions 1–4, a real 409 and an explicit restore of its first wording',
	)
}

export async function visualRoot(owner, { legacy, entry, expect, shot, visit, output }) {
	const { page } = owner
	const title = '远行水位记录'
	const project = await owner.call('/projects', { title: '此前的项目' }, 'POST', 201)
	const liveProject = await owner.call(`/projects/${project.id}`)
	const view = liveProject.views.find((item) => item.view_kind === 0) ?? liveProject.views[0]
	assert.ok(view?.id)
	const projectPath = `/projects/${project.id}/${view.id}`
	const book = await owner.call('/compass/spaces', { title: '河湾手记', theme: 'ink' }, 'POST', 201)
	const other = '第一天的观察'
	await entry(owner, book, { title: other, content: '<p>从最容易记下的一句话开始。</p>' })
	const shortHeading = '记下出发点'
	const reference = 'waterline_station_reference_'.repeat(16)
	const longCell = 'ContinuousEnglishFieldRecord'.repeat(12) + '同行复核'.repeat(25)
	const note = await entry(owner, book, {
		title,
		kind: 'principle',
		subtitle: '春季高水位复核',
		quote: '用一段完整的记录交接给下一位观察者。',
		category: '河湾与泥滩',
		tags: ['春季', 'longitudinal survey'],
		content:
			`<h2>${shortHeading}</h2><p>先到旧渡口，等水位稳定再读尺。在同一地点多次记录，仍然保留发生变化时的轨迹。</p>` +
			'<h2>Work through the tide</h2><p>Mark the reach of the tide and compare it with the notes from both banks.</p>' +
			`<pre><code>${reference}</code></pre>` +
			`<table><tbody><tr><th>阶段</th><th>记录</th></tr><tr><td>First survey</td><td>${longCell}</td></tr></tbody></table>`,
	})
	const shelf = `/compass/spaces/${book.id}`
	const read = `/compass/entries/${note.id}`
	const editor = page.locator('.ProseMirror[contenteditable="true"]').last()
	const article = page.getByRole('article', { name: title })
	const shell = page.locator(legacy ? '.navbar' : '.mast')
	const notices = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname.startsWith('/api/v2/compass') && request.method() !== 'GET')
			notices.push(request.method())
	})
	let interrupted = 0
	page.on('requestfailed', (request) => {
		if (request.failure()?.errorText.includes('ERR_NETWORK_CHANGED')) interrupted++
	})
	async function open(path, ready) {
		for (let attempt = 1; attempt <= 3; attempt++) {
			const before = interrupted
			await visit(page, path)
			try {
				await expect(ready).toBeVisible()
				return
			} catch (error) {
				if (interrupted === before || attempt === 3) throw error
				console.log('retry read after host network changed during loading', attempt)
			}
		}
	}
	const starting = article.getByRole('heading', { name: shortHeading, exact: true })
	const heading = page.getByRole('heading', { name: book.title, level: 1 })
	for (const theme of ['light', 'dark']) {
		await owner.request(
			'/user/settings/general',
			{ language: 'zh-CN', frontend_settings: { color_schema: theme } },
			'PATCH',
			[200, 204],
			{
				'content-type': 'application/merge-patch+json',
			},
		)
		await page.emulateMedia({ colorScheme: theme })
		for (const width of [1280, 390, 320]) {
			await page.setViewportSize({ width, height: 900 })
			await open(shelf, heading)
			if (legacy) await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
			else await expect(page.locator('html')).toHaveAttribute('data-tone', theme)
			await expect(page.getByText(other, { exact: true })).toBeVisible()
			await shot(page, `${width}-${theme}-root-library`)
			await open(read, starting)
			await expect(article.locator('pre')).toHaveText(reference)
			await expect(article.locator('td').last()).toHaveText(longCell)
			await shot(page, `${width}-${theme}-root-reader`)
			await open(read + '/edit', editor)
			await expect(editor).toContainText(shortHeading)
			await expect(editor).toContainText(reference)
			await shot(page, `${width}-${theme}-root-writer`)
		}
	}
	await page.setViewportSize({ width: 1280, height: 900 })
	await open(read, starting)
	await page.emulateMedia({ media: 'print' })
	await expect(shell).toBeHidden()
	await expect(article.locator('pre')).toHaveCSS('white-space', 'pre-wrap')
	const pdf = await page.pdf({
		path: join(output, 'root-article-a4.pdf'),
		format: 'A4',
		printBackground: true,
	})
	assert.equal(pdf.subarray(0, 4).toString(), '%PDF')
	await page.emulateMedia({ media: 'screen' })

	await open(projectPath, legacy ? shell.locator('.project-title') : page.locator('.mast.projectTools'))
	if (legacy) await expect(shell.locator('.project-title')).toHaveText(project.title)
	else await expect(shell).toHaveClass(/projectTools/)
	await shot(page, '1280-before-project-to-compass')
	const timeOrigin = await page.evaluate(() => performance.timeOrigin)
	const compass = legacy
		? page.locator('[data-tour="nav-compass"]')
		: page.getByRole('link', { name: '星图', exact: true })
	await compass.click()
	await expect(page.getByRole('heading', { name: book.title, level: 1 })).toBeVisible()
	await expect(shell.getByText(project.title, { exact: true })).toHaveCount(0)
	if (legacy) await expect(shell.locator('.project-title-dropdown')).toHaveCount(0)
	else await expect(shell).not.toHaveClass(/projectTools/)
	assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin)
	await shot(page, '1280-after-project-to-compass')
	assert.deepEqual(notices, [])
	assert.deepEqual(owner.errors, [])
	console.log(
		'light and dark library, reader and editor fit 320, 390 and 1280 pixels; A4 wraps code and project navigation clears tools without reloading',
	)
}
