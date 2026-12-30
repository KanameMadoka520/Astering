import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

async function run(width, kinds, other) {
	const zh = width === 320
	const actor = await account(width, 'mapper', 805)
	const { p } = actor
	const tap = (node) => (zh ? node.tap() : node.click())
	const request = async (path, data, method = data ? 'POST' : 'GET', via = actor) => {
		const res = await via.ctx.request.fetch(api + path, { headers: via.headers, method, data })
		assert.ok(res.ok(), path + ' ' + res.status())
		return res.json()
	}
	const path = '/projects/' + project
	const { views } = await request(path)
	const mask = p.getByRole('button', { name: zh ? '截图脱敏' : 'Mask for screenshot', exact: true })
	const preview = p.getByRole('dialog', {
		name: zh ? '隐私截图预览' : 'Private screenshot preview',
		exact: true,
	})
	const unmask = preview.getByRole('button', {
		name: zh ? '恢复真实内容' : 'Restore real content',
		exact: true,
	})
	const sampleView = preview.locator('[data-example-view]')
	const writes = []
	const exports = []
	let downloads = 0
	const example = (url) => /^\/assets\/ScreenshotExample-[\w-]{8}\.js$/.test(url.pathname)
	const covered = () =>
		preview.evaluate((dialog) =>
			[
				[1, 1],
				[innerWidth - 1, 1],
				[1, innerHeight - 1],
				[innerWidth - 1, innerHeight - 1],
			].every(([x, y]) => dialog.contains(document.elementFromPoint(x, y))),
		)
	let sampleRequests = 0
	p.on('download', () => downloads++)
	p.on('requestfailed', (request) => {
		if (['stylesheet', 'script', 'document'].includes(request.resourceType()))
			console.log('Resource load failure', width, request.resourceType(), request.failure()?.errorText)
	})
	p.on('request', (request) => {
		const url = new URL(request.url())
		if (example(url)) sampleRequests++
		if (url.pathname.startsWith('/api/v2/user/export')) exports.push(url.pathname)
		if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method()) && !url.pathname.includes('/refresh'))
			writes.push(url.pathname)
	})
	for (const kind of kinds) {
		const view = views.find((v) => v.view_kind === kind)
		const original = 'Original private test ' + width + ' ' + kind
		const changed = 'Changed private test ' + width + ' ' + kind
		const task = await request(path + '/tasks', {
			title: original,
			description: '<p>Draft sensitive fixture</p>',
			...(kind === 'gantt'
				? { start_date: new Date().toISOString(), end_date: new Date(Date.now() + 3600000).toISOString() }
				: {}),
		})
		const taskPath = '/tasks/' + task.id
		const control = p.locator('[data-open="' + task.id + '"]')
		const card = kind === 'gantt' ? control.locator('b') : control
		const href =
			base + path + '/' + view.id + '?s=' + encodeURIComponent('private test ' + width + ' ' + kind)
		const before = sampleRequests
		await p.goto(href)
		await expect(card).toHaveText(original, { timeout: 20000 })
		const scrolled = kind === 'gantt' || (kind === 'table' && width === 320)
		const real = p.locator(kind === 'gantt' ? '.views .chart' : '.views .table-wrap .scroll')
		const scroll = () => real.evaluate((node) => node.scrollLeft)
		if (scrolled) {
			await real.evaluate((node) => (node.scrollLeft = 120))
			await expect.poll(scroll).toBe(120)
		}
		const newName = zh ? '新建任务' : 'New task'
		const drawer = p.getByRole('dialog', { name: newName })
		const title = drawer.getByLabel(zh ? '任务标题' : 'Task title', { exact: false })
		const draft = 'Retained draft ' + width
		const enable = async () => {
			if (zh && kind === 'kanban') await tap(p.getByRole('button', { name: '显示设置', exact: true }))
			await tap(mask)
			await expect(unmask).toBeVisible()
		}
		if (kind === 'list') {
			await tap(p.getByRole('button', { name: newName, exact: true }).first())
			await title.fill(draft)
			await tap(drawer.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }))
		}
		assert.equal(sampleRequests, before, 'a private view must not preload the example')
		if (kind === 'kanban' || kind === 'list') {
			// Block only the sample. The real page must already be hidden while
			// it is in flight, through failure, and until the user restores it.
			let release
			let unavailableReplies = 0
			const pause = new Promise((resolve) => (release = resolve))
			await p.route(example, async (route) => {
				await pause
				await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Synthetic outage' })
				if (route.request().method() === 'GET') unavailableReplies++
			})
			try {
				await enable()
				await expect.poll(() => sampleRequests).toBeGreaterThan(before)
				await expect(preview.getByRole('status')).toBeVisible()
				await expect(unmask).toBeFocused()
				assert.ok(await covered())
				await expect(p.locator('body')).not.toContainText(original)
				await expect(p.locator('body')).not.toContainText(draft)
				await expect(p).toHaveTitle('Astering')
			} finally {
				release()
			}
			const retry = preview.getByRole('button', { name: zh ? '重新加载示例' : 'Retry sample' })
			await expect(retry).toBeVisible()
			await expect.poll(() => unavailableReplies).toBeGreaterThan(0)
			await expect(preview.getByRole('alert')).toBeVisible()
			await expect(p.locator('body')).not.toContainText(original)
			await expect(p.locator('body')).not.toContainText('North ridge')
			assert.ok(await covered())
			await p.screenshot({ path: folder + '/unavailable-' + kind + '-' + width + '.png' })
			await p.unroute(example)
			await Promise.all([
				p.waitForResponse(
					(response) =>
						response.request().method() === 'GET' && example(new URL(response.url())) && response.ok(),
				),
				tap(retry),
			])
		} else await enable()
		await expect(preview).toContainText(zh ? '示例项目' : 'Example project')
		await expect(
			preview.locator(
				'a, img, iframe, canvas, video, audio, input, textarea, form, [data-open], [data-voice-reference]',
			),
		).toHaveCount(0)
		await expect(preview.getByRole('button')).toHaveCount(1)
		await expect(sampleView).toHaveAttribute('data-example-view', kind)
		await expect(
			preview.locator(kind === 'kanban' ? 'article' : kind === 'list' ? 'li' : 'tbody tr'),
		).toHaveCount(8)
		if (kind === 'kanban') await expect(preview.locator('section')).toHaveCount(4)
		if (kind === 'gantt') await expect(preview.locator('thead th')).toHaveCount(8)
		assert.ok(await preview.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1))
		assert.ok(await covered())
		await expect(control).toHaveCount(0)
		await expect(
			p.locator(
				'.ba-board :is([data-open],[data-card],[data-station],[data-lane],[data-viewport],[data-fold],[data-voice-scroll])',
			),
		).toHaveCount(0)
		if (kind !== 'kanban') await expect(p.locator('.ba-board [data-row]')).toHaveCount(0)
		await expect(p.locator('body')).not.toContainText(original)
		await expect(p.locator('body')).not.toContainText('North ridge')
		await expect(p.locator('body')).not.toContainText('Draft sensitive fixture')
		await expect(p.locator('body')).not.toContainText(draft)
		await expect(p).toHaveTitle('Astering')
		await p.keyboard.press('Control+k')
		await p.keyboard.press('g')
		await p.keyboard.press('o')
		await expect(p).toHaveURL(href)
		await expect(p.locator('dialog[open]')).toHaveCount(1)
		const identity = p.getByRole('button', {
			name: zh ? '账户与显示' : 'Account and display',
			exact: true,
			includeHidden: true,
		})
		await identity.evaluate((button) => button.focus())
		await expect(unmask).toBeFocused()
		await expect(
			p.locator('a[href^="/user/settings/data-export"], a[href^="/user/export/download"]'),
		).toHaveCount(0)
		await request(taskPath, { title: changed }, 'PATCH', other)
		await expect(p.locator('body')).not.toContainText(changed)
		await p.screenshot({ path: folder + '/masked-' + kind + '-' + width + '.png' })
		if (width === 320 && kind !== 'list') {
			const pan = preview.getByRole('region')
			await pan.evaluate((node) => (node.scrollLeft = node.scrollWidth))
			await expect.poll(() => pan.evaluate((node) => node.scrollLeft)).toBeGreaterThan(50)
			await p.screenshot({ path: folder + '/last-' + kind + '-' + width + '.png' })
		}
		if (width === 320) {
			await p.evaluate(() => (document.documentElement.style.fontSize = '200%'))
			await expect(unmask).toBeInViewport({ ratio: 0.99 })
			assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
			if (kind === 'table' || kind === 'gantt') {
				const pan = preview.getByRole('region')
				await pan.evaluate((node) => (node.scrollLeft = node.scrollWidth))
				await expect(preview.locator('thead th').last()).toBeInViewport({ ratio: 0.97 })
				await expect(preview.locator('thead th').first()).not.toBeInViewport()
			}
			await p.screenshot({ path: folder + '/zoom-' + kind + '-' + width + '.png' })
			await p.evaluate(() => document.documentElement.style.removeProperty('font-size'))
		}
		await tap(unmask)
		await expect(card).toHaveText(changed)
		if (scrolled) await expect.poll(scroll).toBe(120)
		if (zh && kind === 'kanban')
			await expect(p.getByRole('button', { name: '显示设置', exact: true })).toBeFocused()
		else await expect(mask).toBeFocused()
		if (kind === 'list') {
			await tap(p.getByRole('button', { name: newName, exact: true }).first())
			await expect(title).toHaveValue(draft)
			await tap(drawer.getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }))
		}
		const beforeReopen = sampleRequests
		await enable()
		await expect(sampleView).toHaveAttribute('data-example-view', kind)
		if (width === 320 && kind !== 'list') {
			const pan = preview.getByRole('region')
			await pan.focus()
			await expect(pan).toBeFocused()
			await p.keyboard.press('ArrowRight')
			await expect.poll(() => pan.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0)
		}
		await p.keyboard.press('Escape')
		await expect(card).toHaveText(changed)
		if (scrolled) await expect.poll(scroll).toBe(120)
		assert.equal(sampleRequests, beforeReopen, 'reopening must reuse the loaded example')
		assert.equal((await request(taskPath)).description, '<p>Draft sensitive fixture</p>')
	}
	assert.deepEqual(writes, [])
	assert.deepEqual(exports, [])
	assert.equal(downloads, 0)
	await actor.ctx.close()
}
try {
	for (const width of [1366, 320]) {
		const other = await account(1366, 'mapper')
		try {
			// WebKit can retain the result of a module preload across document navigations.
			// Keep each outage and the normal load path in separate contexts.
			await run(width, ['list'], other)
			await run(width, ['kanban'], other)
			await run(width, ['table', 'gantt'], other)
		} finally {
			await other.ctx.close()
		}
		console.log(
			'PASS',
			engine,
			width,
			'four masked views hide titles and export entry, block shortcuts, retain drafts after remote update and perform no writes or exports',
		)
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
