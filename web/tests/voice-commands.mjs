/** Post-transcription, against real synthetic projects and unprivileged sessions.
 * Microphone and external services must not be used by keyboard commands. */
import assert from 'node:assert/strict'
export async function spoken({ page, api, base, width, zh, legacy, expect, inside, shot, mode }) {
	const alpha = await api('/projects', { title: '星海' })
	const first = await api('/projects/' + alpha.id)
	const stage = first.views.find((view) => view.view_kind === 'kanban')
	const board = '/projects/' + alpha.id + '/' + stage.id
	const panel = page.locator(legacy ? '[data-navigation-panel]' : 'dialog.voice-unit')
	const field = legacy
		? page.locator('[data-navigation-input]')
		: panel.getByRole('textbox', { name: zh ? '输入指令' : 'Type a command' })
	const trigger = legacy
		? page.locator('[data-navigation-trigger]:visible').first()
		: page.getByRole('button', { name: zh ? '语音控制' : 'Voice control', exact: true })
	const choices = panel.locator(legacy ? '[data-navigation-choice]' : '.v-body > ol button')
	const hops = [],
		external = [],
		writes = []
	let documents = 0
	page.on('request', (req) => {
		const u = new URL(req.url())
		if (req.resourceType() === 'document') documents++
		if (u.pathname.includes('/ai/navigation/') && req.method() !== 'GET') external.push(req.method())
		if (req.method() !== 'GET' && /^\/api\/v2\/(?:projects|tasks|ai\/conversations)\b/.test(u.pathname))
			writes.push(req.method() + ' ' + u.pathname)
	})
	page.on('framenavigated', (frame) => {
		if (frame === page.mainFrame()) hops.push(new URL(frame.url()).pathname)
	})
	page.on('websocket', (socket) => {
		if (socket.url().includes('/speech/')) external.push('microphone')
	})
	await page.addInitScript(() => {
		window.micCount = 0
		if (navigator.mediaDevices)
			navigator.mediaDevices.getUserMedia = async () => {
				window.micCount++
				throw new Error('No microphone expected')
			}
	})
	async function open() {
		if (!(await panel.isVisible())) await (zh ? trigger.tap() : trigger.click())
		if (!legacy && !(await field.isVisible())) {
			const expand = panel.getByRole('button', { name: zh ? '展开' : 'Expand', exact: true })
			if (await expand.isVisible()) await (zh ? expand.tap() : expand.click())
		}
		await inside(field, width, 'Voice entry')
	}
	async function say(words) {
		await open()
		await field.fill(words)
		if (legacy) {
			await field.press('Enter')
			return
		}
		const run = panel.getByRole('button', { name: zh ? '执行指令' : 'Run command', exact: true })
		await (zh ? run.tap() : run.click())
	}
	async function arrive(path) {
		await expect(page).toHaveURL((url) => url.pathname === path)
	}
	if (mode) {
		const { destinations } = await import('./voice-examples.mjs')
		await destinations({
			page,
			api,
			base,
			width,
			zh,
			legacy,
			expect,
			inside,
			shot,
			mode,
			alpha,
			board,
			panel,
			field,
			open,
			say,
			arrive,
		})
		assert.equal(documents, 1)
		assert.equal(await page.evaluate(() => window.micCount), 0)
		assert.deepEqual(external, [])
		assert.deepEqual(writes, [])
		return
	}
	const beta = await api('/projects', { title: '外勤' })
	const other = await api('/projects/' + beta.id + '/tasks', { title: '课前准备' })
	const target = await api('/projects/' + alpha.id + '/tasks', { title: '课前准备' })
	const outside = await api('/projects/' + beta.id + '/tasks', { title: '讲课计划' })
	async function returnTrip() {
		await page.goto(base + '/')
		await expect(trigger).toBeVisible()
		const origin = documents
		const back = page.locator('[data-navigation-return]')
		// The Drive scenario deliberately leaves continuous mode selected.
		// Test the separate single-command receipt before switching back.
		await open()
		const single = panel.locator(legacy ? '[data-navigation-mode="single"]' : '.v-mode button:first-child')
		await single.click()
		await expect(single).toHaveAttribute('aria-pressed', 'true')
		await say('打开日历')
		await arrive('/calendar')
		await say('打开笔记')
		await arrive('/notes')
		await expect(back).toHaveCount(1)
		await expect(back).toHaveAttribute('href', '/calendar')
		await inside(back, width, 'Single return link')
		await shot('spoken-return')
		if (!legacy) {
			const add = page.getByRole('button', { name: zh ? '新建笔记' : 'New note', exact: true })
			await expect(add).toBeVisible()
			await expect
				.poll(() =>
					add.evaluate((el) => {
						const r = el.getBoundingClientRect()
						return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
					}),
				)
				.toBe(true)
			if (zh) await add.tap({ trial: true })
			else await add.click({ trial: true })
		}
		await (zh ? back.tap() : back.click())
		await arrive('/calendar')
		await expect(back).toHaveCount(0)
		await say('打开日历')
		await expect(legacy ? page.locator('.arrival') : panel.locator('.v-output')).toContainText(
			zh ? /当前|已经|已在|就在/ : /already here/i,
		)
		await expect(back).toHaveCount(0)
		await say(legacy ? '回到上一页' : '前进')
		await arrive('/notes')
		await open()
		await panel.locator(legacy ? '[data-navigation-mode="continuous"]' : '.v-mode button:last-child').click()
		await say('Open drive')
		await arrive('/drive')
		if (!legacy || !zh) await expect(field).toBeFocused()
		else await field.tap()
		await expect(panel).toBeVisible()
		assert.ok(!(await panel.evaluate((p) => p.matches(':modal'))))
		await expect(field).toBeEditable()
		await page.keyboard.type('Open notes')
		await expect(field).toHaveValue('Open notes')
		await field.press('Enter')
		await arrive('/notes')
		if (!legacy || !zh) await expect(field).toBeFocused()
		await field.press('Escape')
		await expect(panel).toBeHidden()
		if (!legacy) await expect(page.locator('#main-content')).toHaveCSS('padding-top', '0px')
		assert.equal(documents, origin)
		console.log('PASS return, no-op, spoken forward, and consecutive typed commands', width)
	}
	async function navigationIsland() {
		const initial = '/drive?view=team&project=' + alpha.id + '&type=image'
		const initialScope = (url) =>
			url.pathname === '/drive' &&
			url.searchParams.get('view') === 'team' &&
			url.searchParams.get('project') === String(alpha.id) &&
			url.searchParams.get('type') === 'image' &&
			!url.searchParams.has('file')
		await page.goto(base + initial)
		await expect(trigger).toBeVisible()
		const documentCount = documents
		const island = page.locator('[data-navigation-island]')
		const back = island.getByRole('button', { name: zh ? '返回' : 'Back', exact: true })
		const forward = island.getByRole('button', { name: zh ? '前进' : 'Forward', exact: true })
		const up = island.getByRole('button', { name: zh ? '上一级' : 'Up one level', exact: true })
		await expect(up).toBeVisible()
		await expect(forward).toHaveCount(0)
		const projectPicker = page.getByRole('combobox', {
			name: zh ? '选择项目' : 'Choose project',
			exact: true,
		})
		await expect(projectPicker).toHaveValue(String(alpha.id))

		await say('打开休养生息睡眠')
		await expect(page).toHaveURL(
			(url) => url.pathname === '/wellness' && url.searchParams.get('tab') === 'sleep',
		)
		await page.keyboard.press('Escape')
		await expect(panel).toBeHidden()
		await expect(back).toBeVisible()
		await inside(back, width, 'Navigation back')
		await expect(
			page.getByRole('link', { name: zh ? '睡眠' : 'Sleep', exact: true }),
		).toHaveAttribute('aria-current', 'page')
		await shot('navigation-island')

		await page.emulateMedia({ reducedMotion: 'reduce' })
		await expect(island.locator('.edge')).toHaveCSS('animation-name', 'none')
		await back.focus()
		await page.keyboard.press('Enter')
		await expect(page).toHaveURL(initialScope)
		await expect(projectPicker).toHaveValue(String(alpha.id))
		await expect(forward).toBeVisible()
		await (zh ? forward.tap() : forward.click())
		await expect(page).toHaveURL(
			(url) => url.pathname === '/wellness' && url.searchParams.get('tab') === 'sleep',
		)
		await page.emulateMedia({ reducedMotion: 'no-preference' })

		await say('Open notes shared with me')
		await expect(page).toHaveURL(
			(url) => url.pathname === '/notes' && url.searchParams.get('scope') === 'incoming',
		)
		await expect(
			page.getByRole('button', { name: zh ? '共享给我' : 'With me', exact: true }),
		).toHaveAttribute('aria-pressed', 'true')
		await say(zh ? '打开星海项目的文件' : 'Open project 星海 files')
		await expect(page).toHaveURL(
			(url) =>
				url.pathname === '/drive' &&
				url.searchParams.get('view') === 'team' &&
				url.searchParams.get('project') === String(alpha.id),
		)
		await expect(projectPicker).toHaveValue(String(alpha.id))
		await say('网盘里的临时音频')
		await expect(page).toHaveURL(
			(url) =>
				url.pathname === '/drive' &&
				url.searchParams.get('view') === 'temporary' &&
				url.searchParams.get('type') === 'audio',
		)
		assert.equal(documents, documentCount)
		await page.keyboard.press('Escape')

		await page.goto(base + initial + '&file=9007199254740991')
		const linkDocument = documents
		await expect(up).toBeVisible()
		await (zh ? up.tap() : up.click())
		await expect(page).toHaveURL(initialScope)
		assert.equal(documents, linkDocument)
		console.log(
			'PASS top navigation, scoped return and forward, reduced motion and current destinations',
			width,
		)
	}
	async function calendar() {
		const url = '/calendar?project=' + alpha.id + '&date=2026-01-31&view=day&at=11:30&important=1&zoom=145'
		await page.goto(base + url)
		await expect(trigger).toBeVisible()
		const origin = documents
		for (const [text, view, date, at] of [
			['往后翻一天', 'day', '2026-02-01', '11:30'],
			['move one week ahead', 'week', '2026-02-08', null],
			['向前一个月', 'month', '2026-01-08', null],
			['下一页', 'month', '2026-02-08', null],
			['上一页', 'month', '2026-01-08', null],
		]) {
			await say(text)
			await expect(page).toHaveURL(
				(url) =>
					url.pathname === '/calendar' &&
					url.searchParams.get('date') === date &&
					url.searchParams.get('view') === view,
			)
			const params = new URL(page.url()).searchParams
			for (const [name, value] of Object.entries({
				at,
				important: '1',
				zoom: '145',
				project: String(alpha.id),
			}))
				assert.equal(params.get(name), value, view + ' ' + name)
			assert.equal(documents, origin)
		}
		console.log('PASS five calendar positions and retained filters', width)
	}
	async function scope() {
		const second = await api('/projects/' + beta.id)
		const secondView = second.views.find((item) => item.view_kind === 'kanban')
		const otherBoard = '/projects/' + beta.id + '/' + secondView.id
		const directory = '/projects/' + beta.id + '/views/' + secondView.id + '/buckets'
		const lane = await api(directory, { title: '试讲复盘' })
		assert.ok(lane.id > 0)
		await page.goto(base + '/')
		await expect(trigger).toBeVisible()
		const origin = documents
		await say('我想看星骸的看板')
		await expect(choices).toHaveCount(1)
		await say('又是这个')
		await expect(choices).toHaveCount(1)
		await arrive('/')
		await say('不是这个')
		await expect(choices).toHaveCount(0)
		await say('就是这个')
		await arrive('/')
		await say('我想看星骸的看板')
		await expect(choices).toHaveCount(1)
		await say('打开二月三十号的日程')
		await expect(choices).toHaveCount(0)
		await say('就是这个')
		await arrive('/')
		await say('星海项目明天的日程')
		await expect(page).toHaveURL(
			(url) => url.pathname === '/calendar' && url.searchParams.get('project') === String(alpha.id),
		)
		await say('当前项目的看板')
		await arrive(board)
		await expect(page.locator(legacy ? '.kanban' : '[data-board]')).toBeVisible()
		await say('打开外勤项目看板的试讲复盘那一列')
		await arrive(otherBoard)
		const column = page.locator(
			legacy ? '[data-bucket-id="' + lane.id + '"].bucket' : '[data-lane="' + lane.id + '"]',
		)
		await expect(column).toBeInViewport({ ratio: 0.4 })
		await shot('spoken-column')
		await say('打开当前项目的共享界面')
		await arrive('/projects/' + beta.id + '/settings/share')
		if (!legacy) {
			// A stale project index cannot by itself authorise a settings route.
			await say('当前项目的看板')
			await arrive(otherBoard)
			await expect(column).toBeVisible()
			const path = '**/api/v2/projects/' + beta.id
			let checked = 0
			const deny = async (route) => {
				const upstream = await route.fetch()
				assert.equal(upstream.status(), 200)
				checked++
				await route.fulfill({ response: upstream, json: { ...(await upstream.json()), max_permission: 0 } })
			}
			await page.route(path, deny)
			try {
				await say('打开当前项目的共享界面')
				await expect.poll(() => checked).toBeGreaterThan(0)
				await arrive(otherBoard)
				await expect(choices).toHaveCount(0)
				const before = checked
				await say('我想看当前项目的背景图设置')
				await expect.poll(() => checked).toBeGreaterThan(before)
				await arrive(otherBoard)
				await expect(choices).toHaveCount(0)
			} finally {
				await page.unroute(path, deny)
			}
		}
		assert.equal(documents, origin)
		console.log(
			'PASS reject uncertain confirmations, current project scoped calendar to board and named column',
			width,
		)
	}
	await page.goto(base + '/')
	await expect(trigger).toBeVisible()
	const doc = documents
	await say('打开日历不是王盘')
	await expect(panel).toContainText(zh ? (legacy ? '改了主意' : '没听清你最后的选择') : /correction/i)
	await arrive('/')
	if (!legacy) {
		await field.fill('打开王盘')
		await field.dispatchEvent('compositionstart')
		await field.press('Enter')
		await expect(field).toHaveValue('打开王盘')
		await arrive('/')
		await field.dispatchEvent('compositionend')
	}
	await say('打开王盘')
	await expect(choices).toHaveCount(1)
	await arrive('/')
	await say('就是这个')
	await arrive('/drive')
	await say('打开星骸的看板')
	await expect(choices).toContainText(['星海'])
	await arrive('/drive')
	await shot('spoken-proposal')
	await say('是的')
	await arrive(board)
	await say('打开星海项目里的任务讲课计划')
	await expect(panel).toContainText(/No match|没找到|没有匹配|未找到|找不到|没有找到/i)
	await arrive(board)
	await say('课前准备')
	await arrive('/tasks/' + target.id)
	assert.ok(!hops.includes('/tasks/' + other.id) && !hops.includes('/tasks/' + outside.id))
	assert.equal(documents, doc)
	console.log('PASS correction, homophone and task repair without outside match', width)
	await calendar()
	await page.goto(base + '/')
	await expect(trigger).toBeVisible()
	const startDrive = documents
	await open()
	await panel.locator(legacy ? '[data-navigation-mode="continuous"]' : '.v-mode button:last-child').click()
	await say('打开网盘回收站')
	await expect(page).toHaveURL(
		(url) => url.pathname === '/drive' && url.searchParams.get(legacy ? 'show' : 'view') === 'trash',
	)
	const modeButton = (text) => page.locator('.modes').getByRole('button', { name: text, exact: true })
	if (legacy) await expect(page.locator('.drive-trash-toggle')).toHaveClass(/is-active/)
	else await expect(modeButton(zh ? '回收站' : 'Trash')).toHaveAttribute('aria-pressed', 'true')
	await say('网盘里的置顶文件')
	await expect(page).toHaveURL(
		(url) => url.pathname === '/drive' && url.searchParams.get('show') === 'pinned',
	)
	await shot('spoken-pinned')
	await page.keyboard.press('Escape')
	await expect(panel).toBeHidden()
	if (legacy) {
		const pin = page.locator('.drive-toggle-input')
		await expect(pin).toBeChecked()
		await expect(page.locator('.drive-trash-toggle')).not.toHaveClass(/is-active/)
		await pin.uncheck({ force: true })
	} else {
		await expect(modeButton(zh ? '置顶' : 'Pinned')).toHaveAttribute('aria-pressed', 'true')
		await expect(modeButton(zh ? '回收站' : 'Trash')).toHaveAttribute('aria-pressed', 'false')
		const files = modeButton(zh ? '全部文件' : 'Files')
		await (zh ? files.tap() : files.click())
		await expect(files).toHaveAttribute('aria-pressed', 'true')
	}
	await expect(page).toHaveURL((url) => url.pathname === '/drive' && !url.searchParams.has('show'))
	assert.equal(documents, startDrive)
	console.log('PASS continuous Drive commands, visible views and manual exit in the same page', width)
	await returnTrip()
	if (!legacy) await navigationIsland()
	await scope()
	assert.equal(await page.evaluate(() => window.micCount), 0)
	assert.deepEqual(external, [])
	assert.deepEqual(writes, [])
}
