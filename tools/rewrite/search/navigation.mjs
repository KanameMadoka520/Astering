/** Read-only isolated project navigation. No credentials in the report. */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
const { LAB_ORIGIN: base, LAB_LOGIN, ENGINE = 'chromium', PROFILE_BOARD: evidence } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
mkdirSync(evidence, { recursive: true })
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const expect = baseExpect.configure({ timeout: 9500 })
const errors = []
async function test() {
	const p = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1366, height: 720 } })
	try {
		p.setDefaultTimeout(10500)
		const login = await p.request.post(base + '/api/v2/login', {
			data: { username: 'mapper', password: LAB_LOGIN },
		})
		assert.equal(login.status(), 200)
		const token = (await login.json()).token
		const listing = await p.request.get(
			base + '/api/v2/projects?expand=permissions&is_archived=true&per_page=50',
			{ headers: { authorization: 'Bearer ' + token } },
		)
		assert.equal(listing.status(), 200)
		const atlas = (await listing.json()).items.find((p) => p.identifier === 'ATLAS')
		assert.ok(atlas)
		const target = base + '/projects/' + atlas.id + '/' + atlas.views.find((v) => v.view_kind === 'kanban').id
		p.on('pageerror', (e) => errors.push(e.name))
		p.on('request', (req) => {
			const url = new URL(req.url())
			if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) errors.push('external')
			if (url.pathname.startsWith('/api/v2/projects') && req.method() !== 'GET')
				errors.push('unexpected mutation')
		})
		const menu = p.locator('dialog.side')
		const rail = p.locator('#rail')
		const account = p.locator('dialog[aria-label="账户与显示"]')
		const directory = p.locator('.shortcuts:visible')
		const find = directory.locator('input')
		async function shot(tag) {
			assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
			await p.screenshot({ path: evidence + '/' + ENGINE + '-' + tag + '.png', animations: 'disabled' })
		}
		async function hidden() {
			await expect(menu.locator('a')).toHaveCount(0)
			await expect(account.locator('button')).toHaveCount(0)
		}
		async function exercise() {
			await expect(find).toBeVisible()
			await expect(directory.locator('a')).toHaveCount(24)
			await expect(directory.locator('a[aria-current]')).toContainText('ATLAS')
			await find.fill('  atlas ')
			await expect(directory.locator('a')).toHaveCount(1)
			await find.press('ArrowDown')
			await expect(directory.locator('a')).toBeFocused()
			await find.fill('不存在的编号')
			await expect(directory.getByRole('status')).toContainText('没有匹配项')
			await find.clear()
			await directory.getByRole('button', { name: '下一页项目' }).click()
			await expect(directory.getByRole('status')).toHaveText(/^2 \/ /)
			await directory.getByRole('button', { name: '上一页项目' }).click()
			await expect(directory.getByRole('status')).toHaveText(/^1 \/ /)
			await find.fill('ATLAS')
			await find.focus()
		}
		await p.goto(target)
		await expect(p.locator('[data-station]')).toHaveCount(30)
		await hidden()
		const toggle = p.getByRole('button', { name: '切换侧栏' })
		if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
		await exercise()
		await shot('desktop')
		await p.setViewportSize({ width: 840, height: 720 })
		await expect(rail.locator('a')).toHaveCount(0)
		await p.setViewportSize({ width: 841, height: 720 })
		await expect(rail.locator('a')).not.toHaveCount(0)
		for (const width of [390, 320]) {
			await p.setViewportSize({ width, height: width === 390 ? 844 : 640 })
			await expect(rail.locator('a')).toHaveCount(0)
			await hidden()
			const button = p.getByRole('button', { name: '打开导航' })
			await button.click()
			await expect(menu).toBeVisible()
			await exercise()
			await shot('mobile-' + width)
			await p.keyboard.press('Escape')
			if (await menu.isVisible()) await p.keyboard.press('Escape')
			await expect(menu).toBeHidden()
			await hidden()
			await button.click()
			await expect(find).toHaveValue('')
			await menu.getByRole('button', { name: '关闭' }).first().click()
			await hidden()
			for (let i = 0; i < 3; i++) {
				await p.getByRole('button', { name: '账户与显示' }).click()
				await expect(account.getByRole('button', { name: '退出登录', exact: true })).toBeVisible()
				await p.keyboard.press('Escape')
				await hidden()
			}
		}
		await p.getByRole('button', { name: '打开导航' }).click()
		await find.fill('ATLAS')
		await find.press('Enter')
		await hidden()
		assert.equal(new URL(p.url()).pathname.split('/')[2], String(atlas.id))
		await p.setViewportSize({ width: 1366, height: 820 })
		for (const [path, name] of [
			['/', 'workspace'],
			['/drive', 'drive'],
			['/calendar', 'calendar'],
			['/compass', 'compass'],
			['/notes', 'notes'],
		]) {
			await p.goto(base + path)
			const launcher = p.locator('.mast .ar-open')
			await expect(launcher).toBeVisible()
			if (path === '/') {
				const records = p.locator('.indexes .record')
				await expect(records.first()).toBeVisible()
				await expect
					.poll(() =>
						records.evaluateAll(
							(items) =>
								items.filter((node) => {
									const rect = node.getBoundingClientRect()
									const y = rect.top + rect.height / 2
									return y < innerHeight && !node.contains(document.elementFromPoint(rect.right - 10, y))
								}).length,
						),
					)
					.toBe(0)
			}
			await shot(name)
			await p.setViewportSize({ width: 320, height: 640 })
			await expect(launcher).toBeVisible()
			await expect
				.poll(() =>
					launcher.evaluate((node) => {
						const rect = node.getBoundingClientRect()
						return (
							rect.right <= innerWidth &&
							rect.left >= 0 &&
							node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
						)
					}),
				)
				.toBe(true)
			await p.setViewportSize({ width: 1366, height: 820 })
		}
		assert.deepEqual(errors, [])
		console.log(
			ENGINE,
			'1366/841/840/390/320: media boundaries, live catalog paging, current project, query, keyboard activation, account reopen and dormant menu cleanup OK',
		)
	} catch (e) {
		await p.screenshot({ path: evidence + '/' + ENGINE + '-navigation-failed.png' })
		throw e
	} finally {
		await p.close()
	}
}
try {
	await test()
} finally {
	await browser.close()
}
