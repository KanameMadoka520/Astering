import assert from 'node:assert/strict'

const aliasesPath = '/ai/navigation/aliases'

export async function spokenAliases({ actor, owner, project, base, width, zh, legacy, expect, inside }) {
	const { page, context, username, api, headers, shot } = actor
	const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
	assert.ok(board?.id && project.views[0].view_kind !== 'kanban', 'fixture has a separate default list')
	const boardPath = `/projects/${project.id}/${board.id}`
	const membership = `/projects/${project.id}/users`
	const write = []
	const refused = []
	const sockets = []
	let mediaCalls = 0
	const countMedia = (tab) => tab.evaluate(() => window.voiceAliasMediaCalls)
	const press = (node) => (width < 840 ? node.tap() : node.click())
	const list = () => api(aliasesPath)
	const nameAt = (book, name) =>
		book
			.locator('[data-voice-alias-item], .v-line')
			.filter({
				has: book.page().getByText(name, { exact: true }),
			})
			.first()
	const responseFor = (tab) =>
		tab.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/v2' + aliasesPath &&
				response.request().method() === 'POST',
		)
	const submit = async (tab, node, status) => {
		const receipt = responseFor(tab)
		await press(node)
		assert.equal((await receipt).status(), status)
	}
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== base) {
			refused.push('external')
			return route.abort()
		}
		if (
			/^\/api\/v2\/(?:ai\/navigation\/(?:intent|recognize|transcribe|stream|audio)|ai\/conversations\/.*\/turns|(?:ai\/)?speech\/)/.test(
				url.pathname,
			)
		) {
			refused.push('voice or model')
			return route.abort()
		}
		return route.continue()
	})
	await context.routeWebSocket(/\/(?:ai\/navigation|(?:ai\/)?speech)\//, (socket) => {
		refused.push('voice or model socket')
		return socket.close({ code: 1008, reason: 'Lab prevents media capture' })
	})
	await context.exposeBinding('recordLabVoiceMediaCall', () => {
		mediaCalls++
	})
	await context.addInitScript(() => {
		window.voiceAliasMediaCalls = 0
		const denied = () => {
			window.voiceAliasMediaCalls++
			void window.recordLabVoiceMediaCall()
			throw new DOMException('Lab prevents media capture', 'NotAllowedError')
		}
		if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = denied
		for (const Recognition of [window.SpeechRecognition, window.webkitSpeechRecognition]) {
			if (Recognition?.prototype) Recognition.prototype.start = denied
		}
	})
	context.on('request', (request) => {
		if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v2' + aliasesPath)
			write.push(1)
	})
	const collectSockets = (tab) =>
		tab.on('websocket', (socket) => {
			if (/\/ai\/navigation|\/speech/.test(new URL(socket.url()).pathname)) sockets.push(1)
		})
	collectSockets(page)
	await owner.api(membership, { username, permission: 0 })
	assert.equal((await api(`/projects/${project.id}`)).id, project.id)
	const alternate = await context.newPage()
	alternate.setDefaultTimeout(15500)
	collectSockets(alternate)
	function controls(tab) {
		const panel = tab.locator(legacy ? '[data-navigation-panel]' : 'dialog.voice-unit')
		const trigger = legacy
			? tab.locator('[data-navigation-trigger]:visible').first()
			: tab.getByRole('button', { name: zh ? '语音控制' : 'Voice control', exact: true })
		const input = legacy
			? panel.locator('[data-navigation-input]')
			: panel.getByRole('textbox', { name: zh ? '输入指令' : 'Type a command' })
		const setting = legacy
			? panel.locator('[data-navigation-options] > summary')
			: panel.getByRole('button', { name: zh ? '语音设置' : 'Voice settings', exact: true })
		const book = legacy
			? panel.locator('[data-navigation-aliases]')
			: panel.locator('details').filter({ hasText: zh ? '我的快捷口令' : 'My shortcuts' })
		const phrase = legacy
			? book.locator('[data-voice-alias-input]')
			: book.getByRole('textbox', { name: zh ? '快捷口令' : 'Shortcut', exact: true })
		const target = book.getByRole('combobox').first()
		const save = legacy
			? book.locator('[data-voice-alias-save]')
			: book.locator('form').getByRole('button', { name: zh ? /^(添加|保存)$/ : /^(Add|Save)$/ })
		const row = (name) => nameAt(book, name)
		const edit = (name) =>
			legacy
				? row(name).locator('[data-voice-alias-edit]')
				: row(name).getByRole('button', { name: (zh ? '编辑口令 ' : 'Edit shortcut ') + name, exact: true })
		const remove = (name) =>
			legacy
				? row(name).locator('[data-voice-alias-remove]')
				: row(name).getByRole('button', { name: (zh ? '删除口令 ' : 'Remove shortcut ') + name, exact: true })
		const feedback = legacy ? book.locator('.feedback').last() : book.getByRole('alert')
		const open = async () => {
			if (!(await panel.isVisible())) await press(trigger)
			await inside(input, width, 'voice command field')
		}
		const setup = async () => {
			await open()
			if (!(await book.isVisible())) await press(setting)
			if (!(await phrase.isVisible())) await press(book.locator('summary'))
			await expect(phrase).toBeVisible()
		}
		const send = async (text) => {
			await open()
			await input.fill(text)
			await input.press('Enter')
		}
		return { panel, book, phrase, target, save, row, edit, remove, feedback, setup, send }
	}
	const local = controls(page)
	const remote = controls(alternate)
	const initial = '早自习' + width
	const renamed = '开班' + width
	const drafted = '青石小路' + width
	const other = '周末班级' + width
	const late = '松影书架' + width
	const calendarName = async (editor, name) => {
		await editor.target.selectOption('calendar')
		await editor.phrase.fill(name)
	}
	let stage = 'open project alias settings'
	try {
		await page.goto(base + boardPath)
		await expect(page.locator(legacy ? '.kanban' : '.ba-board[data-board]')).toBeVisible()
		await local.setup()
		await expect(local.target).toHaveValue('current')
		await local.phrase.fill('停止')
		await expect(local.save).toBeDisabled()
		assert.equal(write.length, 0)
		await local.phrase.fill(initial)
		await submit(page, local.save, 200)
		await expect(local.row(initial)).toContainText('#' + project.id)
		stage = 'bookmark references the board while the project defaults to a list'
		const record = (await list()).aliases.find(({ phrase }) => phrase === initial)
		assert.equal(record.resource_id, project.id)
		console.log(width, 'stored destination', record.page, 'rename buttons', await local.edit(initial).count())

		stage = 'reject duplicate and rename without changing the saved destination'
		await local.phrase.fill(initial + ' ')
		await expect(local.save).toBeDisabled()
		assert.equal(write.length, 1)
		await expect(local.edit(initial)).toBeVisible()
		await press(local.edit(initial))
		await expect(local.phrase).toBeFocused()
		await local.phrase.fill(renamed)
		await submit(page, local.save, 200)
		await expect(local.row(renamed)).toBeVisible()
		assert.equal((await list()).aliases.find(({ phrase }) => phrase === renamed).page, 'board')
		assert.equal(
			(await list()).aliases.some(({ phrase }) => phrase === initial),
			false,
		)
		await local.row(renamed).scrollIntoViewIfNeeded()
		await expect(local.row(renamed).locator('svg')).toHaveCount(2)
		await inside(local.panel, width, 'alias panel')
		if (!legacy) {
			const edit = local.edit(renamed)
			const remove = local.remove(renamed)
			await inside(edit, width, 'alias edit button')
			await inside(remove, width, 'alias remove button')
			const editBox = await edit.boundingBox()
			const removeBox = await remove.boundingBox()
			assert.ok(editBox.width >= 44 && editBox.height >= 44)
			assert.ok(removeBox.width >= 44 && removeBox.height >= 44)
			assert.ok(editBox.x + editBox.width <= removeBox.x && Math.abs(editBox.y - removeBox.y) < 1)
		}
		await shot('rich-shortcut-on-board')

		stage = 'cold document resolves only the persisted board bookmark'
		assert.equal(await countMedia(page), 0)
		await page.goto(base + '/')
		await local.send('打开' + renamed)
		await expect(page).toHaveURL(base + boardPath)
		if (!legacy) {
			await expect(local.panel.getByText(zh ? /已打开.*看板/ : /Opened.*Board/)).toBeVisible()
			await expect(local.panel.getByRole('link', { name: zh ? '返回上一页' : 'Go back' })).toBeVisible()
			await expect(page.locator('.ba-board[data-board]')).toBeVisible()
			await shot('cold-shortcut-board-receipt')
			await press(local.panel.getByRole('button', { name: zh ? '关闭语音面板' : 'Close voice panel' }))
		}
		await expect(local.panel).toHaveCount(0)
		assert.equal(await countMedia(page), 0)
		stage = 'revoked project is not opened by the existing bookmark'
		const revoked = await owner.context.request.delete(base + '/api/v2' + membership + '/' + username, {
			headers: owner.headers,
		})
		assert.ok([200, 204].includes(revoked.status()))
		const denied = await context.request.get(base + '/api/v2/projects/' + project.id, { headers })
		assert.ok([403, 404].includes(denied.status()))
		await page.goto(base + '/')
		await local.send('打开' + renamed)
		await expect(local.panel.getByText(zh ? /没找到你能访问|没有找到匹配/ : /No match/i)).toBeVisible()
		await expect(page).toHaveURL(base + '/')
		await expect(local.panel.getByText(project.title, { exact: true })).toHaveCount(0)
		await shot('revoked-project-shortcut')

		stage = 'first removal action writes nothing and may be cancelled'
		await local.setup()
		await press(local.remove(renamed))
		await expect(local.row(renamed)).toBeVisible()
		assert.equal(write.length, 2)
		const cancel = local.row(renamed).getByRole('button', { name: zh ? '取消' : 'Cancel', exact: true })
		if (!legacy) await expect(cancel).toBeFocused()
		await press(cancel)
		await expect(local.remove(renamed)).toBeEnabled()
		assert.equal(write.length, 2)
		await press(local.remove(renamed))
		const confirm = (editor, name) =>
			legacy
				? editor.remove(name)
				: editor.row(name).getByRole('button', { name: zh ? '确认删除' : 'Confirm removal', exact: true })
		await submit(page, confirm(local, renamed), 200)
		await expect(local.row(renamed)).toHaveCount(0)
		assert.deepEqual((await list()).aliases ?? [], [])

		stage = 'concurrent real aliases return 409 and preserve a draft for explicit retry'
		await alternate.goto(base + '/')
		await remote.setup()
		await calendarName(local, drafted)
		await calendarName(remote, other)
		await submit(alternate, remote.save, 200)
		let failedReads = 0
		const url = '**/api/v2' + aliasesPath
		const loseRead = (route) => {
			if (route.request().method() !== 'GET' || failedReads++) return route.continue()
			return route.fulfill({ status: 503, contentType: 'text/html', body: 'Lab shortcut read unavailable' })
		}
		if (!legacy && width === 320) await page.route(url, loseRead)
		await submit(page, local.save, 409)
		if (!legacy && width === 320) {
			await expect(local.feedback).toContainText('Reload shortcuts')
			await expect(local.save).toBeDisabled()
			await expect(local.phrase).toHaveValue(drafted)
			assert.equal(failedReads, 1)
			await shot('shortcut-revision-read-failed')
			await press(local.book.getByRole('button', { name: 'Reload shortcuts', exact: true }))
			await expect(local.save).toBeEnabled()
			await page.unroute(url, loseRead)
			assert.equal(failedReads, 2)
			assert.equal(write.length, 5)
		}
		await expect(local.row(other)).toBeVisible()
		await expect(local.phrase).toHaveValue(drafted)
		if (legacy || width !== 320)
			await expect(local.feedback).toContainText(zh ? /另一处|另一个/ : /another session/i)
		await shot('shortcut-real-revision-conflict')
		await submit(page, local.save, 200)
		await expect(local.row(drafted)).toBeVisible()

		stage = 'a stale removal never removes a later tab’s shortcut'
		await alternate.reload()
		await remote.setup()
		await calendarName(remote, late)
		await press(local.remove(other))
		assert.equal(write.length, 6)
		await submit(alternate, remote.save, 200)
		await submit(page, confirm(local, other), 409)
		await expect(local.row(late)).toBeVisible()
		await expect(local.row(other)).toBeVisible()
		await expect(local.remove(other)).toBeEnabled()
		await press(local.remove(other))
		await submit(page, confirm(local, other), 200)
		assert.deepEqual((await list()).aliases.map(({ phrase }) => phrase).sort(), [drafted, late].sort())
		assert.deepEqual((await owner.api(aliasesPath)).aliases ?? [], [])
		assert.equal(write.length, 9)
		if (!legacy && width === 320) {
			stage = 'unknown POST outcome needs explicit read and cannot duplicate the shortcut'
			const uncertain = '竹林文库' + width
			const loseReceipt = async (route) => {
				if (route.request().method() !== 'POST') return route.continue()
				const response = await route.fetch({ maxRedirects: 0 })
				assert.equal(response.status(), 200)
				return route.fulfill({ status: 503, contentType: 'text/html', body: 'Lab lost the save receipt' })
			}
			await page.route(url, loseReceipt)
			await calendarName(local, uncertain)
			await submit(page, local.save, 503)
			await expect(local.feedback).toContainText('Reload shortcuts')
			await expect(local.phrase).toHaveValue(uncertain)
			await expect(local.save).toBeDisabled()
			await shot('shortcut-save-receipt-lost')
			await page.unroute(url, loseReceipt)
			await press(local.book.getByRole('button', { name: 'Reload shortcuts', exact: true }))
			await expect(local.row(uncertain)).toBeVisible()
			await expect(local.save).toBeDisabled()
			assert.equal((await list()).aliases.filter(({ phrase }) => phrase === uncertain).length, 1)
			assert.equal(write.length, 10)
		}
		stage = 'saved calendar shortcuts open after the document is reloaded'
		await page.goto(base + '/')
		await local.send('打开' + drafted)
		await expect(page).toHaveURL((url) => url.pathname === '/calendar')
		assert.equal(await countMedia(page), 0)
		assert.equal(await countMedia(alternate), 0)
		assert.equal(mediaCalls, 0)
		assert.deepEqual(refused, [])
		assert.deepEqual(sockets, [])
		console.log(
			width,
			'project access after revocation',
			denied.status(),
			'alias POST attempts',
			write.length,
		)
		console.log(width, 'calendar alias opened from a cold home; microphone, speech sockets and model calls 0')
	} catch (error) {
		console.log(width, stage)
		await shot('aliases-failure').catch(() => undefined)
		throw error
	} finally {
		await alternate.close()
	}
}
