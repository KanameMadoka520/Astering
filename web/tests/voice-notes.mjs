import assert from 'node:assert/strict'

// Session and all notes use real disposable backend records. Text entry
// starts after ASR, without model or microphone access.
export async function spokenNotes({ page, api, me, base, width, zh, legacy, expect, inside, shot, lookup }) {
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
	if (lookup) {
		await checkRecordings({ page, api, base, me, legacy, send, panel, expect, shot, article, active, zh })
		assert.deepEqual(writes, [])
		return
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
		if (width <= 760) {
			await expect(panel).toHaveClass(/v-compact/)
			await expect(field).toBeEditable()
			await expect(field).toBeFocused()
			await expect(panel.locator('.v-mode')).toHaveCount(0)
			await expect(panel.locator('.v-output')).toBeVisible()
			await expect(panel.locator('.v-heard')).toContainText('下一屏')
			await expect.poll(() => panel.evaluate((node) => node.offsetHeight)).toBeLessThan(180)
			await expect
				.poll(() =>
					page.evaluate(() => {
						const v = document.querySelector('.voice-unit')
						const article = document.querySelector('.article .read')
						return article.getBoundingClientRect().top >= v.getBoundingClientRect().bottom
					}),
				)
				.toBe(true)
			console.log('Compact keyboard controls', width, await panel.evaluate((node) => node.offsetHeight))
		} else await expect(panel.locator('.v-mode')).toBeVisible()
	}
	await shot('reading')
	if (!legacy && width <= 760) {
		await panel.getByRole('button', { name: zh ? '展开' : 'Expand', exact: true }).tap()
		await expect(panel.locator('.v-mode button').last()).toHaveAttribute('aria-pressed', 'true')
		await expect(field).toBeEditable()
	}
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

async function checkRecordings({
	page,
	api,
	base,
	me,
	legacy,
	send,
	panel,
	expect,
	shot,
	article,
	active,
	zh,
}) {
	const today = new Date().toISOString().slice(0, 10)
	const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
	await api('/user/settings/general', { ...me.settings, timezone: 'UTC' }, 'PATCH')
	assert.equal((await api('/user')).settings.timezone, 'UTC')
	const titles = ['Blue classroom', 'Green classroom']
	const [blue, green] = [
		await api('/notes', { title: titles[0], content: 'Blue' }),
		await api('/notes', { title: titles[1], content: 'Green' }),
	]
	const requests = []
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (url.pathname.startsWith('/api/'))
			requests.push({ path: url.pathname, text: url.href, method: req.method() })
	})
	const choices = panel.locator(legacy ? '[data-navigation-choice]' : 'ol li button')
	const first = choices.first()
	const selected = async (n) => {
		const name = await choices
			.nth(n)
			.locator(legacy ? 'strong' : 'span')
			.evaluate((e) => e.firstChild.textContent.trim())
		assert.ok(titles.includes(name))
		return name
	}
	await page.goto(base + '/')
	await send('打开我今天写的笔记')
	await expect(choices).toHaveCount(2)
	await expect(first.locator('small')).toContainText(today)
	const second = await selected(1)
	await shot('today')
	await send('不是第一个，是第二个')
	await expect(active).toContainText(second)
	await send('今天的笔记')
	await expect(choices).toHaveCount(2)
	await send('Green classroom')
	await expect(active).toContainText('Green classroom')
	await expect(page).toHaveURL((url) => url.pathname === '/notes/' + green.id)
	if (!legacy) {
		const initial = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/v2/notes/lookup')
		await send('今天创建的笔记')
		await expect(choices).toHaveCount(2)
		const original = (await initial).postDataJSON()
		assert.equal(original.time_field, 'created')
		assert.equal(original.date_from, today)
		const offset = requests.length
		const reply = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/v2/notes/lookup')
		await send('Blue')
		const scope = (await reply).postDataJSON()
		assert.deepEqual(scope, { ...original, q: 'Blue' })
		await expect(active).toContainText('Blue classroom')
		assert.ok(!requests.slice(offset).some((r) => /\/(tasks|projects|ai|compass)(\/|$)/.test(r.path)))
		await send('今天的笔记')
		await expect(choices).toHaveCount(2)
		await send('Green classroom')
		await expect(active).toContainText('Green classroom')
	}
	await send('昨天录的笔记')
	await expect(panel.locator(legacy ? '.nav-prompt' : '.v-output')).toContainText(
		/No matching|No match|没有|未找到|没找到|找不到/i,
	)
	await expect(choices).toHaveCount(0)
	await expect(active).toContainText('Green classroom')
	await send('打开今天写的笔记的原始转录')
	await expect(choices).toHaveCount(2)
	const wanted = await selected(1)
	await send('第二个')
	await expect(active).toContainText(wanted)
	const transcript = page.locator(legacy ? '.notes-workspace__transcript' : '.panels.source .transcript')
	await expect(transcript).toBeVisible()
	if (zh) await expect(article).toBeHidden()
	await send('打开笔记《Blue classroom》的正文')
	await expect(article).toBeVisible()
	await expect(article).toHaveValue('Blue')
	const segment = async (id, hour, text) =>
		api('/notes/' + id + '/segments/import', {
			client_id: crypto.randomUUID(),
			text,
			start_ms: 0,
			end_ms: 900,
			recording_offset_ms: 0,
			recording_id: crypto.randomUUID(),
			recording_started_at: yesterday + 'T' + hour + ':15:00Z',
			timezone: 'UTC',
		})
	await segment(blue.id, '09', '基础力学第一讲')
	await segment(blue.id, '14', '新内容')
	await segment(blue.id, '15', '基础力学第二讲')
	await segment(green.id, '20', '年度考核')
	await segment(blue.id, '10', '晚到的分句')
	await send('昨天下午我说到基础力学的那段录音')
	const highlight = page.locator(legacy ? '[data-transcript-match]' : '.transcript .row.match')
	await expect(highlight).toContainText('基础力学第二讲')
	if (!legacy) {
		await expect(page.locator('[data-voice-section="transcript"] .digits')).toHaveText('4')
		await expect(active.locator('small span')).toHaveText('4')
	}
	await expect(highlight).toBeInViewport({ ratio: 0.95 })
	await expect
		.poll(() =>
			highlight.locator('p').evaluate((p) => {
				const r = p.getBoundingClientRect()
				return document.elementFromPoint(r.left + 18, r.top + r.height / 2) === p
			}),
		)
		.toBe(true)
	await shot('matched')
	await expect(
		page.locator(legacy ? '.note-transcript input:checked' : '.transcript input:checked'),
	).toHaveCount(0)
	if (zh) await expect(article).toBeHidden()
	const all = legacy
		? page.locator('.note-transcripts__browsing button').last()
		: transcript.getByRole('button', { name: zh ? '从头' : 'First', exact: true })
	await all.click()
	await expect(highlight).toHaveCount(0)
	await expect(page.locator(legacy ? '.note-transcript' : '.transcript .row').first()).toContainText(
		'基础力学第一讲',
	)
	await send('上一次录音的内容在哪')
	await expect(highlight).toContainText('年度考核')
	if (!legacy) await expect(page.locator('[data-voice-section="transcript"] .digits')).toHaveText('1')
	await expect(active).toContainText('Green classroom')
	await shot('recorded-last')
	const queries = requests.filter((r) => r.path === '/api/v2/notes/lookup')
	assert.ok(queries.length >= 4)
	assert.ok(queries.every((r) => r.method === 'POST' && !new URL(r.text).search))
	assert.ok(
		!requests.some(
			(r) =>
				r.text.includes(encodeURIComponent('基础力学')) ||
				r.text.includes('基础力学') ||
				r.path.includes('/speech/') ||
				r.path.includes('navigation/intent'),
		),
	)
}
