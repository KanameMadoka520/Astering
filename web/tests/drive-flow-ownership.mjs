import assert from 'node:assert/strict'

export async function driveSurfaces({ owner, actor, button, row, shot, visit, expect, legacy }) {
	const fileName = 'details-surface.txt'
	await owner.upload({
		name: fileName,
		mimeType: 'text/plain',
		buffer: Buffer.from('Synthetic Drive details'),
	})
	for (const width of [1440, 360]) {
		const { page, context, request, errors, external } = await actor('mapper', width, 720)
		const theme = (color_schema) =>
			request('/user/settings/general', { frontend_settings: { color_schema } }, 'PATCH', [200, 204, 304], {
				'content-type': 'application/merge-patch+json',
			})
		await theme('light')
		await visit(page, '/drive')
		const card = row(page, fileName)
		const open = legacy ? button(card, 'Details and usages') : card
		await open.click()
		const dialog = page.getByRole('dialog', {
			name: legacy ? 'Details and usages' : 'Details and references',
		})
		const close = button(dialog, legacy ? 'Close dialog' : 'Close')
		const field = dialog.getByLabel(legacy ? 'File name' : 'Name', { exact: true })
		const surface = legacy ? dialog.locator('.drive-details') : dialog
		await expect(dialog).toHaveCSS('opacity', '1')
		await assertSurface(dialog, close, width, legacy)
		const light = await surface.evaluate((node) => getComputedStyle(node).backgroundColor)
		await shot(page, `${width}-details-light`)
		await page.evaluate((oldClient) => {
			const root = document.documentElement
			if (oldClient) root.classList.replace('light', 'dark')
			else root.dataset.tone = 'dark'
		}, legacy)
		await expect(surface).not.toHaveCSS('background-color', light)
		const dark = await surface.evaluate((node) => getComputedStyle(node).backgroundColor)
		await expect(field).toHaveCSS('background-color', dark)
		await expect(field).toHaveValue(fileName)
		await assertSurface(dialog, close, width, legacy)
		await theme('dark')
		await visit(page, '/drive')
		await open.click()
		await expect(surface).toHaveCSS('background-color', dark)
		await expect(field).toHaveCSS('background-color', dark)
		const colors = await field.evaluate((node) => {
			const { color, backgroundColor } = getComputedStyle(node)
			return [color, backgroundColor]
		})
		assert.ok(contrast(...colors) >= 4.5, 'file name remains readable at its real dark settings')
		await assertSurface(dialog, close, width, legacy)
		await shot(page, `${width}-details-dark`)
		await close.click()
		await expect(dialog).not.toBeVisible()
		const search = page.getByRole('searchbox')
		await search.fill('nothing-matches')
		await expect(card).toHaveCount(0)
		await button(page, 'Clear filters').click()
		await expect(card).toHaveCount(1)
		await expect(search).toHaveValue('')
		assert.deepEqual(errors, [])
		assert.equal(external.size, 0)
		await context.close()
		console.log(
			'PASS',
			width,
			'opaque and centered details; panel and file input share the dark surface',
			dark,
		)
	}
}

function contrast(foreground, background) {
	const luminance = (color) => {
		const [red, green, blue] = color
			.match(/\d+/g)
			.slice(0, 3)
			.map((component) => {
				const sRGB = Number(component) / 255
				return sRGB <= 0.04045 ? sRGB / 12.92 : ((sRGB + 0.055) / 1.055) ** 2.4
			})
		return 0.2126 * red + 0.7152 * green + 0.0722 * blue
	}
	const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a)
	return (lighter + 0.05) / (darker + 0.05)
}

export async function driveOwnership({
	owner,
	actor,
	button,
	row,
	shot,
	visit,
	expect,
	legacy,
	retryCatalog,
}) {
	const fileName = 'equipment-register-original.txt'
	const bytes = Buffer.from('This laboratory file is held under a separate account.')
	const ownerName = 'SyntheticDriveOwner'.repeat(5)
	const taskTitle = 'Restricted project attachment inspection'
	const file = await owner.upload({ name: fileName, mimeType: 'text/plain', buffer: bytes })
	const original = '/drive/files/' + file.file_id
	const usage = original + '/usages'
	const settings = (person, language, tone) =>
		person.request(
			'/user/settings/general',
			{ name: ownerName, language, frontend_settings: { color_schema: tone } },
			'PATCH',
			[200, 204, 304],
			{ 'content-type': 'application/merge-patch+json' },
		)
	const inspect = (page, zh) => {
		const card = row(page, fileName)
		return legacy ? button(card, zh ? '详情与使用位置' : 'Details and usages') : card
	}
	const panel = (page, zh) =>
		page.getByRole('dialog', {
			name: zh ? '详情与使用位置' : legacy ? 'Details and usages' : 'Details and references',
		})
	const close = (dialog, zh) =>
		button(dialog, zh ? (legacy ? '关闭对话框' : '关闭') : legacy ? 'Close dialog' : 'Close')

	console.log('checking file owner, opaque details and close control')
	const desk = await actor('mapper', 1440, 900)
	await settings(desk, 'en', 'light')
	await visit(desk.page, '/drive')
	await inspect(desk.page, false).click()
	const desktop = panel(desk.page, false)
	await expect(desktop.getByText(ownerName, { exact: legacy })).toBeVisible()
	await expect(desktop).toHaveCSS('opacity', '1')
	await expect(
		desktop.getByText(legacy ? 'No locations currently reference this file.' : 'No references found.', {
			exact: true,
		}),
	).toBeVisible()
	assert.deepEqual(await owner.call(usage), [])
	await assertSurface(desktop, close(desktop, false), 1440, legacy)
	await shot(desk.page, '1440-owner-and-detail')
	await close(desktop, false).click()
	await expect(desktop).toHaveCount(0)
	await desk.context.close()

	const phone = await actor('mapper', 360)
	await settings(phone, 'zh-CN', 'dark')
	const { page } = phone
	const writes = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.method() === 'GET') return
		if (/^\/api\/v2\/(?:drive|tasks|projects)(?:\/|$)/.test(path)) writes.push(path)
	})
	await visit(page, '/drive')
	await inspect(page, true).tap()
	const dialog = panel(page, true)
	await expect(dialog.getByText(ownerName, { exact: legacy })).toBeVisible()
	await expect(
		dialog.getByText(legacy ? '当前没有位置引用此文件。' : '未发现引用。', { exact: true }),
	).toBeVisible()
	await assertSurface(dialog, close(dialog, true), 360, legacy)
	const rules = dialog.locator(legacy ? '.drive-reference-rules' : 'details.rules')
	await expect(rules).toHaveJSProperty('open', false)
	await rules.locator('summary').tap()
	await expect(rules).toHaveJSProperty('open', true)
	await expect(rules).toContainText(/永久删除/)
	await shot(page, '360-dark-owner-and-detail')

	const projectOwner = await actor('reader')
	const project = await projectOwner.call(
		'/projects',
		{ title: 'Private laboratory project' },
		'POST',
		[200, 201],
	)
	const task = await projectOwner.call(
		'/projects/' + project.id + '/tasks',
		{ title: taskTitle },
		'POST',
		[200, 201],
	)
	const taskPath = '/tasks/' + task.id
	const reference = legacy ? taskPath : taskPath + '#file-' + file.file_id
	const membership = '/projects/' + project.id + '/users'
	await projectOwner.request(membership, { username: 'mapper', permission: 1 }, 'POST', [200, 201])
	const attached = await owner.call(original + '/attach', { revision: file.revision, task_id: task.id })
	const files = await owner.list(fileName)
	assert.deepEqual(
		files.files.map((entry) => entry.file_id),
		[file.file_id],
	)
	assert.deepEqual(await (await projectOwner.request(taskPath + '/attachments/' + attached.id)).body(), bytes)
	await projectOwner.request(original + '/download', undefined, 'GET', [403, 404])
	await projectOwner.request(usage, undefined, 'GET', [403, 404])

	console.log('checking an independent attachment while the old empty result is open')
	let release
	const pending = new Promise((resolve) => (release = resolve))
	let reads = 0
	const path = '**/api/v2' + usage
	const gate = async (route) => {
		reads++
		await pending
		return route.continue()
	}
	await page.route(path, gate)
	const move = legacy ? '移入回收站' : '确认移入回收站'
	try {
		if (legacy) {
			await close(dialog, true).tap()
			await button(row(page, fileName), '移入回收站').tap()
		} else await button(dialog, '移入回收站').tap()
		await expect.poll(() => reads).toBe(1)
		await expect(dialog.getByRole('status').filter({ hasText: legacy ? '载入中' : '正在核对' })).toBeVisible()
		await expect(button(dialog, move)).toBeDisabled()
		await expect(dialog.getByText(/当前没有位置引用|未发现引用/)).toHaveCount(0)
	} finally {
		release()
	}
	const link = dialog.getByRole('link', { name: new RegExp(taskTitle) })
	await expect(link).toHaveAttribute('href', reference)
	await expect(button(dialog, move)).toBeDisabled()
	await shot(page, '360-live-reference-protects-trash')
	if (legacy) {
		await expect(dialog.getByRole('checkbox').last()).not.toBeChecked()
		await dialog.getByRole('checkbox').last().check()
		await expect(button(dialog, move)).toBeEnabled()
	} else {
		await expect(dialog.getByRole('checkbox')).toHaveCount(0)
		await expect(dialog.getByText(/全部解除后才能移入回收站/)).toBeVisible()
	}
	await page.unroute(path, gate)

	console.log('checking reference redaction after the task owner withdraws access')
	await projectOwner.request(membership + '/mapper', undefined, 'DELETE', [200, 204])
	await owner.request(taskPath, undefined, 'GET', [403, 404])
	const withheld = await owner.call(usage)
	assert.equal(withheld.length, 1)
	assert.equal(withheld[0].restricted, true)
	assert.ok(!withheld[0].title && !withheld[0].url)
	if (legacy) {
		await close(dialog, true).tap()
		await button(row(page, fileName), '移入回收站').tap()
	} else {
		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
	}
	await expect(dialog.getByText(legacy ? /受限引用/ : /当前无查看权限/)).toBeVisible()
	await expect(dialog.getByText(taskTitle, { exact: false })).toHaveCount(0)
	await expect(dialog.locator('a[href="' + taskPath + '"], a[href^="' + taskPath + '#"]')).toHaveCount(0)
	await expect(button(dialog, move)).toBeDisabled()
	if (legacy) await expect(dialog.getByRole('checkbox').last()).not.toBeChecked()
	else await expect(dialog.getByRole('checkbox')).toHaveCount(0)
	await shot(page, '360-revoked-reference-redacted')

	console.log('checking a fresh task link after the owner restores access')
	await projectOwner.request(membership, { username: 'mapper', permission: 0 }, 'POST', [200, 201])
	assert.equal((await owner.call(taskPath)).title, taskTitle)
	if (legacy) {
		await close(dialog, true).tap()
		await inspect(page, true).tap()
	} else await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
	await expect(link).toHaveAttribute('href', reference)
	let catalogReads = 0
	if (retryCatalog) {
		await page.route('**/api/v2/projects?*', (route) => {
			if (route.request().method() !== 'GET') return route.continue()
			catalogReads++
			if (catalogReads > 1) return route.continue()
			return route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' })
		})
	}
	await page.evaluate(() => (window.driveInspectorDocument = true))
	await link.tap()
	await expect(page).toHaveURL(new RegExp('(?:' + taskPath + '|[?&]task=' + task.id + ')(?:[?#&]|$)'))
	assert.equal(await page.evaluate(() => window.driveInspectorDocument), true)
	await expect(dialog).toHaveCount(0)
	if (retryCatalog) {
		await expect.poll(() => catalogReads).toBe(1)
		const retry = button(page.locator('main'), '重试')
		await expect(retry).toBeVisible()
		await expect(page.getByText(fileName, { exact: true })).toHaveCount(0)
		await shot(page, '360-catalog-retry-required')
		await retry.tap()
	}
	await expect(page.getByText(fileName, { exact: true }).first()).toBeVisible()
	if (retryCatalog) {
		assert.equal(catalogReads, 2)
		assert.equal(await page.evaluate(() => window.driveInspectorDocument), true)
		console.log('PASS one failed catalog read and one explicit retry in the same document')
	}
	await shot(page, '360-restored-task-reference')
	assert.deepEqual(writes, [])
	assert.deepEqual(await (await owner.request(original + '/download')).body(), bytes)
	assert.deepEqual(await (await projectOwner.request(taskPath + '/attachments/' + attached.id)).body(), bytes)
	assert.deepEqual([...desk.errors, ...phone.errors, ...projectOwner.errors], [])
	console.log(
		'PASS private Drive, unmodified original bytes, independent permission withdrawal and restored link',
	)
}

async function assertSurface(dialog, close, width, legacy) {
	const info = await dialog.evaluate((node, oldClient) => {
		const panel = oldClient ? (node.querySelector('.drive-details') ?? node) : node
		const bounds = panel.getBoundingClientRect()
		return {
			background: getComputedStyle(panel).backgroundColor,
			width: bounds.width,
			left: bounds.x,
			viewport: innerWidth,
			overflow: panel.scrollWidth - panel.clientWidth,
		}
	}, legacy)
	assert.match(info.background, /^rgb\(/, 'details surface is opaque')
	assert.ok(info.width <= width && info.overflow <= 1)
	if (width < 600) {
		assert.ok(info.left >= 8)
		assert.ok(Math.abs(info.left - (info.viewport - info.left - info.width)) <= 2)
	}
	const centered = await close.evaluate((node) => {
		const button = node.getBoundingClientRect()
		const icon = node.querySelector('svg').getBoundingClientRect()
		return [
			Math.abs(button.x + button.width / 2 - icon.x - icon.width / 2),
			Math.abs(button.y + button.height / 2 - icon.y - icon.height / 2),
		]
	})
	assert.ok(
		centered.every((offset) => offset < 1),
		'close icon is centered inside its target',
	)
}
