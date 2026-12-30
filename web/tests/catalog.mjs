/** Public DOM behavior on the isolated mapper catalog. Login is the only
 * write and the bearer used by the app never leaves this process. */
import assert from 'node:assert/strict'
import { expect as check } from '@playwright/test'
import { browser, out, url, LAB_LOGIN, ENGINE } from './lab.mjs'
const expect = check.configure({ timeout: 8000 })
const errors = []
let state
async function exercise(width) {
	const touch = width < 768
	const context = await browser.newContext({
		storageState: state,
		isMobile: touch && ENGINE !== 'firefox',
		hasTouch: touch,
		locale: 'zh-CN',
		viewport: { width, height: touch ? 780 : 720 },
		reducedMotion: 'reduce',
	})
	if (!state) {
		const res = await context.request.post(url + '/api/v2/login', {
			data: { username: 'mapper', password: LAB_LOGIN },
		})
		assert.equal(res.status(), 200)
	}
	const p = await context.newPage()
	p.setDefaultTimeout(11000)
	p.on('pageerror', (e) => errors.push(e.name))
	await p.addInitScript(() => {
		const native = globalThis.fetch
		globalThis.fetch = function (input, init) {
			const u = new URL(input instanceof Request ? input.url : input, location.href)
			const verb = init?.method ?? (input instanceof Request ? input.method : 'GET')
			if (
				u.origin !== location.origin ||
				(!(verb === 'POST' && u.pathname === '/api/v2/user/token/refresh') && !['GET', 'HEAD'].includes(verb))
			) {
				globalThis.blocked = true
				return Promise.reject(Error('Unexpected write'))
			}
			return native.call(this, input, init)
		}
	})
	const act = async (node) => {
		// Auto-scrolling a sticky range switcher into the center changes
		// the selected range. Hit the visible control at its real position.
		await expect(node).toBeVisible()
		await expect(node).toBeEnabled()
		const box = await node.boundingBox()
		if (!box || box.y + box.height > (touch ? 780 : 720) || box.y < 45)
			return touch ? node.tap() : node.click()
		const x = box.x + box.width / 2,
			y = box.y + box.height / 2
		assert.ok(await node.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), { x, y }))
		return touch ? p.touchscreen.tap(x, y) : p.mouse.click(x, y)
	}
	const rows = p.locator('main article[data-row]')
	const menu = p.getByRole('navigation', { name: '按位置跳转' })
	const selection = menu.getByRole('combobox', { name: '项目序号范围' })
	const search = p.getByRole('searchbox', { name: '搜索项目' })
	const row = (i) => rows.nth(i).locator('a.record')
	const photo = (label) => p.screenshot({ path: out + '/catalog-' + width + '-' + label + '.png' })
	const layouts = p.getByRole('group', { name: '项目视图' })
	const cards = layouts.getByRole('button', { name: '卡片网格' })
	const details = layouts.getByRole('button', { name: '详情列表' })
	const checkVisible = async (i) => {
		await expect(row(i)).toBeFocused()
		try {
			await expect
				.poll(() =>
					row(i).evaluate((e) => {
						const nav = document.querySelector('main nav select')?.closest('nav')
						const bounds = e.getBoundingClientRect()
						return (
							e.contains(
								document.elementFromPoint((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2),
							) &&
							bounds.top >= (nav?.getBoundingClientRect().bottom ?? 0) - 1 &&
							bounds.bottom <= innerHeight + 1
						)
					}),
				)
				.toBe(true)
		} catch (error) {
			console.log(
				'focus geometry',
				ENGINE,
				width,
				i,
				await row(i).evaluate((e) => {
					const b = e.getBoundingClientRect()
					const section = e.closest('section')
					return {
						top: b.top,
						bottom: b.bottom,
						nav: section.querySelector('nav')?.getBoundingClientRect().bottom,
						scroll: section.scrollTop,
						target: document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2)?.tagName,
					}
				}),
			)
			await photo('failure')
			throw error
		}
	}
	await p.goto(url + '/projects')
	await expect(menu).toBeVisible()
	if (width === 320) await p.addStyleTag({ content: 'html {font-size:150%!important}' })
	const n = await rows.count()
	assert.ok(n > 54)
	const last = Math.floor((n - 1) / 18)
	if (width >= 1024) {
		await expect(details).toHaveAttribute('aria-pressed', 'true')
		const requests = []
		const record = (request) => {
			if (new URL(request.url()).pathname === '/api/v2/projects') requests.push(request.method())
		}
		p.on('request', record)
		await cards.focus()
		await p.keyboard.press('Enter')
		await expect(cards).toBeFocused()
		await expect(cards).toHaveAttribute('aria-pressed', 'true')
		await expect(rows).toHaveCount(n)
		const bounds = await Promise.all([rows.nth(0).boundingBox(), rows.nth(1).boundingBox()])
		assert.ok(bounds[0].y === bounds[1].y && bounds[0].x + bounds[0].width < bounds[1].x)
		await photo('cards')
		const target = await row(0).getAttribute('href')
		const id = target.split('/')[2]
		await search.fill('#' + id)
		await expect(rows).toHaveCount(1)
		await act(rows.first().locator('[aria-expanded]'))
		await expect(rows.first().locator('.preview')).toContainText('未完成')
		await act(details)
		await expect(rows.first().locator('.preview')).toContainText('未完成')
		await expect(search).toHaveValue('#' + id)
		await expect(row(0)).toHaveAttribute('href', target)
		assert.deepEqual(requests, [], 'layout changes must not request the project catalog')
		p.off('request', record)
		await act(cards)
		await row(0).focus()
		await p.keyboard.press('Enter')
		await p.waitForURL(new URL(target, url).href)
		await p.goBack()
		await expect(search).toHaveValue('#' + id)
		await expect(cards).toHaveAttribute('aria-pressed', 'true')
		await expect(row(0)).toBeFocused()
		await p.reload()
		await expect(cards).toHaveAttribute('aria-pressed', 'true')
		await expect(rows).toHaveCount(n)
		await act(details)
		await photo('details')
	}
	await expect(selection).toHaveValue('0')
	await expect
		.poll(() => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
		.toBeLessThanOrEqual(1)
	await act(menu.getByRole('button', { name: '下一组项目' }))
	await checkVisible(18)
	await expect(selection).toHaveValue('1')
	await act(menu.getByRole('button', { name: '上一组项目' }))
	await checkVisible(0)
	await expect(selection).toHaveValue('0')
	await selection.selectOption(String(last))
	await checkVisible(last * 18)
	await expect(selection).toHaveValue(String(last))
	await photo('end')
	const before = await row(last * 18).getAttribute('href')
	const id = Number(before.split('/')[2])
	assert.ok(id > 0)
	const verifyHistory = async () => {
		await p.waitForURL(new URL(before, url).href)
		await p.goBack()
		await expect(rows.first()).toBeVisible()
	}
	await p.keyboard.press('Enter')
	await verifyHistory()
	await checkVisible(last * 18)
	await expect(selection).toHaveValue(String(last))
	await search.fill('#' + id)
	await expect(rows).toHaveCount(1)
	await expect(row(0)).toHaveAttribute('href', before)
	await expect(menu).toHaveCount(0)
	await act(row(0))
	await verifyHistory()
	await expect(search).toHaveValue('#' + id)
	await expect(rows).toHaveCount(1)
	await checkVisible(0)
	await act(rows.first().locator('[aria-expanded]'))
	await expect(p.locator('main .preview p')).toContainText('未完成')
	await photo('preview')
	await act(rows.first().locator('[aria-expanded]'))
	const editor = rows.first().getByRole('button', { name: /^编辑 / })
	if (await editor.count()) {
		await act(editor)
		const form = p.locator('dialog[open]').last()
		await expect(form).toBeVisible()
		await p.keyboard.press('Escape')
		await expect(form).not.toBeVisible()
	}
	await search.fill('')
	await expect(rows).toHaveCount(n)
	await expect(menu).toBeVisible()
	const found = await p.evaluate(() => {
		if (typeof window.find !== 'function') return 'unsupported'
		getSelection().removeAllRanges()
		const name = [...document.querySelectorAll('main article[data-row] strong')]
			.at(-1)
			.firstChild.textContent.trim()
		return window.find(name, true, false, true)
	})
	assert.notEqual(found, false)
	await expect(rows).toHaveCount(n)
	assert.ok(!(await p.evaluate(() => globalThis.blocked)))
	state = await context.storageState()
	await context.close()
	console.log(ENGINE, width, n, last, found)
}
try {
	for (const w of process.env.ASTERING_DESKTOP_ONLY === '1' ? [1366, 1024] : [1366, 390, 320, 768])
		await exercise(w)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
