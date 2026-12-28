import assert from 'node:assert/strict'

// Session and all notes use real disposable backend records. Text entry
// starts after ASR, without model or microphone access.
export async function spokenNotes({ page, api, base, width, zh, legacy, expect, inside, shot }) {
	const panel = page.locator(legacy ? '[data-navigation-panel]' : 'dialog.voice-unit')
	const field = legacy
		? page.locator('[data-navigation-input]')
		: panel.getByRole('textbox', { name: zh ? '输入指令' : 'Type a command' })
	const trigger = legacy
		? page.locator('[data-navigation-trigger]:visible').first()
		: page.getByRole('button', { name: zh ? '语音控制' : 'Voice control', exact: true })
	const article = page.locator(legacy ? '.note-editor__body' : '.article textarea')
	const entries = page.locator(legacy ? '.note-row' : '.directory [data-note]')
	const active = page.locator(legacy ? '.note-row.is-selected' : '.directory [aria-current=page]')
	const search = page.locator(legacy ? '#notes-search' : '.library input[type=search]')
	const writes = []
	const unfiltered = []
	let tracking = false,
		documents = 0
	page.on('request', (req) => {
		if (req.resourceType() === 'document') documents++
		const u = new URL(req.url())
		if (
			req.method() !== 'GET' &&
			!(req.method() === 'POST' && u.pathname === '/api/v2/notes/lookup') &&
			/^\/api\/v2\/(ai|notes)(\/|$)/.test(u.pathname)
		)
			writes.push(req.method() + ' ' + u.pathname)
		if (tracking && u.pathname === '/api/v2/notes' && !u.searchParams.get('q')) unfiltered.push('global')
	})
	async function open() {
		if (!(await panel.isVisible())) await (zh ? trigger.tap() : trigger.click())
		if (!legacy && !(await field.isVisible())) {
			const expand = panel.getByRole('button', { name: zh ? '展开' : 'Expand', exact: true })
			if (await expand.isVisible()) await expand.click()
		}
		await inside(field, width, 'Voice field')
	}
	const send = async (text) => {
		await open()
		await field.fill(text)
		await field.press('Enter')
	}
	const keep = async () => {
		await open()
		await panel
			.locator(legacy ? '[data-navigation-mode="continuous"]' : '.v-mode button, .v-modes button')
			.filter({ hasText: legacy ? /./ : /连续|Continuous/i })
			.last()
			.click()
	}
	const content = '# Reading\n\n' + 'Long article with a private draft.\n\n'.repeat(100)
	const create = (title, pinned = false) => api('/notes', { title, content, pinned })
	const first = await create('研究计划', true)
	const second = await create('研究记录')
	await create('会议记录')
	await page.goto(base + '/')
	await send('进入笔记然后打开《研究计划》')
	await expect(article).toHaveValue(content)
	if (!zh) {
		await expect(active).toContainText(first.title)
		await search.fill('研究')
		await expect(entries).toHaveCount(2)
		tracking = true
		await send('下一篇')
		await expect(page).toHaveURL((url) => url.pathname === '/notes/' + second.id)
		await expect(active).toContainText(second.title)
		await expect(search).toHaveValue('研究')
		await send('第一篇')
		await expect(active).toContainText(first.title)
		await send('笔记的第八页')
		await expect(panel.locator(legacy ? '.nav-problem' : '.v-output')).toBeVisible()
		await expect(active).toContainText(first.title)
		await expect(entries).toHaveCount(2)
		await shot('filtered-steps')
		if (!legacy) assert.deepEqual(unfiltered, [])
		tracking = false
		await page.goto(base + '/notes/' + first.id)
		await expect(article).toHaveValue(content)
	}
	const opened = documents
	await keep()
	await send('下一屏')
	await expect.poll(() => article.evaluate((el) => el.scrollTop)).toBeGreaterThan(30)
	await send('预览正文')
	const preview = page.locator(legacy ? '.note-editor__preview' : '.article .read')
	await expect(preview).toContainText('Reading')
	if (!legacy) {
		await send('下一屏')
		await expect.poll(() => preview.evaluate((el) => el.scrollTop)).toBeGreaterThan(30)
	}
	await shot('reading')
	await send('查看转录记录')
	await expect(page.locator(legacy ? '#note-transcript-panel' : '.panels.source')).toBeInViewport()
	if (zh) await expect(preview).toBeHidden()
	await send('回到正文')
	await expect(article).toBeVisible()
	await expect(article).toHaveValue(content)
	assert.equal(documents, opened)
	if (!zh) {
		// Use the real listing size and data rather than a two-row stub.
		for (let i = 1; i <= 56; i++) await create('Field survey ' + String(i).padStart(2, '0'))
		await page.goto(base + '/notes')
		await expect(entries.first()).toBeVisible()
		await expect.poll(() => entries.count()).toBeGreaterThan(2)
		assert.ok((await entries.count()) < 59)
		const last = (await entries.last().locator('strong').innerText()).trim()
		await send('下一页')
		await expect(page).toHaveURL((url) => url.pathname === '/notes' && url.searchParams.get('page') === '2')
		await expect(entries.first()).toBeVisible()
		await expect(entries.last().locator('strong')).not.toHaveText(last)
		const next = (await entries.first().locator('strong').innerText()).trim()
		await send('第一篇')
		await expect(active).toContainText(next)
		await send('上一篇')
		await expect(active).toContainText(last)
		await send('下一篇')
		await expect(active).toContainText(next)
		await shot('page-two')
	}
	assert.deepEqual(writes, [])
}
