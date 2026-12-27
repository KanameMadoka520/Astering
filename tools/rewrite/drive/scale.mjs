import { chromium, webkit, firefox, expect as baseExpect } from '@playwright/test'
import assert from 'node:assert/strict'
const {
	LAB_ORIGIN: base,
	LAB_LOGIN,
	ENGINE,
	WALK_OUTPUT: folder,
	ASTERING_LAB_DIR,
	DRIVE_BASELINE,
} = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
assert.ok(LAB_LOGIN && ASTERING_LAB_DIR && folder.startsWith(ASTERING_LAB_DIR + '/drive-scale/'))
const expect = baseExpect.configure({ timeout: 9500 })
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
async function run(width, height) {
	const touch = width < 600
	const context = await browser.newContext({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport: { width, height },
		hasTouch: touch,
		isMobile: touch && ENGINE !== 'firefox',
	})
	try {
		const login = await context.request.post(base + '/api/v2/login', {
			data: { username: 'mapper', password: LAB_LOGIN },
		})
		assert.equal(login.status(), 200)
		const p = await context.newPage()
		const errs = [],
			calls = []
		p.setDefaultTimeout(10500)
		p.on('pageerror', (e) => errs.push(e.name))
		p.on('request', (req) => {
			const u = new URL(req.url())
			if (u.origin !== base && !['data:', 'blob:'].includes(u.protocol)) errs.push('external')
			if (u.pathname === '/api/v2/drive/files') calls.push(u)
		})
		const root = p.locator('.browser.drive-ui')
		const cards = root.locator('button.record')
		const tap = (target) => (touch ? target.tap() : target.click())
		const label = (text) => root.getByLabel(text, { exact: true })
		const stats = async (label) => {
			await p.evaluate(() => document.fonts.ready)
			await p.waitForTimeout(170)
			const data = await root.evaluate((node) => ({
				overflow: [
					document.documentElement,
					node,
					...node.querySelectorAll('header,.tools,footer,dialog,.results'),
				].filter((n) => n.scrollWidth > n.clientWidth + 1).length,
				nodes: node.querySelectorAll('*').length,
				options: node.querySelectorAll('option').length,
			}))
			console.log(ENGINE, width, label, JSON.stringify(data))
			assert.equal(data.overflow, 0)
			if (!DRIVE_BASELINE) assert.ok(data.options <= 96)
			await p.screenshot({ path: folder + '/' + width + '-' + label + '.png' })
		}
		await p.goto(base + '/drive')
		await expect(cards).toHaveCount(60)
		await expect(cards.first()).toHaveAttribute('data-file', '6000')
		await expect(cards.first()).toBeEnabled()
		await stats('library')
		assert.deepEqual(errs, [])
		if (DRIVE_BASELINE) return
		const page = label('页码')
		await expect(page).toHaveValue('1')
		const initial = calls.length
		for (const invalid of ['0', '101.5', '1e2', '102']) {
			await page.fill(invalid)
			await page.press('Enter')
			await expect(page).toHaveAttribute('aria-invalid', 'true')
		}
		await page.press('Escape')
		await expect(page).toHaveValue('1')
		assert.equal(calls.length, initial)
		await tap(root.getByText('多选管理', { exact: true }))
		await tap(cards.first())
		await expect(cards.first()).toHaveAttribute('aria-pressed', 'true')
		await root.locator('.results').evaluate((n) => (n.scrollTop = n.scrollHeight))
		await page.fill('101')
		await tap(label('跳到指定页'))
		await expect(cards).toHaveCount(1)
		await expect(cards.first()).toHaveAttribute('data-file', '1')
		await expect(page).toHaveValue('101')
		assert.equal(await root.locator('.results').evaluate((n) => n.scrollTop), 0)
		assert.equal(await cards.first().getAttribute('aria-pressed'), null)
		await expect(label('下一页')).toBeDisabled()
		await tap(label('上一页'))
		await expect(page).toHaveValue('100')
		await expect(cards).toHaveCount(60)
		await tap(label('选择分类'))
		const box = p.locator('dialog[open]').last()
		await box.getByLabel('查找分类').fill('06001')
		await tap(box.getByText('测区-06001', { exact: true }))
		await expect(cards).toHaveCount(1)
		await expect(cards.first()).toHaveAttribute('data-file', '6001')
		await tap(label('选择分类'))
		await box.getByLabel('查找分类').fill('地形')
		await tap(box.getByText('地形', { exact: true }))
		await expect(page).toHaveValue('1')
		await page.fill('34')
		await page.press('Enter')
		await expect(page).toHaveValue('34')
		await expect(cards).toHaveCount(19)
		assert.equal(calls.at(-1).searchParams.get('category'), '地形')
		await stats('filtered')
		await tap(label('选择分类'))
		await tap(box.getByText('全部分类', { exact: true }))
		await expect(cards).toHaveCount(60)
		const search = label('搜索文件名')
		await search.fill('🌐'.repeat(240) + '阶段资料')
		await expect(cards).toHaveCount(1)
		await expect(cards.first()).toHaveAttribute('data-file', '6')
		await expect(cards.first()).toBeEnabled()
		await tap(cards.first())
		await expect(p.locator('dialog[open]').last()).toBeVisible()
		await stats('detail')
		const name = p.locator('dialog[open] h3.row-name')
		await expect(name).toContainText('…')
		await tap(p.getByText('展开完整文件名', { exact: true }))
		await expect(name).toHaveText('🌐'.repeat(240) + '阶段资料.txt')
		await tap(p.getByText('收起文件名', { exact: true }))
		await expect(name).toContainText('…')
		assert.equal(calls.at(-1).searchParams.get('search'), '🌐'.repeat(240) + '阶段资料')
		assert.deepEqual(errs, [])
		console.log('PASS', width, 'page jumps, invalids, scope reset, Unicode and category', calls.length)
	} finally {
		await context.close()
	}
}
try {
	for (const dims of [
		[1366, 820],
		[390, 844],
		[320, 640],
	])
		await run(...dims)
} finally {
	await browser.close()
}
