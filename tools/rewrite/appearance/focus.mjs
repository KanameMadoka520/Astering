/** Synthetic candidate only. Inspect native keyboard, drag, focus and UI hit areas. */
import assert from 'node:assert/strict'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const { LAB_ORIGIN: base, LAB_LOGIN, PROFILE_BOARD: evidence, ENGINE = 'chromium' } = process.env
assert.ok(
	LAB_LOGIN && process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
)
mkdirSync(evidence, { recursive: true })
const expect = baseExpect.configure({ timeout: 10000 })
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const errors = []
async function api(url, data, token) {
	const res = await fetch(base + '/api/v2' + url, {
		method: data ? 'POST' : 'GET',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		redirect: 'error',
		body: data ? JSON.stringify(data) : undefined,
	})
	assert.ok(res.ok, 'Unexpected API response ' + res.status)
	return res.json()
}
const href = (p) => base + '/projects/' + p.id + '/' + p.views.find((v) => v.view_kind === 'kanban').id
const activate = (p) => p.locator('button[data-open]:focus')
const dock = (p) => p.locator('button.ar-open')
let state
async function open(width, target, credentials, language = 'zh-CN') {
	const touch = width < 500
	const p = await browser.newPage({
		locale: language,
		hasTouch: touch,
		isMobile: touch && ENGINE !== 'firefox',
		storageState: state,
		viewport: { width, height: width === 390 ? 844 : 720 },
	})
	p.setDefaultTimeout(11000)
	p.on('pageerror', (e) => errors.push(e.name))
	p.on('request', (req) => {
		const u = new URL(req.url())
		if (u.origin !== base && !['data:', 'blob:'].includes(u.protocol)) errors.push('external')
	})
	if (credentials) {
		const res = await p.request.post(base + '/api/v2/login', { data: credentials })
		assert.equal(res.status(), 200)
	}
	await p.goto(target)
	await p.locator('[data-open]').first().waitFor()
	await expect(p.locator('.mast .ar-open')).toHaveCount(1)
	return p
}
async function clear(p) {
	const result = await p.evaluate(() => {
		const rect = (n) => n.getBoundingClientRect()
		const button = document.querySelector('button.ar-open')
		const box = rect(button)
		const intersect = (b) =>
			Math.min(box.right, b.right) - Math.max(box.left, b.left) > 0.5 &&
			Math.min(box.bottom, b.bottom) - Math.max(box.top, b.top) > 0.5
		const collisions = [...document.querySelectorAll('button,a,input,select')].filter((n) => {
			const r = rect(n)
			if (n === button || !n.offsetWidth || !intersect(r)) return false
			// A virtual row may lie behind the toolbar geometrically but be clipped by its scrolling ancestor.
			const x = (Math.min(box.right, r.right) + Math.max(box.left, r.left)) / 2
			const y = (Math.min(box.bottom, r.bottom) + Math.max(box.top, r.top)) / 2
			return document.elementsFromPoint(x, y).some((node) => n.contains(node))
		})
		const targets = [...document.querySelectorAll('.mast button,.mast a')].filter(
			(n) => n.offsetWidth && !n.closest('dialog'),
		)
		return {
			collisions: collisions.length,
			hit: box.width >= 43 && box.height >= 43 && box.top >= -1 && box.right <= innerWidth + 1,
			clipped: targets.some((n) => rect(n).left < -0.5 || rect(n).right > innerWidth + 0.5),
			obscured: targets.filter((n) => {
				const r = rect(n)
				return !n.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
			}).length,
		}
	})
	assert.deepEqual(result, { collisions: 0, hit: true, clipped: false, obscured: 0 })
}
async function shot(p, tag) {
	await p.screenshot({ path: evidence + '/' + ENGINE + '-' + tag + '.png', animations: 'disabled' })
}
async function exercise(width, target, login) {
	const p = await open(width, target, login, width === 320 ? 'en' : 'zh-CN')
	try {
		const title = width === 320 ? 'Open Arona panel' : '打开阿罗娜浮窗'
		if ((await p.locator('button.ar-open').getAttribute('aria-label')) !== title) {
			await p.locator('.mast .identity').click()
			await p.getByRole('button', { name: width === 320 ? 'English' : '简体中文', exact: true }).click()
			await p.keyboard.press('Escape')
		}
		const launch = p.getByRole('button', { name: title, exact: true })
		await expect(launch).toHaveCount(1)
		await p.context().setOffline(true)
		await p.evaluate(() => window.dispatchEvent(new Event('offline')))
		await expect(p.locator('.offline')).toBeVisible()
		await shot(p, width + '-offline')
		await clear(p)
		await p.context().setOffline(false)
		await p.evaluate(() => window.dispatchEvent(new Event('online')))
		await expect(p.locator('.offline')).toHaveCount(0)
		await clear(p)
		await shot(p, width + '-online')
		await launch.press('Shift+ArrowDown')
		await expect.poll(async () => (await launch.boundingBox()).y).toBeGreaterThan(50)
		await launch.press('Home')
		await clear(p)
		const stations = p.locator('[data-station]')
		const last = stations.last()
		const laneId = await last.getAttribute('data-station')
		await stations.first().press('End')
		await expect(last).toHaveAttribute('aria-current', 'true')
		await expect(last).toBeFocused()
		const lane = p.locator('[data-lane="' + laneId + '"]')
		await expect(lane.locator('[data-add]')).toBeVisible()
		await expect(lane.locator('[data-open]').first()).toBeInViewport()
		await lane.locator('[data-open]').first().press('End')
		const end = activate(p)
		await expect
			.poll(async () => end.evaluateAll((nodes) => nodes[0]?.closest('[data-row]')?.getAttribute('data-row')))
			.toBe('24')
		await expect(end).toBeInViewport()
		const lastTask = await end.getAttribute('data-open')
		await end.press('Enter')
		const dialog = p.locator('dialog.detail[open]')
		await expect(dialog.locator('header .ar-open')).toHaveCount(1)
		await expect(launch).toBeVisible()
		const bounds = await launch.boundingBox()
		assert.ok(bounds.y < 60 && bounds.x + bounds.width <= width + 1)
		await shot(p, width + '-detail')
		if (width === 390) {
			await launch.tap()
			const panel = dialog.locator('.ar-dock')
			await expect(panel).toBeVisible()
			await panel.locator(':scope > header button:has(.lucide-minus)').click()
			await expect(dialog.locator('header .ar-open')).toHaveCount(1)
		}
		await p.keyboard.press('Escape')
		await expect(dialog).toHaveCount(0)
		await expect(end).toHaveAttribute('data-open', lastTask)
		await expect(end).toBeInViewport()
		await clear(p)
		await stations.first().click()
		await expect(p.locator('[data-lane]').first().locator('[data-open]').first()).toBeInViewport()
		await last.click()
		await expect(lane.locator('[data-open="' + lastTask + '"]')).toBeInViewport()
		await shot(p, width + '-back')
		assert.deepEqual(errors, [])
		state = await p.context().storageState()
		console.log(
			ENGINE,
			width,
			'offline and online toolbar, keyboard rail, last virtual card, native drawer, focus and offset restored',
		)
	} catch (e) {
		await shot(p, width + '-failed')
		throw e
	} finally {
		await p.close()
	}
}
async function writes() {
	state = undefined
	const user = {
		username: 'profile' + randomBytes(5).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(user) })
	const auth = (await api('/login', user)).token
	const from = await api('/projects', { title: '隔离测试项目' }, auth)
	const dest = await api('/projects', { title: '接收任务的项目' }, auth)
	const root = '/projects/' + from.id
	for (let i = 0; i < 4; i++) await api(root + '/tasks', { title: '卡片 ' + i }, auth)
	const p = await open(390, href(await api(root, null, auth)), user)
	try {
		const dialog = p.locator('dialog.detail')
		const modal = p.locator('dialog.drive-ui[open]').last()
		const button = (name) => dialog.getByRole('button', { name, exact: true })
		const cards = p.locator('[data-lane]').first().locator('[data-open]')
		await expect(cards).toHaveCount(4)
		const first = await cards.nth(1).getAttribute('data-open')
		const second = await cards.nth(2).getAttribute('data-open')
		const third = await cards.nth(3).getAttribute('data-open')
		await cards.first().press('Enter')
		await button('下一项').click()
		await p.keyboard.press('Escape')
		await expect(activate(p)).toHaveAttribute('data-open', first)
		await activate(p).press('Enter')
		await button('指派成员').click()
		await expect(p.getByLabel('搜索项目成员')).toBeFocused()
		await dialog.getByRole('button', { name: '收起', exact: true }).click()
		await button('添加标签').click()
		await expect(p.getByLabel('搜索标签')).toBeFocused()
		await dialog.getByRole('button', { name: '收起', exact: true }).click()
		await button('删除任务').click()
		await modal.getByRole('button', { name: '确认删除' }).click()
		await expect(cards).toHaveCount(3)
		await expect(activate(p)).toHaveAttribute('data-open', second)
		await activate(p).press('Enter')
		await button('移到其他项目').click()
		await modal.locator('input[type=search]').fill('接收任务')
		await modal.getByText(dest.title, { exact: true }).first().click()
		await modal.getByRole('button', { name: '确认移动' }).click()
		await expect(cards).toHaveCount(2)
		await expect(activate(p)).toHaveAttribute('data-open', third)
		await activate(p).press('Enter')
		await button('删除任务').click()
		await modal.getByRole('button', { name: '确认删除' }).click()
		await expect(cards).toHaveCount(1)
		await expect(activate(p)).toHaveCount(1)
		await activate(p).press('Enter')
		await button('删除任务').click()
		await modal.getByRole('button', { name: '确认删除' }).click()
		await expect(cards).toHaveCount(0)
		await expect(p.locator('[data-lane] h2:focus')).toHaveCount(1)
		assert.deepEqual(errors, [])
		console.log(
			ENGINE,
			'next, label and assignee pickers, delete, move, previous and empty-lane keyboard return',
		)
	} catch (e) {
		await shot(p, 'writes-failed')
		throw e
	} finally {
		await p.close()
	}
}
try {
	const credentials = { username: 'mapper', password: LAB_LOGIN }
	const token = (await api('/login', credentials)).token
	const project = (await api('/projects?per_page=50', null, token)).items.find(
		(v) => v.identifier === 'ATLAS',
	)
	for (const w of [390, 320, 1366]) await exercise(w, href(project), state ? undefined : credentials)
	await writes()
} finally {
	await browser.close()
}
