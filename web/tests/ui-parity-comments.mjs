import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
async function run(width) {
	const zh = width === 320
	const { ctx, p, headers } = await account(width, 'mapper')
	p.on('response', (response) => {
		if (response.status() >= 400) console.log('status', new URL(response.url()).pathname, response.status())
	})
	p.on('requestfailed', (request) => {
		if (!request.failure()?.errorText.includes('ABORT'))
			console.log('failed', request.resourceType(), request.failure()?.errorText)
	})
	const send = async (path, data) => {
		const r = await ctx.request.fetch(api + path, { method: data ? 'POST' : 'GET', headers, data })
		assert.ok(r.ok(), path + ' ' + r.status())
		return r.json()
	}
	const task = await send('/projects/' + project + '/tasks', { title: 'Flight notes ' + width })
	const route = '/tasks/' + task.id,
		endpoint = route + '/comments',
		url = base + route
	const add = (i) => send(endpoint, { comment: '<p>Checkpoint ' + i + '</p>' })
	for (let i = 1; i <= 3; i++) await add(i)
	const area = p.locator('.discussion')
	const articles = area.locator('[data-comment]')
	const btn = (en, cn) => area.getByRole('button', { name: zh ? cn : en, exact: true })
	const first = btn('Oldest first', '最早优先'),
		last = btn('Newest first', '最新优先'),
		next = btn('Next', '下一页')
	const press = (l) => (zh ? l.tap() : l.click())
	await p.goto(url)
	await expect(articles).toHaveCount(3)
	if (!zh) await expect(first).toBeVisible()
	if (await last.isVisible()) await press(last)
	await expect(first).toBeEnabled()
	await press(first)
	await expect(last).toBeEnabled()
	await press(last)
	await expect(first).toBeEnabled()
	await p.reload()
	await expect(first).toBeVisible({ timeout: 15000 })
	await expect(articles.first()).toContainText('Checkpoint 1')
	await expect(articles.last()).toContainText('Checkpoint 3')
	await expect(next).toHaveCount(0)
	for (let i = 4; i <= 12; i++) await add(i)
	const refresh = btn('Reload discussion', '刷新讨论')
	await press(refresh)
	await expect(articles).toHaveCount(12)
	await expect(next).toHaveCount(0)
	await add(13)
	await press(refresh)
	await expect(next).toBeEnabled()
	await press(next)
	await expect(articles).toHaveCount(1)
	await expect(articles.first()).toContainText('Checkpoint 13')
	await press(first)
	await expect(last).toBeEnabled()
	await expect(articles.first()).toContainText('Checkpoint 13')
	await expect(articles.last()).toContainText('Checkpoint 2')
	await press(next)
	await expect(articles.first()).toContainText('Checkpoint 1')
	await p.reload()
	await expect(last).toBeVisible()
	await expect(articles.first()).toContainText('Checkpoint 13')
	console.log(engine, width, '3, 12, 13 comments, ascending and descending pagination, stored preference OK')
	const editor = area.locator('.tiptap[contenteditable=true]')
	const popup = p.getByRole('listbox', { name: zh ? '输入建议' : 'Suggestions' })
	const visitor = popup.getByRole('option', { name: /@visitor/ })
	const queries = []
	const match = api + '/projects/' + project + '/users/search'
	p.on('request', (r) => {
		if (r.url().startsWith(match)) queries.push(new URL(r.url()).searchParams.get('q') ?? '')
	})
	await press(btn('Write a comment', '写评论'))
	await press(editor)
	await editor.pressSequentially('mail@visitor')
	await p.waitForTimeout(300)
	assert.equal(queries.length, 0)
	await editor.pressSequentially(' @')
	await expect(visitor).toBeVisible()
	await editor.press('Escape')
	await expect(popup).toHaveCount(0)
	await editor.pressSequentially('nobody_xyz')
	await expect.poll(() => queries.at(-1)).toBe('nobody_xyz')
	await expect(popup).toHaveCount(0)
	let release
	const hold = new Promise((resolve) => {
		release = resolve
	})
	await ctx.route(match + '**', async (r) => {
		if (new URL(r.request().url()).searchParams.get('q') === 'map') await hold
		await r.continue().catch(() => {})
	})
	await editor.fill('Review @map')
	await expect.poll(() => queries.at(-1)).toBe('map')
	await editor.fill('Review @vis')
	await expect(visitor).toBeVisible()
	release()
	await expect(visitor).toBeVisible()
	await expect(popup.getByRole('option', { name: /@mapper/ })).toHaveCount(0)
	await expect(editor).toHaveAttribute('aria-activedescendant', await visitor.getAttribute('id'))
	await p.screenshot({ path: folder + '/mention-' + width + '.png' })
	if (zh) await visitor.tap()
	else await editor.press('Enter')
	await expect(editor.locator('.member')).toHaveText('@visitor')
	await expect(popup).toHaveCount(0)
	await editor.pressSequentially('please review')
	await press(btn('Post comment', '发布评论'))
	await expect(articles.first()).toContainText('please review')
	const mention = articles.first().locator('[data-member="visitor"]')
	await expect(mention).toHaveText('@visitor')
	await expect(mention).toBeInViewport()
	const data = await send(endpoint + '?order_by=desc&page=1&per_page=12')
	assert.match(data.items[0].comment, /<mention-user[^>]*data-id="visitor"/)
	await p.reload()
	await expect(last)
		.toBeVisible({ timeout: 15000 })
		.catch(async (e) => {
			console.log(
				'after reload',
				new URL(p.url()).pathname,
				await articles.count(),
				await first.isVisible(),
				errors,
			)
			await p.screenshot({ path: folder + '/failed-' + width + '.png' })
			throw e
		})
	await expect(mention)
		.toHaveText('@visitor', { timeout: 15000 })
		.catch(async (e) => {
			console.log(
				'after reload',
				await articles.count(),
				(await articles.first().innerText()).slice(0, 100),
				errors,
			)
			await p.screenshot({ path: folder + '/failed-' + width + '.png' })
			throw e
		})
	const peer = await account(width, 'visitor')
	await peer.p.goto(url)
	const peerArea = peer.p.locator('.discussion')
	const peerMore = peerArea.getByRole('button', { name: zh ? '下一页' : 'Next', exact: true })
	await expect(peerMore).toBeVisible()
	if (await peerArea.getByRole('button', { name: zh ? '最早优先' : 'Oldest first' }).isVisible())
		await press(peerMore)
	await expect(peerArea.locator('[data-member="visitor"]')).toHaveText('@visitor')
	await expect(peerArea.getByRole('button', { name: zh ? '写评论' : 'Write a comment' })).toHaveCount(0)
	console.log(
		engine,
		width,
		'email ignored, @ lookup, Escape, empty, changed query, insert, newest in viewport, storage and reader OK',
	)
	await peer.ctx.close()
	await ctx.close()
}
try {
	await run(1366)
	await run(320)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
